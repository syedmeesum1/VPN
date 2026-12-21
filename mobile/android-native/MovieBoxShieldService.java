package com.example.myvpn;

import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.VpnService;
import android.os.Build;
import android.os.IBinder;
import android.os.ParcelFileDescriptor;
import java.io.ByteArrayOutputStream;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.URL;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicLong;

/**
 * On-Device MovieBox & In-App Zero-Ad Shield v2 (Dual-Stack IPv4/IPv6 DNS Sinkhole + Hardcoded DNS
 * & Alibaba HTTPDNS Interceptor + Dedicated Ad-IP Firewall).
 *
 * Fixes all 4 real-world bypasses used by MovieBox (com.community.oneroom):
 *  1. Package & Label Protection: Never allows com.community.oneroom / MovieBox to be excluded via
 *     addDisallowedApplication even if legacy settings saved com.community.oneroom in excludedApps.
 *  2. Dual-Stack IPv4 + IPv6 DNS Sinkhole: Claims both 10.215.173.2/32 and fd00:ad53::2/128 so
 *     Dual-Stack Wi-Fi / 4G routers cannot leak AAAA/A DNS queries over IPv6.
 *  3. Hardcoded DNS & Alibaba HTTPDNS Interception: Routes hardcoded public DNS IPs (8.8.8.8,
 *     8.8.4.4, 1.1.1.1, 1.0.0.1, 223.5.5.5, 223.6.6.6, 119.29.29.29 + IPv6 DNS) and Alibaba
 *     HTTPDNS (203.107.1.0/24, 106.11.232.13/32) into the local TUN. UDP/53 to ANY routed DNS IP
 *     is filtered & answered seamlessly; TCP 853/443/80 to DNS/HTTPDNS VIPs gets instant TCP RST
 *     so WebView/Cronet/Transsion/Alibaba SDKs fall back immediately to filtered UDP/53.
 *  4. Full MovieBox + MiniGame + Pre-Roll Video Ad Blocklist: Blocks ads.aoneroom.com, hisavana.com,
 *     eagllwin.com, shalltry.com, xeno.mobi, sparkle0.com, shallspark.com, minigame.com,
 *     minigame.vip, ahagamecenter.com, aha.game, palmplaystore.com, flat-ads.com, adsmoloco.com,
 *     adcolony.com, bidmachine.io, kuaishou/kwai, pangle/byteoversea, mintegral/mobvista, bigoads,
 *     applovin, unityads, ironsource, etc. while leaving all MovieBox video/poster CDNs at 100%
 *     direct Wi-Fi/4G speed with the user's real residential IP (0% VPN detection).
 */
public class MovieBoxShieldService extends VpnService {
    public static final String ACTION_CONNECT = "com.example.myvpn.ADSHIELD_CONNECT";
    public static final String ACTION_DISCONNECT = "com.example.myvpn.ADSHIELD_DISCONNECT";
    public static final String EXTRA_EXCLUDED_APPS = "excluded_apps";
    public static final String CONFIG_MARKER = "MOVIEBOX_ADSHIELD";

    private static final String VIRTUAL_TUN_IPV4 = "10.215.173.1";
    private static final String VIRTUAL_DNS_IPV4 = "10.215.173.2";
    private static final String VIRTUAL_TUN_IPV6 = "fd00:ad53::1";
    private static final String VIRTUAL_DNS_IPV6 = "fd00:ad53::2";

    private static final String UPSTREAM_ADGUARD_1 = "94.140.14.14";
    private static final String UPSTREAM_ADGUARD_2 = "94.140.15.15";
    private static final String UPSTREAM_DOH_URL = "https://94.140.14.14/dns-query";

    // Hardcoded IPv4 DNS resolvers queried directly by Chromium WebView, Cronet & Alibaba/Transsion SDKs
    // (Note: 94.140.14.14 / 94.140.15.15 are intentionally NOT routed here as they are our protected upstreams)
    private static final String[] INTERCEPTED_PUBLIC_DNS_V4 = new String[]{
        VIRTUAL_DNS_IPV4,
        "8.8.8.8",
        "8.8.4.4",
        "1.1.1.1",
        "1.0.0.1",
        "223.5.5.5",
        "223.6.6.6",
        "119.29.29.29",
        "182.254.116.116"
    };

    private static final String[] INTERCEPTED_PUBLIC_DNS_V6 = new String[]{
        VIRTUAL_DNS_IPV6,
        "2001:4860:4860::8888",
        "2001:4860:4860::8844",
        "2606:4700:4700::1111",
        "2606:4700:4700::1001",
        "2400:3200::1",
        "2400:3200:baba::1"
    };

    private static volatile boolean running = false;
    private static volatile long sessionGeneration = 0L;
    private static volatile ParcelFileDescriptor activeTun = null;
    private static volatile Thread readerThread = null;
    private static volatile ExecutorService dnsPool = null;

    private static final AtomicLong blockedAdsCount = new AtomicLong(0L);
    private static final AtomicLong dnsQueriesCount = new AtomicLong(0L);
    private static final AtomicLong rxBytesTotal = new AtomicLong(0L);
    private static final AtomicLong txBytesTotal = new AtomicLong(0L);
    private static volatile String lastBlockedDomain = "";

    private static final Set<String> MOVIEBOX_CONTENT_ALLOWLIST;
    private static final Set<String> EXACT_AD_HOSTS;
    private static final String[] BLOCKED_AD_SUFFIXES;

