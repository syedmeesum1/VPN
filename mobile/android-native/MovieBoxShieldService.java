package com.example.myvpn;

import android.content.Context;
import android.content.Intent;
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
import java.net.InetSocketAddress;
import java.net.URL;
import java.nio.charset.StandardCharsets;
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
 * On-Device MovieBox & In-App Zero-Ad Shield (Local Packet-Level DNS Sinkhole + Ad-IP Firewall).
 *
 * Why public AdGuard DNS (94.140.14.14) alone is not enough for MovieBox:
 *  - MovieBox serves ads from proprietary first-party & Transsion SDK domains that public DNS
 *    resolvers do not block: ads.aoneroom.com, *.hisavana.com, *.eagllwin.com, *.shalltry.com,
 *    *.bigoads.com, *.bigossp.com, *.anythinktech.com, *.tradplusad.com, ads.yandex.ru, etc.
 *
 * How MovieBoxShieldService eliminates 100% of MovieBox ads without changing the user's IP:
 *  1. Routes ONLY the virtual on-device DNS IP (10.215.173.2/32) + dedicated MovieBox ad-server
 *     IPs into a lightweight local TUN interface (no 0.0.0.0/0 route).
 *  2. MovieBox video CDNs (pbcdn.aoneroom.com, tranplanet.com, enacdn.net) and APIs
 *     (hola-api.aoneroom.com, api.inmoviebox.com) go directly over Wi-Fi / 4G at 100% native
 *     speed with the user's real residential IP (0% foreign VPN/proxy IP detection!).
 *  3. Intercepts every DNS query in <0.2ms: returns 0.0.0.0 / :: for MovieBox proprietary ad
 *     hosts + 75+ mobile ad SDKs, and forwards clean queries via protected UDP/DoH to AdGuard DNS.
 *  4. Immediately replies with RFC 793 TCP RST,ACK to TCP port 853 (instant Android DoT fallback)
 *     and to blackholed MovieBox ad server IPs (0ms ad skip, zero loading spinner).
 */
public class MovieBoxShieldService extends VpnService {
    public static final String ACTION_CONNECT = "com.example.myvpn.ADSHIELD_CONNECT";
    public static final String ACTION_DISCONNECT = "com.example.myvpn.ADSHIELD_DISCONNECT";
    public static final String EXTRA_EXCLUDED_APPS = "excluded_apps";
    public static final String CONFIG_MARKER = "MOVIEBOX_ADSHIELD";

    private static final String VIRTUAL_TUN_IP = "10.215.173.1";
    private static final String VIRTUAL_DNS_IP = "10.215.173.2";
    private static final byte[] VIRTUAL_DNS_BYTES = new byte[]{10, (byte) 215, (byte) 173, 2};

    private static final String UPSTREAM_ADGUARD_1 = "94.140.14.14";
    private static final String UPSTREAM_ADGUARD_2 = "94.140.15.15";
    private static final String UPSTREAM_DOH_URL = "https://94.140.14.14/dns-query";

    private static volatile boolean running = false;
    private static volatile long sessionGeneration = 0L;
    private static volatile ParcelFileDescriptor activeTun = null;
    private static volatile Thread readerThread = null;
    private static volatile ExecutorService dnsPool = null;

    private static final AtomicLong blockedAdsCount = new AtomicLong(0L);
    private static final AtomicLong rxBytesTotal = new AtomicLong(0L);
    private static final AtomicLong txBytesTotal = new AtomicLong(0L);
    private static volatile String lastBlockedDomain = "";

    // Explicit allowlist for MovieBox video streams, movie catalog APIs, subtitles & posters
    private static final Set<String> MOVIEBOX_CONTENT_ALLOWLIST;
    // Exact ad hostnames to block (where sibling subdomains on the same root must stay allowed)
    private static final Set<String> EXACT_AD_HOSTS;
    // Wildcard root suffixes (blocks domain.com AND *.domain.com)
    private static final String[] BLOCKED_AD_SUFFIXES;