    static {
        Set<String> allow = new HashSet<>();
        allow.add("hola-api.aoneroom.com");
        allow.add("api.aoneroom.com");
        allow.add("api2.aoneroom.com");
        allow.add("api6.aoneroom.com");
        allow.add("h5-api.aoneroom.com");
        allow.add("h5.aoneroom.com");
        allow.add("h5-static.aoneroom.com");
        allow.add("pbcdn.aoneroom.com");
        allow.add("pbcdnw.aoneroom.com");
        allow.add("pacdn.aoneroom.com");
        allow.add("macdn.aoneroom.com");
        allow.add("acdn.aoneroom.com");
        allow.add("cdn.aoneroom.com");
        allow.add("static.aoneroom.com");
        allow.add("img.aoneroom.com");
        allow.add("pic.aoneroom.com");
        allow.add("sub.aoneroom.com");
        allow.add("api.inmoviebox.com");
        allow.add("www.inmoviebox.com");
        allow.add("inmoviebox.com");
        allow.add("h5.inmoviebox.com");
        allow.add("fecdn.trasre.com");
        allow.add("moviebox.ng");
        allow.add("www.moviebox.ng");
        allow.add("moviebox.ph");
        allow.add("www.moviebox.ph");
        allow.add("moviebox.ac");
        allow.add("www.moviebox.ac");
        allow.add("moviebox.id");
        allow.add("moviebox.co");
        allow.add("hakunaymatata.com");
        allow.add("www.hakunaymatata.com");
        MOVIEBOX_CONTENT_ALLOWLIST = Collections.unmodifiableSet(allow);

        Set<String> exact = new HashSet<>();
        // MovieBox / Aoneroom / Coihub first-party ad endpoints
        exact.add("ads.aoneroom.com");
        exact.add("ad.aoneroom.com");
        exact.add("adx.aoneroom.com");
        exact.add("adapi.aoneroom.com");
        exact.add("ad-api.aoneroom.com");
        exact.add("ads-api.aoneroom.com");
        exact.add("adservice.aoneroom.com");
        exact.add("adv.aoneroom.com");
        exact.add("ssp.aoneroom.com");
        exact.add("dsp.aoneroom.com");
        exact.add("rtb.aoneroom.com");
        exact.add("vast.aoneroom.com");
        exact.add("vad.aoneroom.com");
        exact.add("v-ad.aoneroom.com");
        exact.add("video-ad.aoneroom.com");
        exact.add("media-ad.aoneroom.com");
        exact.add("ad-cdn.aoneroom.com");
        exact.add("ads-cdn.aoneroom.com");
        exact.add("res-ad.aoneroom.com");
        exact.add("oss-ad.aoneroom.com");
        exact.add("hola-ad.aoneroom.com");
        exact.add("h5-ad.aoneroom.com");
        exact.add("minigame.aoneroom.com");
        exact.add("game.aoneroom.com");
        exact.add("games.aoneroom.com");
        exact.add("log-ad.aoneroom.com");
        exact.add("track-ad.aoneroom.com");
        exact.add("ads.inmoviebox.com");
        exact.add("ad.inmoviebox.com");
        exact.add("adx.inmoviebox.com");
        exact.add("ads.moviebox.ng");
        exact.add("ad.moviebox.ng");
        exact.add("ads.moviebox.ph");
        exact.add("ad.moviebox.ph");
        exact.add("ads.moviebox.ac");
        exact.add("ad.moviebox.ac");
        exact.add("ads.coihub.com");
        // Specific ad & HTTPDNS subdomains on shared roots
        exact.add("httpdns-api.aliyuncs.com");
        exact.add("httpdns-sc.aliyuncs.com");
        exact.add("httpdns.aliyuncs.com");
        exact.add("resolvers-cn.httpdns.aliyuncs.com");
        exact.add("dns.alidns.com");
        exact.add("adservice.google.com");
        exact.add("imasdk.googleapis.com");
        exact.add("fundingchoicesmessages.google.com");
        exact.add("www.googletagmanager.com");
        exact.add("googletagmanager.com");
        exact.add("www.googleagmanger.com");
        exact.add("googleagmanger.com");
        exact.add("firebaselogging.googleapis.com");
        exact.add("an.facebook.com");
        exact.add("ad.bigo.sg");
        exact.add("ad.zijieapi.com");
        exact.add("open.e.kuaishou.com");
        exact.add("e.kuaishou.com");
        exact.add("gdfp.gifshow.com");
        exact.add("ads.yandex.ru");
        exact.add("an.yandex.ru");
        exact.add("ad.mail.ru");
        exact.add("mytrk.mail.ru");
        exact.add("target.my.com");
        exact.add("ad.transsion.com");
        exact.add("ads.transsion.com");
        exact.add("gamecenter.transsion.com");
        EXACT_AD_HOSTS = Collections.unmodifiableSet(exact);

        BLOCKED_AD_SUFFIXES = new String[]{
            // Transsion & MovieBox proprietary ad SDKs (Hisavana, Eagllwin, Shalltry, Xeno, Sparkle)
            "hisavana.com",
            "eagllwin.com",
            "shalltry.com",
            "xeno.mobi",
            "sparkle0.com",
            "shallspark.com",
            // MiniGame / Playable H5 Game Ad Banners (seen directly in MovieBox below movie resources!)
            "minigame.com",
            "minigame.vip",
            "minigame.org",
            "ahagamecenter.com",
            "aha.game",
            "palmplaystore.com",
            "palmplay.com",
            "hippoplay.com",
            "topfreegames.org",
            "medium-while.com",
            // Flat-Ads, Moloco, AdColony, BidMachine, PubNative, Smaato, Tapjoy, DigitalTurbine (Pre-roll video & playable ads)
            "flat-ads.com",
            "moloco.com",
            "adsmoloco.com",
            "adcolony.com",
            "bidmachine.io",
            "pubnative.net",
            "smaato.net",
            "tapjoy.com",
            "tapjoyads.com",
            "digitalturbine.com",
            "dtscout.com",
            "inner-active.mobi",
            "fyber.com",
            // Bigo Ads SDK
            "bigoads.com",
            "bigoads.net",
            "bigoads.live",
            "bigossp.com",
            "bigoad.com",
            // TopOn / AnyThink / TradPlus mediation waterfall SDKs
            "toponadss.com",
            "toponad.com",
            "anythinktech.com",
            "tradplusad.com",
            "tpbid.com",
            // Mintegral / Mobvista / Rayjump / Yeahmobi / Cloudmobi / Algorix
            "rayjump.com",
            "mintegral.com",
            "mindworks-creative.com",
            "mobvista.com",
            "mtgglobals.com",
            "yeahmobi.com",
            "cloudmobi.net",
            "algorix.co",
            // ByteDance Pangle / Toutiao / Kwai Video Ad SDKs
            "pangle.io",
            "pangleglobal.com",
            "pangolin-sdk-toutiao.com",
            "pangolin-sdk-toutiao-b.com",
            "pangolin-sdk-toutiao1.com",
            "pglstatp-toutiao.com",
            "byteoversea.com",
            "ibytedtos.com",
            "isnssdk.com",
            "sgsnssdk.com",
            "kwai.net",
            // AppLovin MAX
            "applovin.com",
            "applvn.com",
            // Unity Ads / IronSource / Supersonic
            "unityads.unity3d.com",
            "unityads.co.uk",
            "supersonicads.com",
            "ironsrc.com",
            "ironsrc.mobi",
            "isprog.com",
            // Google AdMob / DoubleClick / AdSense
            "doubleclick.net",
            "googlesyndication.com",
            "googleadservices.com",
            "admob.com",
            "app-measurement.com",
            // Vungle / Liftoff / Chartboost / InMobi / Start.io / Yandex Ads
            "vungle.com",
            "liftoff.io",
            "chartboost.com",
            "inmobi.com",
            "inmobicdn.net",
            "startappservice.com",
            "startappexchange.com",
            "yandexadexchange.net",
            // Attribution & Ad-triggering Telemetry SDKs inside MovieBox
            "adjust.com",
            "appsflyer.com",
            "umeng.com",
            "umengcloud.com",
            "sensorsdata.cn",
            "shuzilm.cn",
            "reyun.com",
            // WebView / H5 Popups, Redirects & Banner Networks inside MovieBox tabs
            "popads.net",
            "popcash.net",
            "exoclick.com",
            "propellerads.com",
            "monetag.com",
            "adsterra.com",
            "highperformanceformat.com",
            "topcreativeformat.com",
            "profitabledisplaynetwork.com",
            "acscdn.com",
            "clickadu.com",
            "hilltopads.net",
            "juicyads.com",
            "trafficjunky.com",
            "taboola.com",
            "outbrain.com",
            "mgid.com",
            "adnxs.com",
            "criteo.com",
            "criteo.net",
            "pubmatic.com",
            "rubiconproject.com",
            "openx.net",
            "amazon-adsystem.com",
            "moatads.com",
            "adsrvr.org",
            "smartadserver.com"
        };
    }