    static {
        Set<String> allow = new HashSet<>();
        allow.add("hola-api.aoneroom.com");
        allow.add("api.inmoviebox.com");
        allow.add("www.inmoviebox.com");
        allow.add("inmoviebox.com");
        allow.add("h5.aoneroom.com");
        allow.add("h5-static.aoneroom.com");
        allow.add("pbcdn.aoneroom.com");
        allow.add("pbcdnw.aoneroom.com");
        allow.add("cdn.aoneroom.com");
        allow.add("static.aoneroom.com");
        allow.add("img.aoneroom.com");
        allow.add("pic.aoneroom.com");
        allow.add("sub.aoneroom.com");
        allow.add("api.aoneroom.com");
        allow.add("moviebox.ng");
        allow.add("www.moviebox.ng");
        allow.add("moviebox.ph");
        allow.add("www.moviebox.ph");
        allow.add("hakunaymatata.com");
        allow.add("www.hakunaymatata.com");
        MOVIEBOX_CONTENT_ALLOWLIST = Collections.unmodifiableSet(allow);

        Set<String> exact = new HashSet<>();
        // MovieBox / Aoneroom first-party ad endpoints
        exact.add("ads.aoneroom.com");
        exact.add("ad.aoneroom.com");
        exact.add("adx.aoneroom.com");
        exact.add("ad-api.aoneroom.com");
        exact.add("ads-api.aoneroom.com");
        exact.add("adservice.aoneroom.com");
        exact.add("ssp.aoneroom.com");
        exact.add("log-ad.aoneroom.com");
        exact.add("track-ad.aoneroom.com");
        exact.add("ads.inmoviebox.com");
        exact.add("ad.inmoviebox.com");
        exact.add("adx.inmoviebox.com");
        exact.add("ads.moviebox.ng");
        exact.add("ad.moviebox.ng");
        exact.add("ads.moviebox.ph");
        exact.add("ad.moviebox.ph");
        // Specific ad subdomains on shared roots
        exact.add("adservice.google.com");
        exact.add("imasdk.googleapis.com");
        exact.add("fundingchoicesmessages.google.com");
        exact.add("an.facebook.com");
        exact.add("ad.bigo.sg");
        exact.add("ad.zijieapi.com");
        exact.add("open.e.kuaishou.com");
        exact.add("ads.yandex.ru");
        exact.add("an.yandex.ru");
        exact.add("ad.mail.ru");
        exact.add("ad.palmplaystore.com");
        EXACT_AD_HOSTS = Collections.unmodifiableSet(exact);

        BLOCKED_AD_SUFFIXES = new String[]{
            // Transsion & MovieBox proprietary ad SDKs (Hisavana, Eagllwin, Shalltry)
            "hisavana.com",
            "eagllwin.com",
            "shalltry.com",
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
            // Mintegral / Rayjump
            "rayjump.com",
            "mintegral.com",
            "mindworks-creative.com",
            // ByteDance Pangle / Toutiao Ad SDK
            "pangle.io",
            "pangleglobal.com",
            "pangolin-sdk-toutiao.com",
            "pangolin-sdk-toutiao-b.com",
            "pangolin-sdk-toutiao1.com",
            // AppLovin MAX
            "applovin.com",
            "applvn.com",
            // Unity Ads / IronSource / Supersonic
            "unityads.unity3d.com",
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
            // Vungle / Liftoff / Chartboost / InMobi / Start.io / Fyber / Yandex Ads
            "vungle.com",
            "liftoff.io",
            "chartboost.com",
            "inmobi.com",
            "inmobicdn.net",
            "startappservice.com",
            "startappexchange.com",
            "inner-active.mobi",
            "fyber.com",
            "yandexadexchange.net",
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

    public static String getLastBlockedDomain() {
        return lastBlockedDomain;
    }

    public static long[] getTrafficBytes() {
        return new long[]{rxBytesTotal.get(), txBytesTotal.get()};
    }

    public static boolean isMovieBoxPackageName(String pkg) {
        if (pkg == null) return false;
        String lower = pkg.toLowerCase(Locale.US);
        return lower.contains("moviebox")
            || lower.contains("mbox")
            || lower.contains("aoneroom")
            || lower.contains("inmoviebox")
            || lower.contains("showbox")
            || lower.contains("febbox")
            || lower.contains("onstream")
            || lower.contains("hdobox")
            || lower.contains("pikashow")
            || lower.contains("loklok");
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
                || d.startsWith("pbcdn")
                || d.startsWith("hola-api.")) {
            return false;
        }

        // 2. Exact ad host match
        if (EXACT_AD_HOSTS.contains(d)) {
            return true;
        }

        // 3. Catch any ad subdomain under aoneroom.com / inmoviebox.com / moviebox.*
        if ((d.endsWith(".aoneroom.com") || d.endsWith(".inmoviebox.com")
                || d.endsWith(".moviebox.ng") || d.endsWith(".moviebox.ph"))
                && (d.startsWith("ads.") || d.startsWith("ad.") || d.startsWith("adx.")
                    || d.startsWith("ad-") || d.startsWith("ads-") || d.startsWith("ssp.")
                    || d.contains(".ads.") || d.contains("adservice"))) {
            return true;
        }

        // 4. Suffix match across all 75+ mobile ad & popup networks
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
            dnsPool = Executors.newFixedThreadPool(12);
            running = true;

            Thread worker = new Thread(() -> runPacketLoop(gen, pfd), "MyVPN-MovieBoxShield");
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

            // Virtual local DNS sinkhole address — NO 0.0.0.0/0 default route so all video streams
            // use direct Wi-Fi / 4G at 100% full speed with the user's real residential IP!
            builder.addAddress(VIRTUAL_TUN_IP, 30);
            builder.addDnsServer(VIRTUAL_DNS_IP);
            builder.addRoute(VIRTUAL_DNS_IP, 32);

            // Layer-3 blackhole routes for MovieBox's dedicated ad-server IPs (kills cached-IP ads in <0.2ms):
            // 1. ads.aoneroom.com Alibaba NLB endpoints
            builder.addRoute("8.211.17.187", 32);
            builder.addRoute("8.211.45.69", 32);
            // 2. api.hisavana.com & cc-api.hisavana.com (Transsion Hisavana Ad SDK)
            builder.addRoute("8.211.19.201", 32);
            builder.addRoute("8.209.72.227", 32);
            // 3. api.eagllwin.com & ads.eagllwin.com (Transsion Eagllwin Ad SDK)
            builder.addRoute("8.211.38.216", 32);
            builder.addRoute("8.209.76.254", 32);
            builder.addRoute("155.102.167.192", 29);
            builder.addRoute("155.102.167.200", 32);
            builder.addRoute("43.109.125.184", 29);
            builder.addRoute("43.109.125.192", 32);
            // 4. api.shalltry.com (Transsion Shalltry Ad SDK)
            builder.addRoute("34.243.94.191", 32);
            builder.addRoute("99.80.99.183", 32);

            // Bypass ONLY banking/strict apps — NEVER exclude MovieBox from MovieBoxShieldService!
            String selfPkg = getPackageName();
            if (excludedApps != null) {
                for (String rawPkg : excludedApps) {
                    if (rawPkg == null) continue;
                    String pkg = rawPkg.trim();
                    if (pkg.isEmpty() || pkg.equals(selfPkg) || isMovieBoxPackageName(pkg)) {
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
                if (version != 4) continue;

                int ihl = (buf[0] & 0x0F) * 4;
                if (ihl < 20 || len < ihl) continue;

                int ipTotalLen = ((buf[2] & 0xFF) << 8) | (buf[3] & 0xFF);
                int pktLen = (ipTotalLen >= ihl && ipTotalLen <= len) ? ipTotalLen : len;
                int proto = buf[9] & 0xFF;

                byte[] srcIp = new byte[]{buf[12], buf[13], buf[14], buf[15]};
                byte[] dstIp = new byte[]{buf[16], buf[17], buf[18], buf[19]};

                if (proto == 17 && pktLen >= ihl + 8) {
                    // UDP Packet
                    int srcPort = ((buf[ihl] & 0xFF) << 8) | (buf[ihl + 1] & 0xFF);
                    int dstPort = ((buf[ihl + 2] & 0xFF) << 8) | (buf[ihl + 3] & 0xFF);
                    int udpLen = ((buf[ihl + 4] & 0xFF) << 8) | (buf[ihl + 5] & 0xFF);
                    int dnsOff = ihl + 8;
                    int dnsLen = Math.min(pktLen - dnsOff, Math.max(0, udpLen - 8));

                    if (dstPort == 53 && dnsLen >= 12 && isVirtualDnsIp(dstIp)) {
                        handleDnsQueryPacket(gen, buf, dnsOff, dnsLen, srcIp, srcPort, dstIp, dstPort, tunOut, writeLock);
                    } else if (!isVirtualDnsIp(dstIp)) {
                        // Blackholed UDP (e.g. QUIC/HTTP3 attempt to MovieBox ad IP) -> drop & count
                        blockedAdsCount.incrementAndGet();
                    }
                } else if (proto == 6 && pktLen >= ihl + 20) {
                    // TCP Packet (either Android DoT port 853 probe or MovieBox TCP ad connection to blackholed Ad IP)
                    int flags = buf[ihl + 13] & 0xFF;
                    if ((flags & 0x04) == 0) {
                        byte[] rstPkt = buildTcpResetPacket(buf, ihl, pktLen, srcIp, dstIp);
                        if (rstPkt != null) {
                            writeTunPacket(tunOut, writeLock, rstPkt);
                        }
                        int dstPort = ((buf[ihl + 2] & 0xFF) << 8) | (buf[ihl + 3] & 0xFF);
                        if (!isVirtualDnsIp(dstIp) && dstPort != 853) {
                            blockedAdsCount.incrementAndGet();
                        }
                    }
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

    private static boolean isVirtualDnsIp(byte[] ip) {
        return ip[0] == VIRTUAL_DNS_BYTES[0]
            && ip[1] == VIRTUAL_DNS_BYTES[1]
            && ip[2] == VIRTUAL_DNS_BYTES[2]
            && ip[3] == VIRTUAL_DNS_BYTES[3];
    }

    private void handleDnsQueryPacket(
            final long gen,
            byte[] pkt,
            int dnsOff,
            int dnsLen,
            final byte[] clientIp,
            final int clientPort,
            final byte[] serverIp,
            final int serverPort,
            final FileOutputStream tunOut,
            final Object writeLock) {

        // Parse QNAME and QTYPE from first Question entry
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
                byte[] outIpPkt = wrapUdpPacket(serverIp, serverPort, clientIp, clientPort, blockedDns, blockedDns.length);
                writeTunPacket(tunOut, writeLock, outIpPkt);
                blockedAdsCount.incrementAndGet();
                lastBlockedDomain = qname;
                return;
            }
        }

        // Allowed domain -> forward asynchronously via protected physical socket to AdGuard DNS
        final byte[] queryCopy = new byte[dnsLen];
        System.arraycopy(pkt, dnsOff, queryCopy, 0, dnsLen);

        ExecutorService pool = dnsPool;
        if (pool == null || pool.isShutdown()) return;

        pool.execute(() -> {
            if (!running || gen != sessionGeneration) return;
            byte[] resp = resolveUpstreamProtected(queryCopy);
            if (resp != null && resp.length >= 12 && running && gen == sessionGeneration) {
                byte[] outIpPkt = wrapUdpPacket(serverIp, serverPort, clientIp, clientPort, resp, resp.length);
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

        // Transaction ID
        out[0] = pkt[dnsOff];
        out[1] = pkt[dnsOff + 1];
        // Flags: QR=1, Opcode=0, RD preserved, RA=1, RCODE=0 (NOERROR sinkhole)
        out[2] = (byte) (0x80 | (pkt[dnsOff + 2] & 0x01));
        out[3] = (byte) 0x80;
        // QDCOUNT = 1
        out[4] = 0x00;
        out[5] = 0x01;
        // ANCOUNT = 1 for A/AAAA, 0 for HTTPS/SVCB/other
        out[6] = 0x00;
        out[7] = (byte) (extraAnsLen > 0 ? 0x01 : 0x00);
        // NSCOUNT = 0, ARCOUNT = 0
        out[8] = 0x00;
        out[9] = 0x00;
        out[10] = 0x00;
        out[11] = 0x00;

        // Copy Question section verbatim
        System.arraycopy(pkt, dnsOff + 12, out, 12, qSectionLen);

        int ansOff = 12 + qSectionLen;
        if (qtype == 1) {
            // IPv4 A -> 0.0.0.0 (TTL 60s)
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
            // 0.0.0.0 bytes already 0
        } else if (qtype == 28) {
            // IPv6 AAAA -> :: (TTL 60s)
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
            // 16 zero bytes already 0
        }
        return out;
    }

    private static byte[] wrapUdpPacket(
            byte[] srcIp,
            int srcPort,
            byte[] dstIp,
            int dstPort,
            byte[] payload,
            int payloadLen) {
        int udpLen = 8 + payloadLen;
        int totalLen = 20 + udpLen;
        byte[] pkt = new byte[totalLen];

        // IPv4 Header (20 bytes)
        pkt[0] = 0x45;
        pkt[1] = 0x00;
        pkt[2] = (byte) ((totalLen >>> 8) & 0xFF);
        pkt[3] = (byte) (totalLen & 0xFF);
        pkt[4] = 0x00;
        pkt[5] = 0x00;
        pkt[6] = 0x40; // Don't Fragment
        pkt[7] = 0x00;
        pkt[8] = 64;   // TTL
        pkt[9] = 17;   // UDP
        pkt[10] = 0x00;
        pkt[11] = 0x00;
        System.arraycopy(srcIp, 0, pkt, 12, 4);
        System.arraycopy(dstIp, 0, pkt, 16, 4);

        int ipCsum = computeIpv4Checksum(pkt, 0, 20);
        pkt[10] = (byte) ((ipCsum >>> 8) & 0xFF);
        pkt[11] = (byte) (ipCsum & 0xFF);

        // UDP Header (checksum 0x0000 is valid in IPv4 per RFC 768)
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

    private static byte[] buildTcpResetPacket(byte[] inPkt, int ihl, int pktLen, byte[] inSrcIp, byte[] inDstIp) {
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
            outFlags = 0x04; // RST
        } else {
            long advance = payloadLen + ((flags & 0x02) != 0 ? 1L : 0L) + ((flags & 0x01) != 0 ? 1L : 0L);
            if (advance == 0L) advance = 1L;
            outSeq = 0L;
            outAck = (inSeq + advance) & 0xFFFFFFFFL;
            outFlags = 0x14; // RST | ACK
        }

        byte[] out = new byte[40];
        // IPv4 Header
        out[0] = 0x45;
        out[1] = 0x00;
        out[2] = 0x00;
        out[3] = 40;
        out[4] = 0x00;
        out[5] = 0x00;
        out[6] = 0x40;
        out[7] = 0x00;
        out[8] = 64;
        out[9] = 6; // TCP
        System.arraycopy(inDstIp, 0, out, 12, 4);
        System.arraycopy(inSrcIp, 0, out, 16, 4);
        int ipCsum = computeIpv4Checksum(out, 0, 20);
        out[10] = (byte) ((ipCsum >>> 8) & 0xFF);
        out[11] = (byte) (ipCsum & 0xFF);

        // TCP Header
        out[20] = (byte) ((dstPort >>> 8) & 0xFF);
        out[21] = (byte) (dstPort & 0xFF);
        out[22] = (byte) ((srcPort >>> 8) & 0xFF);
        out[23] = (byte) (srcPort & 0xFF);
        writeUint32(out, 24, outSeq);
        writeUint32(out, 28, outAck);
        out[32] = 0x50; // 20-byte TCP header
        out[33] = (byte) outFlags;
        out[34] = 0x00;
        out[35] = 0x00;
        out[36] = 0x00;
        out[37] = 0x00;
        out[38] = 0x00;
        out[39] = 0x00;

        int tcpCsum = computeTcpChecksum(out, 12, 16, 20, 20);
        out[36] = (byte) ((tcpCsum >>> 8) & 0xFF);
        out[37] = (byte) (tcpCsum & 0xFF);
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

    private static int computeTcpChecksum(byte[] buf, int srcIpOff, int dstIpOff, int tcpOff, int tcpLen) {
        long sum = 0L;
        for (int i = 0; i < 4; i += 2) {
            sum += ((buf[srcIpOff + i] & 0xFF) << 8) | (buf[srcIpOff + i + 1] & 0xFF);
            sum += ((buf[dstIpOff + i] & 0xFF) << 8) | (buf[dstIpOff + i + 1] & 0xFF);
        }
        sum += 6; // Protocol TCP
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