    public static void startShield(Context context, List<String> excludedApps) {
        Context appCtx = context.getApplicationContext();
        Intent intent = new Intent(appCtx, MovieBoxShieldService.class);
        intent.setAction(ACTION_CONNECT);
        if (excludedApps != null && !excludedApps.isEmpty()) {
            intent.putStringArrayListExtra(EXTRA_EXCLUDED_APPS, new ArrayList<>(excludedApps));
        }
        appCtx.startService(intent);
    }

    public static void stopShield(Context context) {
        sessionGeneration++;
        running = false;
        closeActiveTun();
        try {
            Context appCtx = context.getApplicationContext();
            Intent intent = new Intent(appCtx, MovieBoxShieldService.class);
            intent.setAction(ACTION_DISCONNECT);
            appCtx.startService(intent);
        } catch (Exception ignored) {}
    }

    public static boolean isRunning() {
        return running && activeTun != null;
    }

    public static long getBlockedCount() {
        return blockedAdsCount.get();
    }

    public static long getDnsQueriesCount() {
        return dnsQueriesCount.get();
    }

    public static String getLastBlockedDomain() {
        return lastBlockedDomain;
    }

    public static long[] getTrafficBytes() {
        return new long[]{rxBytesTotal.get(), txBytesTotal.get()};
    }

    /**
     * Matches ALL MovieBox Android package names — critically including "com.community.oneroom"
     * (COIHUB MovieBox's real package name, which contains "oneroom", NOT "aoneroom"!).
     */
    public static boolean isMovieBoxPackageName(String pkg) {
        if (pkg == null) return false;
        String lower = pkg.toLowerCase(Locale.US);
        return lower.contains("oneroom")
            || lower.contains("aoneroom")
            || lower.contains("moviebox")
            || lower.contains("movie.box")
            || lower.contains("mbox")
            || lower.contains("inmoviebox")
            || lower.contains("coihub")
            || lower.contains("hakunaymatata")
            || lower.contains("showbox")
            || lower.contains("febbox")
            || lower.contains("onstream")
            || lower.contains("hdobox")
            || lower.contains("pikashow")
            || lower.contains("loklok");
    }

    /**
     * Checks BOTH package name AND installed app display label so MovieBox can NEVER be excluded
     * from VpnService regardless of clone/variant package naming.
     */
    public static boolean isMovieBoxApp(Context context, String pkg) {
        if (isMovieBoxPackageName(pkg)) return true;
        if (context == null || pkg == null || pkg.trim().isEmpty()) return false;
        try {
            PackageManager pm = context.getPackageManager();
            ApplicationInfo ai = pm.getApplicationInfo(pkg.trim(), 0);
            CharSequence labelCs = pm.getApplicationLabel(ai);
            if (labelCs != null) {
                String label = labelCs.toString().toLowerCase(Locale.US);
                if (label.contains("moviebox")
                        || label.contains("movie box")
                        || label.contains("oneroom")
                        || label.contains("showbox")
                        || label.contains("pikashow")
                        || label.contains("loklok")
                        || label.contains("onstream")
                        || label.contains("hdo box")
                        || label.contains("hdobox")) {
                    return true;
                }
            }
        } catch (Exception ignored) {}
        return false;
    }

    public static boolean shouldBlockDomain(String rawDomain) {
        if (rawDomain == null) return false;
        String d = rawDomain.trim().toLowerCase(Locale.US);
        while (d.endsWith(".")) {
            d = d.substring(0, d.length() - 1);
        }
        if (d.isEmpty()) return false;

        // 1. Never block MovieBox video CDNs, catalog APIs, posters, or subtitles
        if (MOVIEBOX_CONTENT_ALLOWLIST.contains(d)
                || d.endsWith(".tranplanet.com")
                || d.endsWith(".enacdn.net")
                || d.endsWith(".trasre.com")
                || d.startsWith("pbcdn")
                || d.startsWith("pacdn.")
                || d.startsWith("macdn.")
                || d.startsWith("hola-api.")) {
            return false;
        }

        // 2. Exact ad host match
        if (EXACT_AD_HOSTS.contains(d)) {
            return true;
        }

        // 3. Catch any ad/minigame subdomain under aoneroom.com / inmoviebox.com / moviebox.* / oneroom.*
        if ((d.endsWith(".aoneroom.com") || d.endsWith(".inmoviebox.com")
                || d.endsWith(".moviebox.ng") || d.endsWith(".moviebox.ph")
                || d.endsWith(".moviebox.ac") || d.endsWith(".coihub.com"))
                && (d.startsWith("ads.") || d.startsWith("ad.") || d.startsWith("adx.")
                    || d.startsWith("adapi.") || d.startsWith("adv.")
                    || d.startsWith("ad-") || d.startsWith("ads-") || d.startsWith("ssp.")
                    || d.startsWith("dsp.") || d.startsWith("rtb.") || d.startsWith("vast.")
                    || d.startsWith("vad.") || d.startsWith("v-ad.") || d.startsWith("video-ad.")
                    || d.startsWith("minigame.") || d.startsWith("game.") || d.startsWith("games.")
                    || d.contains(".ads.") || d.contains("-ad.") || d.contains("adservice"))) {
            return true;
        }

        // 4. Suffix match across all 100+ mobile ad, playable game & popup networks
        for (String suffix : BLOCKED_AD_SUFFIXES) {
            if (d.equals(suffix) || (d.length() > suffix.length()
                    && d.endsWith(suffix)
                    && d.charAt(d.length() - suffix.length() - 1) == '.')) {
                return true;
            }
        }
        return false;
    }

    private static synchronized void closeActiveTun() {
        ParcelFileDescriptor pfd = activeTun;
        activeTun = null;
        if (pfd != null) {
            try {
                pfd.close();
            } catch (Exception ignored) {}
        }
        ExecutorService pool = dnsPool;
        dnsPool = null;
        if (pool != null) {
            try {
                pool.shutdownNow();
            } catch (Exception ignored) {}
        }
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || ACTION_DISCONNECT.equals(intent.getAction())) {
            running = false;
            closeActiveTun();
            stopSelf();
            return START_NOT_STICKY;
        }

        if (ACTION_CONNECT.equals(intent.getAction())) {
            List<String> excluded = intent.getStringArrayListExtra(EXTRA_EXCLUDED_APPS) != null
                ? intent.getStringArrayListExtra(EXTRA_EXCLUDED_APPS)
                : Collections.emptyList();

            final long gen = ++sessionGeneration;
            closeActiveTun();

            ParcelFileDescriptor pfd = establishShieldTun(excluded);
            if (pfd == null) {
                running = false;
                stopSelf();
                return START_NOT_STICKY;
            }

            activeTun = pfd;
            dnsPool = Executors.newFixedThreadPool(14);
            running = true;

            Thread worker = new Thread(() -> runPacketLoop(gen, pfd), "MyVPN-MovieBoxShieldV2");
            worker.setDaemon(true);
            readerThread = worker;
            worker.start();
            return START_STICKY;
        }

        return START_NOT_STICKY;
    }

    @Override
    public void onRevoke() {
        VpnKeepAliveService.stop(getApplicationContext());
        running = false;
        closeActiveTun();
        stopSelf();
        super.onRevoke();
    }

    @Override
    public void onDestroy() {
        running = false;
        closeActiveTun();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return super.onBind(intent);
    }

    private ParcelFileDescriptor establishShieldTun(List<String> excludedApps) {
        try {
            Builder builder = new Builder();
            builder.setSession("MyVPN MovieBox Zero-Ad Shield");
            builder.setMtu(1500);
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                builder.setMetered(false);
            }

            // 1. Dual-Stack IPv4 + IPv6 Virtual DNS Sinkhole (prevents IPv6 Wi-Fi DNS bypass!)
            // NO 0.0.0.0/0 or ::/0 default route so MovieBox video streams go directly over Wi-Fi/4G
            // at 100% full speed with the user's real residential IP (0% VPN detection!).
            builder.addAddress(VIRTUAL_TUN_IPV4, 30);
            builder.addDnsServer(VIRTUAL_DNS_IPV4);
            for (String dnsV4 : INTERCEPTED_PUBLIC_DNS_V4) {
                try {
                    builder.addRoute(dnsV4, 32);
                } catch (Exception ignored) {}
            }

            try {
                builder.addAddress(VIRTUAL_TUN_IPV6, 126);
                builder.addDnsServer(VIRTUAL_DNS_IPV6);
                for (String dnsV6 : INTERCEPTED_PUBLIC_DNS_V6) {
                    try {
                        builder.addRoute(dnsV6, 128);
                    } catch (Exception ignored) {}
                }
            } catch (Exception ignored) {}

            // 2. Alibaba HTTPDNS VIP blackhole routes:
            // Alibaba/Transsion Android SDKs resolve ad domains via raw HTTPS to 203.107.1.0/24 &
            // 106.11.232.13 to bypass system DNS, falling back immediately to standard DNS on TCP RST.
            builder.addRoute("203.107.1.0", 24);
            builder.addRoute("106.11.232.13", 32);

            // 3. Dedicated MovieBox / Hisavana / Eagllwin / Shalltry / MiniGame / Flat-Ads IP blackholes:
            // (Kills cached-IP ad requests in <0.2ms with instant TCP RST; never includes shared CDNs)
            builder.addRoute("8.211.17.187", 32);   // ads.aoneroom.com
            builder.addRoute("8.211.45.69", 32);    // ads.aoneroom.com
            builder.addRoute("8.211.19.201", 32);   // api.hisavana.com / cc-api.hisavana.com
            builder.addRoute("8.209.72.227", 32);   // api.hisavana.com / cc-api.hisavana.com
            builder.addRoute("8.211.38.216", 32);   // api.eagllwin.com
            builder.addRoute("8.209.76.254", 32);   // api.eagllwin.com
            builder.addRoute("8.209.83.194", 32);   // api.eagllwin.com
            builder.addRoute("163.181.201.182", 31); // ads.eagllwin.com
            builder.addRoute("163.181.201.184", 29); // ads.eagllwin.com
            builder.addRoute("155.102.167.192", 29); // ads.eagllwin.com
            builder.addRoute("155.102.167.200", 32); // ads.eagllwin.com
            builder.addRoute("43.109.125.184", 29);  // ads.eagllwin.com
            builder.addRoute("43.109.125.192", 32);  // ads.eagllwin.com
            builder.addRoute("34.243.94.191", 32);   // api.shalltry.com
            builder.addRoute("99.80.99.183", 32);    // api.shalltry.com
            builder.addRoute("65.1.40.227", 32);     // api.shalltry.com
            builder.addRoute("13.202.58.119", 32);   // api.shalltry.com
            builder.addRoute("47.84.89.61", 32);     // api.minigame.com / res.minigame.com
            builder.addRoute("47.236.243.138", 32);  // api.minigame.com / res.minigame.com
            builder.addRoute("47.82.151.236", 32);   // api.flat-ads.com
            builder.addRoute("47.79.254.206", 32);   // api.flat-ads.com
            builder.addRoute("8.209.73.24", 32);     // dsu-h5-a.sparkle0.com / shallspark.com
            builder.addRoute("8.211.62.255", 32);    // dsu-h5-a.sparkle0.com / shallspark.com

            // 4. Bypass ONLY banking/strict apps — NEVER exclude com.community.oneroom / MovieBox!
            Context appCtx = getApplicationContext();
            String selfPkg = getPackageName();
            if (excludedApps != null) {
                for (String rawPkg : excludedApps) {
                    if (rawPkg == null) continue;
                    String pkg = rawPkg.trim();
                    if (pkg.isEmpty() || pkg.equals(selfPkg) || isMovieBoxApp(appCtx, pkg)) {
                        continue;
                    }
                    try {
                        builder.addDisallowedApplication(pkg);
                    } catch (Exception ignored) {}
                }
            }

            return builder.establish();
        } catch (Exception e) {
            return null;
        }
    }

    private void runPacketLoop(long gen, ParcelFileDescriptor pfd) {
        final Object writeLock = new Object();
        try (FileInputStream tunIn = new FileInputStream(pfd.getFileDescriptor());
             FileOutputStream tunOut = new FileOutputStream(pfd.getFileDescriptor())) {

            byte[] buf = new byte[4096];
            while (running && gen == sessionGeneration) {
                int len = tunIn.read(buf);
                if (len <= 0) {
                    if (len < 0) break;
                    continue;
                }
                txBytesTotal.addAndGet(len);

                if (len < 20) continue;
                int version = (buf[0] >>> 4) & 0x0F;

                if (version == 4) {
                    handleIpv4Packet(gen, buf, len, tunOut, writeLock);
                } else if (version == 6 && len >= 40) {
                    handleIpv6Packet(gen, buf, len, tunOut, writeLock);
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (gen == sessionGeneration) {
                running = false;
                closeActiveTun();
            }
        }
    }

    private void handleIpv4Packet(
            long gen,
            byte[] buf,
            int len,
            FileOutputStream tunOut,
            Object writeLock) {
        int ihl = (buf[0] & 0x0F) * 4;
        if (ihl < 20 || len < ihl) return;

        int ipTotalLen = ((buf[2] & 0xFF) << 8) | (buf[3] & 0xFF);
        int pktLen = (ipTotalLen >= ihl && ipTotalLen <= len) ? ipTotalLen : len;
        int proto = buf[9] & 0xFF;

        byte[] srcIp = new byte[]{buf[12], buf[13], buf[14], buf[15]};
        byte[] dstIp = new byte[]{buf[16], buf[17], buf[18], buf[19]};

        if (proto == 17 && pktLen >= ihl + 8) {
            int srcPort = ((buf[ihl] & 0xFF) << 8) | (buf[ihl + 1] & 0xFF);
            int dstPort = ((buf[ihl + 2] & 0xFF) << 8) | (buf[ihl + 3] & 0xFF);
            int udpLen = ((buf[ihl + 4] & 0xFF) << 8) | (buf[ihl + 5] & 0xFF);
            int dnsOff = ihl + 8;
            int dnsLen = Math.min(pktLen - dnsOff, Math.max(0, udpLen - 8));

            // Intercept UDP port 53 to ANY routed DNS IP (10.215.173.2, 8.8.8.8, 1.1.1.1, 223.5.5.5, etc.)
            if (dstPort == 53 && dnsLen >= 12) {
                handleDnsQueryPacket(gen, false, buf, dnsOff, dnsLen, srcIp, srcPort, dstIp, dstPort, tunOut, writeLock);
            } else if (dstPort != 443 && dstPort != 853) {
                blockedAdsCount.incrementAndGet();
            }
        } else if (proto == 6 && pktLen >= ihl + 20) {
            // Instant TCP RST,ACK for DoT (853), TCP-DNS/DoH on routed DNS IPs, Alibaba HTTPDNS, and blackholed Ad IPs
            int flags = buf[ihl + 13] & 0xFF;
            if ((flags & 0x04) == 0) {
                byte[] rstPkt = buildIpv4TcpResetPacket(buf, ihl, pktLen, srcIp, dstIp);
                if (rstPkt != null) {
                    writeTunPacket(tunOut, writeLock, rstPkt);
                }
                int dstPort = ((buf[ihl + 2] & 0xFF) << 8) | (buf[ihl + 3] & 0xFF);
                if (dstPort != 853 && dstPort != 53 && !isInterceptedDnsIpv4(dstIp)) {
                    blockedAdsCount.incrementAndGet();
                }
            }
        }
    }

    private void handleIpv6Packet(
            long gen,
            byte[] buf,
            int len,
            FileOutputStream tunOut,
            Object writeLock) {
        int payloadLenField = ((buf[4] & 0xFF) << 8) | (buf[5] & 0xFF);
        int pktLen = (40 + payloadLenField <= len && payloadLenField > 0) ? (40 + payloadLenField) : len;
        int nextHeader = buf[6] & 0xFF;

        byte[] srcIp = new byte[16];
        byte[] dstIp = new byte[16];
        System.arraycopy(buf, 8, srcIp, 0, 16);
        System.arraycopy(buf, 24, dstIp, 0, 16);

        int l4Off = 40;
        if (nextHeader == 17 && pktLen >= l4Off + 8) {
            int srcPort = ((buf[l4Off] & 0xFF) << 8) | (buf[l4Off + 1] & 0xFF);
            int dstPort = ((buf[l4Off + 2] & 0xFF) << 8) | (buf[l4Off + 3] & 0xFF);
            int udpLen = ((buf[l4Off + 4] & 0xFF) << 8) | (buf[l4Off + 5] & 0xFF);
            int dnsOff = l4Off + 8;
            int dnsLen = Math.min(pktLen - dnsOff, Math.max(0, udpLen - 8));

            if (dstPort == 53 && dnsLen >= 12) {
                handleDnsQueryPacket(gen, true, buf, dnsOff, dnsLen, srcIp, srcPort, dstIp, dstPort, tunOut, writeLock);
            }
        } else if (nextHeader == 6 && pktLen >= l4Off + 20) {
            int flags = buf[l4Off + 13] & 0xFF;
            if ((flags & 0x04) == 0) {
                byte[] rstPkt = buildIpv6TcpResetPacket(buf, l4Off, pktLen, srcIp, dstIp);
                if (rstPkt != null) {
                    writeTunPacket(tunOut, writeLock, rstPkt);
                }
            }
        }
    }

    private static boolean isInterceptedDnsIpv4(byte[] ip) {
        int a = ip[0] & 0xFF;
        int b = ip[1] & 0xFF;
        int c = ip[2] & 0xFF;
        int d = ip[3] & 0xFF;
        if (a == 10 && b == 215 && c == 173 && d == 2) return true;
        if (a == 8 && b == 8 && (c == 8 || c == 4)) return true;
        if (a == 1 && (b == 1 || b == 0) && c == 0 && d == 1) return true;
        if (a == 223 && (b == 5 || b == 6)) return true;
        if (a == 119 && b == 29 && c == 29 && d == 29) return true;
        return a == 182 && b == 254 && c == 116 && d == 116;
    }

    private void handleDnsQueryPacket(
            final long gen,
            final boolean ipv6,
            byte[] pkt,
            int dnsOff,
            int dnsLen,
            final byte[] clientIp,
            final int clientPort,
            final byte[] serverIp,
            final int serverPort,
            final FileOutputStream tunOut,
            final Object writeLock) {

        dnsQueriesCount.incrementAndGet();

        int pos = dnsOff + 12;
        int limit = dnsOff + dnsLen;
        StringBuilder qnameSb = new StringBuilder(64);
        boolean malformed = false;

        while (pos < limit) {
            int labelLen = pkt[pos] & 0xFF;
            if (labelLen == 0) {
                pos++;
                break;
            }
            if ((labelLen & 0xC0) != 0 || labelLen > 63 || pos + 1 + labelLen > limit) {
                malformed = true;
                break;
            }
            if (qnameSb.length() > 0) qnameSb.append('.');
            for (int i = 0; i < labelLen; i++) {
                char c = (char) (pkt[pos + 1 + i] & 0xFF);
                if (c >= 'A' && c <= 'Z') c = (char) (c + 32);
                qnameSb.append(c);
            }
            pos += 1 + labelLen;
        }

        if (!malformed && pos + 4 <= limit) {
            int qtype = ((pkt[pos] & 0xFF) << 8) | (pkt[pos + 1] & 0xFF);
            int questionEnd = pos + 4;
            String qname = qnameSb.toString();

            if (shouldBlockDomain(qname)) {
                byte[] blockedDns = buildBlockedDnsPayload(pkt, dnsOff, questionEnd, qtype);
                byte[] outIpPkt = ipv6
                    ? wrapIpv6UdpPacket(serverIp, serverPort, clientIp, clientPort, blockedDns, blockedDns.length)
                    : wrapIpv4UdpPacket(serverIp, serverPort, clientIp, clientPort, blockedDns, blockedDns.length);
                writeTunPacket(tunOut, writeLock, outIpPkt);
                blockedAdsCount.incrementAndGet();
                lastBlockedDomain = qname;
                return;
            }
        }

        final byte[] queryCopy = new byte[dnsLen];
        System.arraycopy(pkt, dnsOff, queryCopy, 0, dnsLen);

        ExecutorService pool = dnsPool;
        if (pool == null || pool.isShutdown()) return;

        pool.execute(() -> {
            if (!running || gen != sessionGeneration) return;
            byte[] resp = resolveUpstreamProtected(queryCopy);
            if (resp != null && resp.length >= 12 && running && gen == sessionGeneration) {
                byte[] outIpPkt = ipv6
                    ? wrapIpv6UdpPacket(serverIp, serverPort, clientIp, clientPort, resp, resp.length)
                    : wrapIpv4UdpPacket(serverIp, serverPort, clientIp, clientPort, resp, resp.length);
                writeTunPacket(tunOut, writeLock, outIpPkt);
            }
        });
    }

    private byte[] resolveUpstreamProtected(byte[] dnsQuery) {
        String[] upstreams = new String[]{UPSTREAM_ADGUARD_1, UPSTREAM_ADGUARD_2};
        for (String host : upstreams) {
            DatagramSocket sock = null;
            try {
                sock = new DatagramSocket();
                if (!protect(sock)) {
                    sock.close();
                    continue;
                }
                sock.setSoTimeout(1500);
                InetAddress addr = InetAddress.getByName(host);
                DatagramPacket req = new DatagramPacket(dnsQuery, dnsQuery.length, addr, 53);
                sock.send(req);

                byte[] recvBuf = new byte[2048];
                DatagramPacket res = new DatagramPacket(recvBuf, recvBuf.length);
                sock.receive(res);
                int rLen = res.getLength();
                if (rLen >= 12 && recvBuf[0] == dnsQuery[0] && recvBuf[1] == dnsQuery[1]) {
                    byte[] exact = new byte[rLen];
                    System.arraycopy(recvBuf, 0, exact, 0, rLen);
                    return exact;
                }
            } catch (Exception ignored) {
            } finally {
                if (sock != null) {
                    try { sock.close(); } catch (Exception ignored) {}
                }
            }
        }

        // Encrypted RFC 8484 DoH fallback over physical network if ISP blocks/hijacks UDP port 53
        HttpURLConnection conn = null;
        try {
            Network phys = findPhysicalNetwork();
            URL url = new URL(UPSTREAM_DOH_URL);
            conn = (HttpURLConnection) (phys != null ? phys.openConnection(url) : url.openConnection());
            conn.setRequestMethod("POST");
            conn.setConnectTimeout(2500);
            conn.setReadTimeout(2500);
            conn.setDoOutput(true);
            conn.setUseCaches(false);
            conn.setRequestProperty("Content-Type", "application/dns-message");
            conn.setRequestProperty("Accept", "application/dns-message");
            try (OutputStream os = conn.getOutputStream()) {
                os.write(dnsQuery);
            }
            if (conn.getResponseCode() == 200) {
                ByteArrayOutputStream baos = new ByteArrayOutputStream(512);
                byte[] tmp = new byte[1024];
                try (InputStream in = conn.getInputStream()) {
                    int n;
                    while ((n = in.read(tmp)) != -1) {
                        baos.write(tmp, 0, n);
                        if (baos.size() > 4000) break;
                    }
                }
                byte[] data = baos.toByteArray();
                if (data.length >= 12) {
                    data[0] = dnsQuery[0];
                    data[1] = dnsQuery[1];
                    return data;
                }
            }
        } catch (Exception ignored) {
        } finally {
            if (conn != null) {
                try { conn.disconnect(); } catch (Exception ignored) {}
            }
        }
        return null;
    }

    private Network findPhysicalNetwork() {
        try {
            ConnectivityManager cm = (ConnectivityManager) getApplicationContext().getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return null;
            for (Network net : cm.getAllNetworks()) {
                NetworkCapabilities caps = cm.getNetworkCapabilities(net);
                if (caps != null
                        && !caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)
                        && caps.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
                        && (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)
                            || caps.hasTransport(NetworkCapabilities.TRANSPORT_CELLULAR)
                            || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET))) {
                    return net;
                }
            }
        } catch (Exception ignored) {}
        return null;
    }

    private static byte[] buildBlockedDnsPayload(byte[] pkt, int dnsOff, int questionEnd, int qtype) {
        int qSectionLen = questionEnd - (dnsOff + 12);
        int extraAnsLen = (qtype == 1) ? 16 : (qtype == 28 ? 28 : 0);
        byte[] out = new byte[12 + qSectionLen + extraAnsLen];

        out[0] = pkt[dnsOff];
        out[1] = pkt[dnsOff + 1];
        out[2] = (byte) (0x80 | (pkt[dnsOff + 2] & 0x01));
        out[3] = (byte) 0x80;
        out[4] = 0x00;
        out[5] = 0x01;
        out[6] = 0x00;
        out[7] = (byte) (extraAnsLen > 0 ? 0x01 : 0x00);
        out[8] = 0x00;
        out[9] = 0x00;
        out[10] = 0x00;
        out[11] = 0x00;

        System.arraycopy(pkt, dnsOff + 12, out, 12, qSectionLen);

        int ansOff = 12 + qSectionLen;
        if (qtype == 1) {
            out[ansOff] = (byte) 0xC0;
            out[ansOff + 1] = 0x0C;
            out[ansOff + 2] = 0x00;
            out[ansOff + 3] = 0x01;
            out[ansOff + 4] = 0x00;
            out[ansOff + 5] = 0x01;
            out[ansOff + 6] = 0x00;
            out[ansOff + 7] = 0x00;
            out[ansOff + 8] = 0x00;
            out[ansOff + 9] = 0x3C;
            out[ansOff + 10] = 0x00;
            out[ansOff + 11] = 0x04;
        } else if (qtype == 28) {
            out[ansOff] = (byte) 0xC0;
            out[ansOff + 1] = 0x0C;
            out[ansOff + 2] = 0x00;
            out[ansOff + 3] = 0x1C;
            out[ansOff + 4] = 0x00;
            out[ansOff + 5] = 0x01;
            out[ansOff + 6] = 0x00;
            out[ansOff + 7] = 0x00;
            out[ansOff + 8] = 0x00;
            out[ansOff + 9] = 0x3C;
            out[ansOff + 10] = 0x00;
            out[ansOff + 11] = 0x10;
        }
        return out;
    }

    private static byte[] wrapIpv4UdpPacket(
            byte[] srcIp,
            int srcPort,
            byte[] dstIp,
            int dstPort,
            byte[] payload,
            int payloadLen) {
        int udpLen = 8 + payloadLen;
        int totalLen = 20 + udpLen;
        byte[] pkt = new byte[totalLen];

        pkt[0] = 0x45;
        pkt[1] = 0x00;
        pkt[2] = (byte) ((totalLen >>> 8) & 0xFF);
        pkt[3] = (byte) (totalLen & 0xFF);
        pkt[4] = 0x00;
        pkt[5] = 0x00;
        pkt[6] = 0x40;
        pkt[7] = 0x00;
        pkt[8] = 64;
        pkt[9] = 17;
        System.arraycopy(srcIp, 0, pkt, 12, 4);
        System.arraycopy(dstIp, 0, pkt, 16, 4);

        int ipCsum = computeIpv4Checksum(pkt, 0, 20);
        pkt[10] = (byte) ((ipCsum >>> 8) & 0xFF);
        pkt[11] = (byte) (ipCsum & 0xFF);

        pkt[20] = (byte) ((srcPort >>> 8) & 0xFF);
        pkt[21] = (byte) (srcPort & 0xFF);
        pkt[22] = (byte) ((dstPort >>> 8) & 0xFF);
        pkt[23] = (byte) (dstPort & 0xFF);
        pkt[24] = (byte) ((udpLen >>> 8) & 0xFF);
        pkt[25] = (byte) (udpLen & 0xFF);
        pkt[26] = 0x00;
        pkt[27] = 0x00;

        System.arraycopy(payload, 0, pkt, 28, payloadLen);
        return pkt;
    }

    private static byte[] wrapIpv6UdpPacket(
            byte[] srcIp,
            int srcPort,
            byte[] dstIp,
            int dstPort,
            byte[] payload,
            int payloadLen) {
        int udpLen = 8 + payloadLen;
        int totalLen = 40 + udpLen;
        byte[] pkt = new byte[totalLen];

        // IPv6 Header (40 bytes): Version=6, Payload Length=udpLen, Next Header=17 (UDP), Hop Limit=64
        pkt[0] = 0x60;
        pkt[1] = 0x00;
        pkt[2] = 0x00;
        pkt[3] = 0x00;
        pkt[4] = (byte) ((udpLen >>> 8) & 0xFF);
        pkt[5] = (byte) (udpLen & 0xFF);
        pkt[6] = 17;
        pkt[7] = 64;
        System.arraycopy(srcIp, 0, pkt, 8, 16);
        System.arraycopy(dstIp, 0, pkt, 24, 16);

        // UDP Header (IPv6 requires mandatory non-zero UDP checksum per RFC 8200)
        pkt[40] = (byte) ((srcPort >>> 8) & 0xFF);
        pkt[41] = (byte) (srcPort & 0xFF);
        pkt[42] = (byte) ((dstPort >>> 8) & 0xFF);
        pkt[43] = (byte) (dstPort & 0xFF);
        pkt[44] = (byte) ((udpLen >>> 8) & 0xFF);
        pkt[45] = (byte) (udpLen & 0xFF);
        pkt[46] = 0x00;
        pkt[47] = 0x00;

        System.arraycopy(payload, 0, pkt, 48, payloadLen);

        int udpCsum = computeIpv6L4Checksum(pkt, 8, 24, 17, 40, udpLen);
        if (udpCsum == 0) udpCsum = 0xFFFF;
        pkt[46] = (byte) ((udpCsum >>> 8) & 0xFF);
        pkt[47] = (byte) (udpCsum & 0xFF);
        return pkt;
    }

    private static byte[] buildIpv4TcpResetPacket(byte[] inPkt, int ihl, int pktLen, byte[] inSrcIp, byte[] inDstIp) {
        int srcPort = ((inPkt[ihl] & 0xFF) << 8) | (inPkt[ihl + 1] & 0xFF);
        int dstPort = ((inPkt[ihl + 2] & 0xFF) << 8) | (inPkt[ihl + 3] & 0xFF);
        long inSeq = readUint32(inPkt, ihl + 4);
        long inAck = readUint32(inPkt, ihl + 8);
        int tcpHdrLen = ((inPkt[ihl + 12] >>> 4) & 0x0F) * 4;
        if (tcpHdrLen < 20) tcpHdrLen = 20;
        int flags = inPkt[ihl + 13] & 0xFF;
        int payloadLen = Math.max(0, pktLen - ihl - tcpHdrLen);

        long outSeq;
        long outAck;
        int outFlags;
        if ((flags & 0x10) != 0) {
            outSeq = inAck;
            outAck = 0L;
            outFlags = 0x04;
        } else {
            long advance = payloadLen + ((flags & 0x02) != 0 ? 1L : 0L) + ((flags & 0x01) != 0 ? 1L : 0L);
            if (advance == 0L) advance = 1L;
            outSeq = 0L;
            outAck = (inSeq + advance) & 0xFFFFFFFFL;
            outFlags = 0x14;
        }

        byte[] out = new byte[40];
        out[0] = 0x45;
        out[1] = 0x00;
        out[2] = 0x00;
        out[3] = 40;
        out[4] = 0x00;
        out[5] = 0x00;
        out[6] = 0x40;
        out[7] = 0x00;
        out[8] = 64;
        out[9] = 6;
        System.arraycopy(inDstIp, 0, out, 12, 4);
        System.arraycopy(inSrcIp, 0, out, 16, 4);
        int ipCsum = computeIpv4Checksum(out, 0, 20);
        out[10] = (byte) ((ipCsum >>> 8) & 0xFF);
        out[11] = (byte) (ipCsum & 0xFF);

        out[20] = (byte) ((dstPort >>> 8) & 0xFF);
        out[21] = (byte) (dstPort & 0xFF);
        out[22] = (byte) ((srcPort >>> 8) & 0xFF);
        out[23] = (byte) (srcPort & 0xFF);
        writeUint32(out, 24, outSeq);
        writeUint32(out, 28, outAck);
        out[32] = 0x50;
        out[33] = (byte) outFlags;

        int tcpCsum = computeIpv4TcpChecksum(out, 12, 16, 20, 20);
        out[36] = (byte) ((tcpCsum >>> 8) & 0xFF);
        out[37] = (byte) (tcpCsum & 0xFF);
        return out;
    }

    private static byte[] buildIpv6TcpResetPacket(byte[] inPkt, int l4Off, int pktLen, byte[] inSrcIp, byte[] inDstIp) {
        int srcPort = ((inPkt[l4Off] & 0xFF) << 8) | (inPkt[l4Off + 1] & 0xFF);
        int dstPort = ((inPkt[l4Off + 2] & 0xFF) << 8) | (inPkt[l4Off + 3] & 0xFF);
        long inSeq = readUint32(inPkt, l4Off + 4);
        long inAck = readUint32(inPkt, l4Off + 8);
        int tcpHdrLen = ((inPkt[l4Off + 12] >>> 4) & 0x0F) * 4;
        if (tcpHdrLen < 20) tcpHdrLen = 20;
        int flags = inPkt[l4Off + 13] & 0xFF;
        int payloadLen = Math.max(0, pktLen - l4Off - tcpHdrLen);

        long outSeq;
        long outAck;
        int outFlags;
        if ((flags & 0x10) != 0) {
            outSeq = inAck;
            outAck = 0L;
            outFlags = 0x04;
        } else {
            long advance = payloadLen + ((flags & 0x02) != 0 ? 1L : 0L) + ((flags & 0x01) != 0 ? 1L : 0L);
            if (advance == 0L) advance = 1L;
            outSeq = 0L;
            outAck = (inSeq + advance) & 0xFFFFFFFFL;
            outFlags = 0x14;
        }

        byte[] out = new byte[60];
        out[0] = 0x60;
        out[4] = 0x00;
        out[5] = 20;
        out[6] = 6;
        out[7] = 64;
        System.arraycopy(inDstIp, 0, out, 8, 16);
        System.arraycopy(inSrcIp, 0, out, 24, 16);

        out[40] = (byte) ((dstPort >>> 8) & 0xFF);
        out[41] = (byte) (dstPort & 0xFF);
        out[42] = (byte) ((srcPort >>> 8) & 0xFF);
        out[43] = (byte) (srcPort & 0xFF);
        writeUint32(out, 44, outSeq);
        writeUint32(out, 48, outAck);
        out[52] = 0x50;
        out[53] = (byte) outFlags;

        int tcpCsum = computeIpv6L4Checksum(out, 8, 24, 6, 40, 20);
        out[56] = (byte) ((tcpCsum >>> 8) & 0xFF);
        out[57] = (byte) (tcpCsum & 0xFF);
        return out;
    }

    private static long readUint32(byte[] b, int off) {
        return (((long) (b[off] & 0xFF)) << 24)
            | (((long) (b[off + 1] & 0xFF)) << 16)
            | (((long) (b[off + 2] & 0xFF)) << 8)
            | ((long) (b[off + 3] & 0xFF));
    }

    private static void writeUint32(byte[] b, int off, long val) {
        b[off] = (byte) ((val >>> 24) & 0xFF);
        b[off + 1] = (byte) ((val >>> 16) & 0xFF);
        b[off + 2] = (byte) ((val >>> 8) & 0xFF);
        b[off + 3] = (byte) (val & 0xFF);
    }

    private static int computeIpv4Checksum(byte[] buf, int offset, int len) {
        long sum = 0L;
        for (int i = 0; i < len; i += 2) {
            int word = ((buf[offset + i] & 0xFF) << 8)
                | ((i + 1 < len) ? (buf[offset + i + 1] & 0xFF) : 0);
            sum += word;
        }
        while ((sum >>> 16) != 0) {
            sum = (sum & 0xFFFFL) + (sum >>> 16);
        }
        return (int) (~sum & 0xFFFFL);
    }

    private static int computeIpv4TcpChecksum(byte[] buf, int srcIpOff, int dstIpOff, int tcpOff, int tcpLen) {
        long sum = 0L;
        for (int i = 0; i < 4; i += 2) {
            sum += ((buf[srcIpOff + i] & 0xFF) << 8) | (buf[srcIpOff + i + 1] & 0xFF);
            sum += ((buf[dstIpOff + i] & 0xFF) << 8) | (buf[dstIpOff + i + 1] & 0xFF);
        }
        sum += 6;
        sum += tcpLen;
        for (int i = 0; i < tcpLen; i += 2) {
            int word = ((buf[tcpOff + i] & 0xFF) << 8)
                | ((i + 1 < tcpLen) ? (buf[tcpOff + i + 1] & 0xFF) : 0);
            sum += word;
        }
        while ((sum >>> 16) != 0) {
            sum = (sum & 0xFFFFL) + (sum >>> 16);
        }
        return (int) (~sum & 0xFFFFL);
    }

    private static int computeIpv6L4Checksum(byte[] buf, int srcIpOff, int dstIpOff, int nextHeader, int l4Off, int l4Len) {
        long sum = 0L;
        for (int i = 0; i < 16; i += 2) {
            sum += ((buf[srcIpOff + i] & 0xFF) << 8) | (buf[srcIpOff + i + 1] & 0xFF);
            sum += ((buf[dstIpOff + i] & 0xFF) << 8) | (buf[dstIpOff + i + 1] & 0xFF);
        }
        sum += (l4Len >>> 16) & 0xFFFFL;
        sum += l4Len & 0xFFFFL;
        sum += nextHeader & 0xFF;
        for (int i = 0; i < l4Len; i += 2) {
            int word = ((buf[l4Off + i] & 0xFF) << 8)
                | ((i + 1 < l4Len) ? (buf[l4Off + i + 1] & 0xFF) : 0);
            sum += word;
        }
        while ((sum >>> 16) != 0) {
            sum = (sum & 0xFFFFL) + (sum >>> 16);
        }
        return (int) (~sum & 0xFFFFL);
    }

    private static void writeTunPacket(FileOutputStream tunOut, Object writeLock, byte[] pkt) {
        try {
            synchronized (writeLock) {
                tunOut.write(pkt);
                tunOut.flush();
            }
            rxBytesTotal.addAndGet(pkt.length);
        } catch (Exception ignored) {}
    }
}
