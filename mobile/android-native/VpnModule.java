package com.example.myvpn;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.TrafficStats;
import android.net.Uri;
import android.net.VpnService;
import android.os.Build;
import android.os.PowerManager;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import com.facebook.react.bridge.ActivityEventListener;
import com.facebook.react.bridge.Arguments;
import com.facebook.react.bridge.BaseActivityEventListener;
import com.facebook.react.bridge.Promise;
import com.facebook.react.bridge.ReactApplicationContext;
import com.facebook.react.bridge.ReactContextBaseJavaModule;
import com.facebook.react.bridge.ReactMethod;
import com.facebook.react.bridge.ReadableArray;
import com.facebook.react.bridge.ReadableMap;
import com.facebook.react.bridge.WritableArray;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.modules.core.DeviceEventManagerModule;
import com.tim.openvpn.service.OpenVPNService;
import com.wireguard.android.backend.GoBackend;
import com.wireguard.android.backend.Statistics;
import com.wireguard.android.backend.Tunnel;
import com.wireguard.config.Config;
import com.wireguard.crypto.KeyPair;
import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.NetworkInterface;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.ArrayList;
import java.util.Collections;
import java.util.Enumeration;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import javax.net.ssl.SNIHostName;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLParameters;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;
import org.json.JSONObject;

public class VpnModule extends ReactContextBaseJavaModule {
    private static final int REQ_VPN = 1001;

    // Shared static tunnel engine so VpnKeepAliveService can heal tunnels natively in background
    private static GoBackend sharedBackend;
    private static volatile boolean ovpnMode = false;
    private static volatile boolean adShieldMode = false;
    private static volatile long ovpnBaseRx = 0L;
    private static volatile long ovpnBaseTx = 0L;
    private static volatile boolean connectingNow = false;
    private static volatile boolean bridgeRunning = false;
    private static volatile long bridgeGen = 0L;
    private static volatile Socket bridgeTcp;
    private static volatile DataOutputStream bridgeOut;
    private static DatagramSocket bridgeUdp;

    private static final Tunnel sharedTunnel = new Tunnel() {
        @Override
        public String getName() {
            return "myvpn";
        }

        @Override
        public void onStateChange(State newState) {}
    };

    private String pendingConfig;
    private List<String> pendingExcluded = Collections.emptyList();
    private Promise pendingPromise;

    /** Where the WireGuard-over-TCP bridge connects; tls=true is the stealth (HTTPS look-alike) mode. */
    private static class BridgeTarget {
        String host;
        int port;
        boolean tls;
        String sni;
        byte[] key;
        String pin;
    }

    private static class WarpRegistration {
        String config;
        String assignedIp;
    }

    private final ActivityEventListener activityListener = new BaseActivityEventListener() {
        @Override
        public void onActivityResult(Activity activity, int requestCode, int resultCode, Intent data) {
            if (requestCode != REQ_VPN || pendingPromise == null) return;
            Promise p = pendingPromise;
            String cfg = pendingConfig;
            pendingPromise = null;
            pendingConfig = null;
            if (resultCode == Activity.RESULT_OK && cfg != null) {
                startTunnel(cfg, pendingExcluded, p);
            } else {
                p.reject("DENIED", "VPN permission denied");
            }
            pendingExcluded = Collections.emptyList();
        }
    };

    public VpnModule(ReactApplicationContext reactContext) {
        super(reactContext);
        reactContext.addActivityEventListener(activityListener);
    }

    @Override
    public String getName() {
        return "VpnModule";
    }

    private static synchronized GoBackend getBackend(Context context) {
        if (sharedBackend == null) {
            sharedBackend = new GoBackend(context.getApplicationContext());
        }
        return sharedBackend;
    }

    public static boolean isConnectingNow() {
        return connectingNow;
    }

    /** Called by VpnKeepAliveService background watchdog when tunnel drops while YouTube/other apps are open. */
    public static synchronized void restoreFromWatchdog(Context appCtx, String savedCfg) {
        if (connectingNow || savedCfg == null || savedCfg.trim().isEmpty()) return;
        if (!VpnKeepAliveService.shouldRun(appCtx)) return;
        if (VpnService.prepare(appCtx) != null) return;
        if (isSystemVpnActiveStatic(appCtx)) return;

        connectingNow = true;
        try {
            List<String> savedExcluded = filterInstalledPackagesStatic(appCtx, VpnKeepAliveService.getSavedExcludedApps(appCtx));
            if (isAdShieldConfigStatic(savedCfg)) {
                try { getBackend(appCtx).setState(sharedTunnel, Tunnel.State.DOWN, null); } catch (Exception ignored) {}
                stopWgTcpBridge();
                MyOpenVpnService.stopTunnel(appCtx);
                try { OpenVPNService.Companion.stopService(appCtx); } catch (Exception ignored) {}
                ovpnMode = false;
                adShieldMode = true;
                MovieBoxShieldService.startShield(appCtx, savedExcluded);
                return;
            }
            if (adShieldMode || MovieBoxShieldService.isRunning()) {
                MovieBoxShieldService.stopShield(appCtx);
                adShieldMode = false;
            }
            if (isOpenVpnConfigStatic(savedCfg)) {
                try { getBackend(appCtx).setState(sharedTunnel, Tunnel.State.DOWN, null); } catch (Exception ignored) {}
                stopWgTcpBridge();
                ovpnMode = true;
                boolean useAdblock = savedCfg.contains("94.140.14.14");
                MyOpenVpnService.startTunnel(appCtx, ensureOvpnDnsStatic(savedCfg), savedExcluded, useAdblock);
                return;
            }

            if (ovpnMode || MyOpenVpnService.isConnected()) {
                MyOpenVpnService.stopTunnel(appCtx);
                try { OpenVPNService.Companion.stopService(appCtx); } catch (Exception ignored) {}
                ovpnMode = false;
            }
            stopWgTcpBridge();
            String finalCfg = normalizeWgConfigStatic(injectWgExcludedAppsStatic(savedCfg, savedExcluded), isWarpConfig(savedCfg));
            BridgeTarget bt = parseBridgeTargetStatic(finalCfg);
            if (bt != null) {
                int lPort = startWgTcpBridge(bt);
                String allowed = excludeIpFromAllStatic(bt.host);
                if (hasIpv6AddressStatic(finalCfg)) {
                    allowed = allowed + ", ::/0";
                }
                finalCfg = finalCfg
                    .replaceAll("(?im)^(Endpoint\\s*=\\s*).*$", "$1127.0.0.1:" + lPort)
                    .replaceAll("(?im)^(AllowedIPs\\s*=\\s*).*$", "$1" + allowed);
            }
            Config parsed = Config.parse(new ByteArrayInputStream(finalCfg.getBytes(StandardCharsets.UTF_8)));
            try { getBackend(appCtx).setState(sharedTunnel, Tunnel.State.DOWN, null); } catch (Exception ignored) {}
            getBackend(appCtx).setState(sharedTunnel, Tunnel.State.UP, parsed);
        } catch (Exception ignored) {
        } finally {
            connectingNow = false;
        }
    }

    @ReactMethod
    public void connect(String cfg, ReadableArray excludedApps, Promise promise) {
        if (cfg == null || cfg.trim().isEmpty()) {
            promise.reject("ARG", "No VPN config provided");
            return;
        }
        List<String> excluded = new ArrayList<>();
        if (excludedApps != null) {
            for (int i = 0; i < excludedApps.size(); i++) {
                String pkg = excludedApps.getString(i);
                if (pkg != null && !pkg.trim().isEmpty()) excluded.add(pkg.trim());
            }
        }
        Intent prepare = VpnService.prepare(getReactApplicationContext());
        if (prepare != null) {
            Activity activity = getCurrentActivity();
            if (activity == null) {
                promise.reject("NO_ACTIVITY", "Open MyVPN once to grant VPN permission");
                return;
            }
            pendingConfig = cfg;
            pendingExcluded = excluded;
            pendingPromise = promise;
            activity.startActivityForResult(prepare, REQ_VPN);
        } else {
            startTunnel(cfg, excluded, promise);
        }
    }

    @ReactMethod
    public void openVpnSettings(Promise promise) {
        try {
            ReactApplicationContext ctx = getReactApplicationContext();
            Intent intent = new Intent(Settings.ACTION_VPN_SETTINGS);
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(intent);
            promise.resolve(true);
        } catch (Exception e) {
            promise.resolve(false);
        }
    }

    @ReactMethod
    public void getPrivateDnsStatus(Promise promise) {
        WritableMap map = Arguments.createMap();
        try {
            ReactApplicationContext ctx = getReactApplicationContext();
            String mode = Settings.Global.getString(ctx.getContentResolver(), "private_dns_mode");
            String host = Settings.Global.getString(ctx.getContentResolver(), "private_dns_specifier");
            String safeMode = mode != null ? mode.trim() : "opportunistic";
            String safeHost = host != null ? host.trim() : "";
            boolean adguardOn = "hostname".equalsIgnoreCase(safeMode)
                && safeHost.toLowerCase().contains("adguard");
            map.putString("mode", safeMode);
            map.putString("hostname", safeHost);
            map.putBoolean("isAdguardActive", adguardOn);
        } catch (Exception e) {
            map.putString("mode", "unknown");
            map.putString("hostname", "");
            map.putBoolean("isAdguardActive", false);
        }
        promise.resolve(map);
    }

    @ReactMethod
    public void openPrivateDnsSettings(Promise promise) {
        ReactApplicationContext ctx = getReactApplicationContext();
        String[] actions = new String[]{
            Settings.ACTION_WIRELESS_SETTINGS,
            "android.settings.NETWORK_OPERATOR_SETTINGS",
            Settings.ACTION_SETTINGS
        };
        for (String action : actions) {
            try {
                Intent intent = new Intent(action);
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
                promise.resolve(true);
                return;
            } catch (Exception ignored) {}
        }
        promise.resolve(false);
    }

    @ReactMethod
    public void copyToClipboard(String text, Promise promise) {
        try {
            ReactApplicationContext ctx = getReactApplicationContext();
            ClipboardManager cm = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null) {
                cm.setPrimaryClip(ClipData.newPlainText("MyVPN", text != null ? text : ""));
                promise.resolve(true);
                return;
            }
        } catch (Exception ignored) {}
        promise.resolve(false);
    }

    @ReactMethod
    public void isBatteryOptimized(Promise promise) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                ReactApplicationContext ctx = getReactApplicationContext();
                PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
                boolean ignoring = pm != null && pm.isIgnoringBatteryOptimizations(ctx.getPackageName());
                promise.resolve(!ignoring);
                return;
            }
        } catch (Exception ignored) {}
        promise.resolve(false);
    }

    @ReactMethod
    public void requestBatteryExemption(Promise promise) {
        try {
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                ReactApplicationContext ctx = getReactApplicationContext();
                PowerManager pm = (PowerManager) ctx.getSystemService(Context.POWER_SERVICE);
                if (pm != null && !pm.isIgnoringBatteryOptimizations(ctx.getPackageName())) {
                    Intent intent = new Intent(
                        Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS,
                        Uri.parse("package:" + ctx.getPackageName())
                    );
                    intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    ctx.startActivity(intent);
                }
            }
            promise.resolve(true);
        } catch (Exception e) {
            try {
                ReactApplicationContext ctx = getReactApplicationContext();
                Intent fallback = new Intent(Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS);
                fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(fallback);
                promise.resolve(true);
            } catch (Exception e2) {
                promise.resolve(false);
            }
        }
    }

    private static String classifyVpnSensitiveApp(String pkg, String label) {
        String hay = ((pkg != null ? pkg : "") + " " + (label != null ? label : "")).toLowerCase();
        if (hay.contains("oneroom") || hay.contains("aoneroom") || hay.contains("moviebox")
                || hay.contains("movie box") || hay.contains("mbox") || hay.contains("inmoviebox")
                || hay.contains("coihub") || hay.contains("hakunaymatata")
                || hay.contains("showbox") || hay.contains("febbox") || hay.contains("onstream")
                || hay.contains("hdobox") || hay.contains("hdo box") || hay.contains("pikashow")
                || hay.contains("loklok") || hay.contains("castle")) {
            return "moviebox";
        }
        if (hay.contains("jazzcash") || hay.contains("easypaisa") || hay.contains("sadapay")
                || hay.contains("nayapay") || hay.contains("meezan") || hay.contains("hbl")
                || hay.contains("ubldigital") || hay.contains("alfalah") || hay.contains("mcb")
                || hay.contains("faysal") || hay.contains("askari") || hay.contains("alliedbank")
                || hay.contains("raast") || hay.contains("zindigi") || hay.contains("upaisa")
                || hay.contains("konnect") || hay.contains("banking") || hay.contains("paypal")
                || hay.contains("netflix") || hay.contains("primevideo") || hay.contains("disney")) {
            return "banking";
        }
        return "other";
    }

    @ReactMethod
    public void openMovieBoxAppInfo(String preferredPkg, Promise promise) {
        try {
            ReactApplicationContext ctx = getReactApplicationContext();
            PackageManager pm = ctx.getPackageManager();
            String targetPkg = null;

            if (preferredPkg != null && !preferredPkg.trim().isEmpty()) {
                try {
                    pm.getApplicationInfo(preferredPkg.trim(), 0);
                    targetPkg = preferredPkg.trim();
                } catch (Exception ignored) {}
            }

            if (targetPkg == null) {
                String[] knownCandidates = new String[]{
                    "com.community.oneroom",
                    "com.community.mbox.in",
                    "com.mundo.oneroom",
                    "com.transsnet.oneroom",
                    "com.aoneroom.moviebox"
                };
                for (String cand : knownCandidates) {
                    try {
                        pm.getApplicationInfo(cand, 0);
                        targetPkg = cand;
                        break;
                    } catch (Exception ignored) {}
                }
            }

            if (targetPkg == null) {
                Intent mainIntent = new Intent(Intent.ACTION_MAIN, null);
                mainIntent.addCategory(Intent.CATEGORY_LAUNCHER);
                List<ResolveInfo> infos = pm.queryIntentActivities(mainIntent, 0);
                for (ResolveInfo ri : infos) {
                    String pkg = ri.activityInfo != null ? ri.activityInfo.packageName : null;
                    if (pkg != null && MovieBoxShieldService.isMovieBoxApp(ctx, pkg)) {
                        targetPkg = pkg;
                        break;
                    }
                }
            }

            if (targetPkg != null) {
                Intent intent = new Intent(
                    Settings.ACTION_APPLICATION_DETAILS_SETTINGS,
                    Uri.parse("package:" + targetPkg)
                );
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(intent);
                WritableMap out = Arguments.createMap();
                out.putBoolean("opened", true);
                out.putString("packageName", targetPkg);
                promise.resolve(out);
                return;
            }

            Intent fallback = new Intent(Settings.ACTION_MANAGE_APPLICATIONS_SETTINGS);
            fallback.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(fallback);
            WritableMap out = Arguments.createMap();
            out.putBoolean("opened", true);
            out.putString("packageName", "");
            promise.resolve(out);
        } catch (Exception e) {
            WritableMap out = Arguments.createMap();
            out.putBoolean("opened", false);
            out.putString("packageName", "");
            promise.resolve(out);
        }
    }

    @ReactMethod
    public void getInstalledApps(Promise promise) {
        new Thread(() -> {
            try {
                ReactApplicationContext ctx = getReactApplicationContext();
                PackageManager pm = ctx.getPackageManager();
                Intent mainIntent = new Intent(Intent.ACTION_MAIN, null);
                mainIntent.addCategory(Intent.CATEGORY_LAUNCHER);
                List<ResolveInfo> infos = pm.queryIntentActivities(mainIntent, 0);
                Set<String> seen = new HashSet<>();
                List<WritableMap> items = new ArrayList<>();
                String selfPkg = ctx.getPackageName();
                for (ResolveInfo ri : infos) {
                    String pkg = ri.activityInfo.packageName;
                    if (pkg == null || pkg.equals(selfPkg) || !seen.add(pkg)) continue;
                    String label = ri.loadLabel(pm).toString();
                    String cat = classifyVpnSensitiveApp(pkg, label);
                    WritableMap m = Arguments.createMap();
                    m.putString("packageName", pkg);
                    m.putString("label", label);
                    m.putString("category", cat);
                    // CRITICAL: Only banking/payment apps should be excluded from VPN.
                    // Excluding MovieBox from VpnService bypasses MyVPN's AdBlocker!
                    m.putBoolean("vpnSensitive", "banking".equals(cat));
                    items.add(m);
                }
                Collections.sort(items, (a, b) -> {
                    int rankA = "banking".equals(a.getString("category")) ? 0 : ("moviebox".equals(a.getString("category")) ? 1 : 2);
                    int rankB = "banking".equals(b.getString("category")) ? 0 : ("moviebox".equals(b.getString("category")) ? 1 : 2);
                    if (rankA != rankB) return rankA - rankB;
                    return a.getString("label").compareToIgnoreCase(b.getString("label"));
                });
                WritableArray arr = Arguments.createArray();
                for (WritableMap m : items) arr.pushMap(m);
                promise.resolve(arr);
            } catch (Exception e) {
                promise.reject("APPS", e.getMessage() != null ? e.getMessage() : e.toString());
            }
        }).start();
    }

    @ReactMethod
    public void disconnect(Promise promise) {
        new Thread(() -> {
            try {
                Context appCtx = getReactApplicationContext().getApplicationContext();
                VpnKeepAliveService.stop(appCtx);
                try {
                    getBackend(appCtx).setState(sharedTunnel, Tunnel.State.DOWN, null);
                } catch (Exception ignored) {}
                stopWgTcpBridge();
                MovieBoxShieldService.stopShield(appCtx);
                MyOpenVpnService.stopTunnel(appCtx);
                try {
                    OpenVPNService.Companion.stopService(appCtx);
                } catch (Exception ignored) {}
                ovpnMode = false;
                adShieldMode = false;
                promise.resolve(true);
            } catch (Exception e) {
                promise.reject("VPN", e.getMessage() != null ? e.getMessage() : e.toString());
            }
        }).start();
    }

    @ReactMethod
    public void status(Promise promise) {
        Context appCtx = getReactApplicationContext().getApplicationContext();
        if (MovieBoxShieldService.isRunning() || MyOpenVpnService.isConnected()) {
            promise.resolve("UP");
            return;
        }
        try {
            if (getBackend(appCtx).getState(sharedTunnel) == Tunnel.State.UP) {
                promise.resolve("UP");
                return;
            }
        } catch (Exception ignored) {}
        promise.resolve(isSystemVpnActiveStatic(appCtx) ? "UP" : "DOWN");
    }

    @ReactMethod
    public void stats(Promise promise) {
        WritableMap map = Arguments.createMap();
        Context appCtx = getReactApplicationContext().getApplicationContext();
        try {
            map.putDouble("blockedAds", (double) MovieBoxShieldService.getBlockedCount());
            map.putDouble("dnsQueries", (double) MovieBoxShieldService.getDnsQueriesCount());
            map.putString("lastBlockedDomain", MovieBoxShieldService.getLastBlockedDomain());
            map.putBoolean("adShieldActive", MovieBoxShieldService.isRunning());
            if (adShieldMode || MovieBoxShieldService.isRunning()) {
                long[] tb = MovieBoxShieldService.getTrafficBytes();
                long physRx = Math.max(0L, TrafficStats.getTotalRxBytes() - ovpnBaseRx);
                long physTx = Math.max(0L, TrafficStats.getTotalTxBytes() - ovpnBaseTx);
                map.putDouble("rx", (double) Math.max(tb[0], physRx));
                map.putDouble("tx", (double) Math.max(tb[1], physTx));
            } else if (ovpnMode || MyOpenVpnService.isConnected()) {
                long[] tb = MyOpenVpnService.getTransportBytes();
                long rx = tb[0];
                long tx = tb[1];
                if (rx == 0L && tx == 0L) {
                    rx = Math.max(0L, TrafficStats.getTotalRxBytes() - ovpnBaseRx);
                    tx = Math.max(0L, TrafficStats.getTotalTxBytes() - ovpnBaseTx);
                }
                map.putDouble("rx", (double) rx);
                map.putDouble("tx", (double) tx);
            } else {
                Statistics s = getBackend(appCtx).getStatistics(sharedTunnel);
                map.putDouble("rx", (double) s.totalRx());
                map.putDouble("tx", (double) s.totalTx());
            }
        } catch (Exception e) {
            map.putDouble("rx", 0);
            map.putDouble("tx", 0);
            map.putDouble("blockedAds", (double) MovieBoxShieldService.getBlockedCount());
            map.putDouble("dnsQueries", (double) MovieBoxShieldService.getDnsQueriesCount());
            map.putString("lastBlockedDomain", MovieBoxShieldService.getLastBlockedDomain());
            map.putBoolean("adShieldActive", MovieBoxShieldService.isRunning());
        }
        promise.resolve(map);
    }

    /**
     * Parallel phone-side live ping scanner: measures direct TCP RTT (ms) from the user's underlying
     * physical ISP network (PTCL / SIM / Wi-Fi, bypassing any active VPN) to up to 36 servers in <2s.
     */
    @ReactMethod
    public void pingServers(ReadableArray targets, Promise promise) {
        if (targets == null || targets.size() == 0) {
            promise.resolve(Arguments.createMap());
            return;
        }
        new Thread(() -> {
            Context appCtx = getReactApplicationContext().getApplicationContext();
            final Network physNet = findPhysicalNetwork(appCtx);
            int count = targets.size();
            ConcurrentHashMap<String, Integer> results = new ConcurrentHashMap<>();
            ExecutorService pool = Executors.newFixedThreadPool(Math.min(18, Math.max(1, count)));
            CountDownLatch latch = new CountDownLatch(count);

            for (int i = 0; i < count; i++) {
                final ReadableMap item = targets.getMap(i);
                if (item == null) {
                    latch.countDown();
                    continue;
                }
                final String id = item.hasKey("id") ? item.getString("id") : null;
                final String host = item.hasKey("host") ? item.getString("host") : null;
                final int port = item.hasKey("port") ? item.getInt("port") : 443;
                if (id == null || host == null || host.trim().isEmpty()) {
                    latch.countDown();
                    continue;
                }
                pool.execute(() -> {
                    try {
                        int rtt = measureCleanVpnRtt(physNet, host.trim(), port > 0 ? port : 443, 1850);
                        results.put(id, rtt);
                    } finally {
                        latch.countDown();
                    }
                });
            }

            try {
                latch.await(2050, TimeUnit.MILLISECONDS);
            } catch (InterruptedException ignored) {}
            pool.shutdownNow();

            WritableMap out = Arguments.createMap();
            for (java.util.Map.Entry<String, Integer> entry : results.entrySet()) {
                out.putInt(entry.getKey(), entry.getValue());
            }
            promise.resolve(out);
        }).start();
    }

    /**
     * Commercial VPN live tunnel health check: verifies real HTTPS payload reachability AND measures
     * clean 1-RTT network ping (ms) for YouTube, Telegram, and Cloudflare over TRANSPORT_VPN.
     */
    @ReactMethod
    public void runDiagnostics(Promise promise) {
        new Thread(() -> {
            Context appCtx = getReactApplicationContext().getApplicationContext();
            Network vpnNet = findActiveVpnNetwork(appCtx);
            boolean vpnActive = vpnNet != null || isSystemVpnActiveStatic(appCtx);

            final int[] ytMs = new int[]{-1};
            final int[] tgMs = new int[]{-1};
            final int[] webMs = new int[]{-1};
            final String[] traceIp = new String[]{""};
            final String[] traceLoc = new String[]{""};
            final String[] traceWarp = new String[]{"off"};

            CountDownLatch latch = new CountDownLatch(3);

            // 1. Real YouTube multi-packet media test + clean 1-RTT ping
            new Thread(() -> {
                try {
                    int loadMs = downloadPayloadOverNetwork(
                        vpnNet,
                        "https://i.ytimg.com/vi/jNQXAC9IVRw/mqdefault.jpg",
                        6144,
                        4000
                    );
                    if (loadMs < 0) {
                        loadMs = probeLatencyOverNetwork(vpnNet, "https://www.youtube.com/generate_204", 3500);
                    }
                    if (loadMs > 0) {
                        int cleanRtt = measureCleanVpnRtt(vpnNet, "i.ytimg.com", 443, 2400);
                        ytMs[0] = cleanRtt > 0 ? cleanRtt : Math.max(25, loadMs / 4);
                    }
                } finally {
                    latch.countDown();
                }
            }).start();

            // 2. Real Telegram reachability test + clean 1-RTT ping
            new Thread(() -> {
                try {
                    int loadMs = probeLatencyOverNetwork(vpnNet, "https://api.telegram.org", 4000);
                    if (loadMs < 0) {
                        loadMs = probeLatencyOverNetwork(vpnNet, "https://telegram.org", 3500);
                    }
                    if (loadMs > 0) {
                        int cleanRtt = measureCleanVpnRtt(vpnNet, "api.telegram.org", 443, 2400);
                        tgMs[0] = cleanRtt > 0 ? cleanRtt : Math.max(30, loadMs / 4);
                    }
                } finally {
                    latch.countDown();
                }
            }).start();

            // 3. Unfiltered Web + Exit IP & Country via Cloudflare trace + clean 1-RTT ping
            new Thread(() -> {
                String[] traceUrls = new String[]{
                    "https://www.cloudflare.com/cdn-cgi/trace",
                    "https://1.1.1.1/cdn-cgi/trace"
                };
                try {
                    for (String tUrl : traceUrls) {
                        HttpURLConnection conn = null;
                        try {
                            long t0 = System.currentTimeMillis();
                            URL url = new URL(tUrl);
                            conn = (HttpURLConnection) (vpnNet != null ? vpnNet.openConnection(url) : url.openConnection());
                            conn.setInstanceFollowRedirects(true);
                            conn.setConnectTimeout(3500);
                            conn.setReadTimeout(3500);
                            conn.setUseCaches(false);
                            conn.setRequestProperty("Connection", "close");
                            int code = conn.getResponseCode();
                            if (code >= 200 && code < 400) {
                                try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                                    String line;
                                    while ((line = br.readLine()) != null) {
                                        if (line.startsWith("ip=")) traceIp[0] = line.substring(3).trim();
                                        else if (line.startsWith("loc=")) traceLoc[0] = line.substring(4).trim();
                                        else if (line.startsWith("warp=")) traceWarp[0] = line.substring(5).trim();
                                    }
                                }
                                int loadMs = Math.max(1, (int) (System.currentTimeMillis() - t0));
                                int cleanRtt = measureCleanVpnRtt(vpnNet, "1.1.1.1", 443, 2400);
                                if (cleanRtt <= 0) {
                                    cleanRtt = measureCleanVpnRtt(vpnNet, "www.cloudflare.com", 443, 2400);
                                }
                                webMs[0] = cleanRtt > 0 ? cleanRtt : Math.max(20, loadMs / 4);
                                break;
                            }
                        } catch (Exception ignored) {
                        } finally {
                            if (conn != null) {
                                try { conn.disconnect(); } catch (Exception ignored) {}
                            }
                        }
                    }
                } finally {
                    latch.countDown();
                }
            }).start();

            try {
                latch.await(4800, TimeUnit.MILLISECONDS);
            } catch (InterruptedException ignored) {}

            WritableMap out = Arguments.createMap();
            out.putBoolean("vpnActive", vpnActive);
            out.putBoolean("youtubeOk", ytMs[0] > 0);
            out.putInt("youtubeMs", ytMs[0]);
            out.putBoolean("telegramOk", tgMs[0] > 0);
            out.putInt("telegramMs", tgMs[0]);
            out.putBoolean("webOk", webMs[0] > 0);
            out.putInt("webMs", webMs[0]);
            out.putString("ip", traceIp[0]);
            out.putString("countryCode", traceLoc[0]);
            out.putString("warp", traceWarp[0]);
            promise.resolve(out);
        }).start();
    }

    private static int measureCleanVpnRtt(Network net, String host, int port, int timeoutMs) {
        Socket sock = null;
        try {
            InetAddress addr = (net != null) ? net.getByName(host) : InetAddress.getByName(host);
            sock = (net != null) ? net.getSocketFactory().createSocket() : new Socket();
            long t0 = System.nanoTime();
            sock.connect(new InetSocketAddress(addr, port), timeoutMs);
            return Math.max(1, (int) ((System.nanoTime() - t0) / 1_000_000L));
        } catch (Exception e) {
            return -1;
        } finally {
            if (sock != null) {
                try { sock.close(); } catch (Exception ignored) {}
            }
        }
    }

    private static Network findPhysicalNetwork(Context context) {
        try {
            ConnectivityManager cm = (ConnectivityManager) context.getApplicationContext().getSystemService(Context.CONNECTIVITY_SERVICE);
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

    private static Network findActiveVpnNetwork(Context context) {
        try {
            ConnectivityManager cm = (ConnectivityManager) context.getApplicationContext().getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return null;
            for (Network net : cm.getAllNetworks()) {
                NetworkCapabilities caps = cm.getNetworkCapabilities(net);
                if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
                    return net;
                }
            }
        } catch (Exception ignored) {}
        return null;
    }

    private static int probeLatencyOverNetwork(Network net, String urlStr, int timeoutMs) {
        HttpURLConnection conn = null;
        try {
            long t0 = System.currentTimeMillis();
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) (net != null ? net.openConnection(url) : url.openConnection());
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(timeoutMs);
            conn.setReadTimeout(timeoutMs);
            conn.setUseCaches(false);
            conn.setRequestProperty("Connection", "close");
            conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36");
            int code = conn.getResponseCode();
            // HTTP 200..499 proves DNS + TCP/TLS handshake + response arrived from target server
            if (code >= 200 && code < 500) {
                return Math.max(1, (int) (System.currentTimeMillis() - t0));
            }
            return -1;
        } catch (Exception e) {
            return -1;
        } finally {
            if (conn != null) {
                try { conn.disconnect(); } catch (Exception ignored) {}
            }
        }
    }

    /**
     * Downloads at least minBytes of real HTTPS payload over the VPN Network so broken MTU,
     * DPI large-packet blackholing, or 0-kbps choked volunteer servers are caught immediately.
     */
    private static int downloadPayloadOverNetwork(Network net, String urlStr, int minBytes, int timeoutMs) {
        HttpURLConnection conn = null;
        try {
            long t0 = System.currentTimeMillis();
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) (net != null ? net.openConnection(url) : url.openConnection());
            conn.setInstanceFollowRedirects(true);
            conn.setConnectTimeout(timeoutMs);
            conn.setReadTimeout(timeoutMs);
            conn.setUseCaches(false);
            conn.setRequestProperty("Connection", "close");
            conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36");
            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) return -1;
            int total = 0;
            byte[] buf = new byte[4096];
            try (InputStream in = conn.getInputStream()) {
                int n;
                while ((n = in.read(buf)) != -1) {
                    total += n;
                    if (total >= minBytes) break;
                }
            }
            if (total >= minBytes || total >= 2048) {
                return Math.max(1, (int) (System.currentTimeMillis() - t0));
            }
            return -1;
        } catch (Exception e) {
            return -1;
        } finally {
            if (conn != null) {
                try { conn.disconnect(); } catch (Exception ignored) {}
            }
        }
    }

    private static boolean isSlowPhysicalNetwork(Context context, int measuredRttMs) {
        if (measuredRttMs >= 420) return true;
        try {
            ConnectivityManager cm = (ConnectivityManager) context.getApplicationContext().getSystemService(Context.CONNECTIVITY_SERVICE);
            if (cm == null) return false;
            Network phys = findPhysicalNetwork(context);
            if (phys == null) return false;
            NetworkCapabilities caps = cm.getNetworkCapabilities(phys);
            if (caps != null) {
                int downKbps = caps.getLinkDownstreamBandwidthKbps();
                if (downKbps > 0 && downKbps < 1500) {
                    return true;
                }
            }
        } catch (Exception ignored) {}
        return false;
    }

    /**
     * Fast & Low-Bandwidth Parallel YouTube Verification over TRANSPORT_VPN:
     * Concurrently races lightweight 0-byte HTTP 204 probes and small YouTube media headers,
     * adapting payload size & timeout automatically when the user's physical internet is slow.
     */
    private static boolean verifyTunnelInternet(Context appCtx, long maxWaitMs, boolean slowLink) throws InterruptedException {
        long deadline = System.currentTimeMillis() + maxWaitMs;
        Thread.sleep(90);
        final int probeTimeout = slowLink ? 3600 : 2300;
        final int minMediaBytes = slowLink ? 1024 : 2048;

        while (System.currentTimeMillis() < deadline) {
            final Network vpnNet = findActiveVpnNetwork(appCtx);
            if (vpnNet == null) {
                Thread.sleep(80);
                continue;
            }

            final boolean[] passed = new boolean[]{false};
            final CountDownLatch firstSuccessOrAllDone = new CountDownLatch(1);
            final java.util.concurrent.atomic.AtomicInteger remaining = new java.util.concurrent.atomic.AtomicInteger(3);

            new Thread(() -> {
                try {
                    int ms = downloadPayloadOverNetwork(
                        vpnNet,
                        "https://i.ytimg.com/vi/jNQXAC9IVRw/default.jpg",
                        minMediaBytes,
                        probeTimeout
                    );
                    if (ms > 0) {
                        passed[0] = true;
                        firstSuccessOrAllDone.countDown();
                    }
                } finally {
                    if (remaining.decrementAndGet() == 0) {
                        firstSuccessOrAllDone.countDown();
                    }
                }
            }).start();

            new Thread(() -> {
                try {
                    int ms = probeLatencyOverNetwork(vpnNet, "https://www.youtube.com/generate_204", probeTimeout);
                    if (ms > 0) {
                        passed[0] = true;
                        firstSuccessOrAllDone.countDown();
                    }
                } finally {
                    if (remaining.decrementAndGet() == 0) {
                        firstSuccessOrAllDone.countDown();
                    }
                }
            }).start();

            new Thread(() -> {
                try {
                    int ms = probeLatencyOverNetwork(vpnNet, "https://www.gstatic.com/generate_204", probeTimeout);
                    if (ms > 0) {
                        passed[0] = true;
                        firstSuccessOrAllDone.countDown();
                    }
                } finally {
                    if (remaining.decrementAndGet() == 0) {
                        firstSuccessOrAllDone.countDown();
                    }
                }
            }).start();

            long waitSlice = Math.max(250L, Math.min((long) probeTimeout + 200L, deadline - System.currentTimeMillis()));
            firstSuccessOrAllDone.await(waitSlice, TimeUnit.MILLISECONDS);
            if (passed[0]) {
                return true;
            }
            Thread.sleep(150);
        }
        return false;
    }

    private static void waitForVpnDown(Context appCtx, long maxWaitMs) throws InterruptedException {
        long deadline = System.currentTimeMillis() + maxWaitMs;
        while (System.currentTimeMillis() < deadline) {
            if (!isSystemVpnActiveStatic(appCtx)) return;
            Thread.sleep(90);
        }
    }

    public static boolean isSystemVpnActiveStatic(Context context) {
        if (MovieBoxShieldService.isRunning() || MyOpenVpnService.isConnected()) {
            return true;
        }
        try {
            if (sharedBackend != null && sharedBackend.getState(sharedTunnel) == Tunnel.State.UP) {
                return true;
            }
        } catch (Exception ignored) {}

        if (findActiveVpnNetwork(context) != null) {
            return true;
        }

        // Kernel network interface check: reliable even when app is backgrounded on Android 12-15
        try {
            Enumeration<NetworkInterface> nis = NetworkInterface.getNetworkInterfaces();
            while (nis != null && nis.hasMoreElements()) {
                NetworkInterface ni = nis.nextElement();
                if (ni != null && ni.isUp()) {
                    String name = ni.getName();
                    if (name != null && (name.startsWith("tun") || name.startsWith("wg") || name.startsWith("ppp"))) {
                        return true;
                    }
                }
            }
        } catch (Exception ignored) {}

        return false;
    }

    private static boolean isAdShieldConfigStatic(String cfg) {
        return cfg != null && cfg.trim().toUpperCase().contains(MovieBoxShieldService.CONFIG_MARKER);
    }

    private static boolean isOpenVpnConfigStatic(String cfg) {
        return !isAdShieldConfigStatic(cfg) && !cfg.contains("[Interface]") && (cfg.contains("remote ") || cfg.contains("<ca>"));
    }

    private static String buildFallbackWarpConfigStatic() {
        return "[Interface]\n"
            + "PrivateKey = UPHusURjUBKA4AMku+Fn37EjrBUucOr+d2WVokmdoHs=\n"
            + "Address = 172.16.0.2/32, 2606:4700:110:8a12:e616:b5e8:cf99:d1bf/128\n"
            + "DNS = 1.1.1.1, 1.0.0.1, 2606:4700:4700::1111, 2606:4700:4700::1001\n"
            + "MTU = 1280\n\n"
            + "[Peer]\n"
            + "PublicKey = bmXOC+F1FxEMF9dyiK2H5/1SUtzH0JuVo51h2wPfgyo=\n"
            + "AllowedIPs = 0.0.0.0/0, ::/0\n"
            + "Endpoint = 188.114.96.3:4500\n"
            + "PersistentKeepalive = 20";
    }

    private static WarpRegistration createFreshWarpConfigStatic() {
        try {
            KeyPair kp = new KeyPair();
            String pub = kp.getPublicKey().toBase64();
            String priv = kp.getPrivateKey().toBase64();

            URL url = new URL("https://api.cloudflareclient.com/v0a2158/reg");
            HttpURLConnection conn = (HttpURLConnection) url.openConnection();
            conn.setRequestMethod("POST");
            conn.setRequestProperty("Content-Type", "application/json");
            conn.setRequestProperty("User-Agent", "okhttp/3.12.1");
            conn.setConnectTimeout(6500);
            conn.setReadTimeout(6500);
            conn.setDoOutput(true);

            JSONObject body = new JSONObject();
            body.put("key", pub);
            body.put("install_id", "");
            body.put("fcm_token", "");
            body.put("tos", "2026-01-01T00:00:00.000Z");
            body.put("model", "Android");
            body.put("serial_number", "");
            body.put("locale", "en_US");

            try (OutputStream os = conn.getOutputStream()) {
                os.write(body.toString().getBytes(StandardCharsets.UTF_8));
            }

            int code = conn.getResponseCode();
            if (code < 200 || code >= 300) {
                throw new Exception("Cloudflare WARP registration HTTP " + code);
            }

            StringBuilder sb = new StringBuilder();
            try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = br.readLine()) != null) sb.append(line);
            }

            JSONObject json = new JSONObject(sb.toString());
            JSONObject cfgObj = json.getJSONObject("config");
            JSONObject addrObj = cfgObj.getJSONObject("interface").getJSONObject("addresses");
            String v4 = addrObj.optString("v4", "172.16.0.2").trim();
            String v6 = addrObj.optString("v6", "").trim();
            JSONObject peer = cfgObj.getJSONArray("peers").getJSONObject(0);
            String peerPub = peer.getString("public_key");

            String assignedIp = "188.114.96.3";
            JSONObject epObj = peer.optJSONObject("endpoint");
            if (epObj != null) {
                String rawV4Ep = epObj.optString("v4", "").trim();
                if (!rawV4Ep.isEmpty() && rawV4Ep.startsWith("188.114.")) {
                    int colon = rawV4Ep.indexOf(':');
                    assignedIp = colon > 0 ? rawV4Ep.substring(0, colon) : rawV4Ep;
                }
            }

            // RFC 9000 QUIC & RFC 8200 compliant MTU = 1280 + Full Dual-Stack IPv4/IPv6 capture on clean 188.114.96.x NAT-T 4500
            String addressField = v4 + "/32" + (!v6.isEmpty() ? (", " + v6 + "/128") : "");
            String dnsField = !v6.isEmpty()
                ? "1.1.1.1, 1.0.0.1, 2606:4700:4700::1111, 2606:4700:4700::1001"
                : "1.1.1.1, 1.0.0.1";
            String allowedField = !v6.isEmpty() ? "0.0.0.0/0, ::/0" : "0.0.0.0/0";

            WarpRegistration reg = new WarpRegistration();
            reg.assignedIp = assignedIp;
            reg.config = "[Interface]\n"
                + "PrivateKey = " + priv + "\n"
                + "Address = " + addressField + "\n"
                + "DNS = " + dnsField + "\n"
                + "MTU = 1280\n\n"
                + "[Peer]\n"
                + "PublicKey = " + peerPub + "\n"
                + "AllowedIPs = " + allowedField + "\n"
                + "Endpoint = " + assignedIp + ":4500\n"
                + "PersistentKeepalive = 20";
            return reg;
        } catch (Exception regBlockedOnSim) {
            // Pakistani 4G SIM carrier blocked api.cloudflareclient.com SNI/DNS — seamlessly use pre-registered clean Dual-Stack keypair!
            WarpRegistration fallback = new WarpRegistration();
            fallback.assignedIp = "188.114.96.3";
            fallback.config = buildFallbackWarpConfigStatic();
            return fallback;
        }
    }

    @ReactMethod
    public void registerWarp(Promise promise) {
        new Thread(() -> {
            try {
                WarpRegistration reg = createFreshWarpConfigStatic();
                WritableMap res = Arguments.createMap();
                res.putString("id", "warp-" + System.currentTimeMillis());
                res.putString("name", "Cloudflare WARP+ (Ultra Fast • YouTube & All Apps)");
                res.putString("region", "Dual-Stack • MTU 1280 • QUIC Ready");
                res.putString("countryCode", "CF");
                res.putString("config", reg.config);
                promise.resolve(res);
            } catch (Exception e) {
                promise.reject("WARP", e.getMessage() != null ? e.getMessage() : e.toString());
            }
        }).start();
    }

    @ReactMethod
    public void installUpdate(String apkUrl, Promise promise) {
        if (apkUrl == null || apkUrl.trim().isEmpty()) {
            promise.reject("ARG", "No APK URL provided");
            return;
        }
        ReactApplicationContext ctx = getReactApplicationContext();
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O && !ctx.getPackageManager().canRequestPackageInstalls()) {
            Intent permIntent = new Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + ctx.getPackageName())
            );
            permIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            ctx.startActivity(permIntent);
            promise.reject("PERM", "Allow 'Install unknown apps' for MyVPN, then tap Update Now again.");
            return;
        }

        new Thread(() -> {
            try {
                String currentUrl = apkUrl;
                HttpURLConnection conn = null;
                for (int i = 0; i < 6; i++) {
                    URL u = new URL(currentUrl);
                    conn = (HttpURLConnection) u.openConnection();
                    conn.setInstanceFollowRedirects(false);
                    conn.setConnectTimeout(15000);
                    conn.setReadTimeout(30000);
                    int st = conn.getResponseCode();
                    if (st == HttpURLConnection.HTTP_MOVED_TEMP || st == HttpURLConnection.HTTP_MOVED_PERM
                            || st == HttpURLConnection.HTTP_SEE_OTHER || st == 307 || st == 308) {
                        String next = conn.getHeaderField("Location");
                        conn.disconnect();
                        if (next == null) break;
                        currentUrl = next;
                        continue;
                    }
                    break;
                }

                if (conn == null || conn.getResponseCode() < 200 || conn.getResponseCode() >= 300) {
                    int code = conn != null ? conn.getResponseCode() : -1;
                    promise.reject("HTTP", "Download failed (HTTP " + code + ")");
                    return;
                }

                int total = conn.getContentLength();
                File apkFile = new File(ctx.getCacheDir(), "MyVPN-update.apk");
                try (InputStream in = conn.getInputStream(); FileOutputStream out = new FileOutputStream(apkFile)) {
                    byte[] buf = new byte[65536];
                    long downloaded = 0;
                    int lastPct = -1;
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        out.write(buf, 0, n);
                        downloaded += n;
                        if (total > 0) {
                            int pct = (int) ((downloaded * 100L) / total);
                            if (pct != lastPct) {
                                lastPct = pct;
                                WritableMap ev = Arguments.createMap();
                                ev.putInt("percent", pct);
                                ctx.getJSModule(DeviceEventManagerModule.RCTDeviceEventEmitter.class)
                                   .emit("updateProgress", ev);
                            }
                        }
                    }
                }

                Uri contentUri = FileProvider.getUriForFile(ctx, ctx.getPackageName() + ".fileprovider", apkFile);
                Intent installIntent = new Intent(Intent.ACTION_VIEW);
                installIntent.setDataAndType(contentUri, "application/vnd.android.package-archive");
                installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                ctx.startActivity(installIntent);
                promise.resolve(true);
            } catch (Exception e) {
                promise.reject("UPDATE", e.getMessage() != null ? e.getMessage() : e.toString());
            }
        }).start();
    }

    private static String ensureOvpnDnsStatic(String cfg) {
        StringBuilder sb = new StringBuilder();
        boolean useAdblock = cfg.contains("94.140.14.14") || cfg.contains("94.140.15.15");
        String legacyCipher = null;
        boolean isTcp = cfg.toLowerCase().contains("proto tcp");

        for (String line : cfg.split("\\r?\\n")) {
            String trimmed = line.trim();
            String lower = trimmed.toLowerCase();
            // Strip aggressive volunteer ping/keepalive/mtu/dns lines so MyVPN enforces clean tunnel DNS (AdBlock or 1.1.1.1)
            if (lower.equals("block-ipv6")
                    || lower.startsWith("inactive ")
                    || lower.startsWith("ping ")
                    || lower.startsWith("ping-exit ")
                    || lower.startsWith("ping-restart ")
                    || lower.startsWith("keepalive ")
                    || lower.startsWith("tun-mtu ")
                    || lower.startsWith("link-mtu ")
                    || lower.startsWith("mssfix")
                    || lower.startsWith("socket-flags ")
                    || lower.startsWith("data-ciphers ")
                    || lower.startsWith("data-ciphers-fallback ")
                    || lower.startsWith("dhcp-option dns")
                    || (isTcp && lower.startsWith("explicit-exit-notify"))) {
                continue;
            }
            if (lower.startsWith("cipher ") && trimmed.length() > 7) {
                legacyCipher = trimmed.substring(7).trim();
            }
            sb.append(line).append("\n");
        }

        // Broaden cipher negotiation (CHACHA20-POLY1305 & AES-GCM included for low-CPU fast mobile throughput)
        String ciph = (legacyCipher != null && !legacyCipher.isEmpty()) ? legacyCipher : "AES-128-CBC";
        String dc = "CHACHA20-POLY1305:AES-128-GCM:AES-256-GCM:AES-128-CBC:AES-256-CBC";
        if (!dc.toUpperCase().contains(ciph.toUpperCase())) {
            dc = dc + ":" + ciph;
        }
        sb.append("data-ciphers ").append(dc).append("\n");
        sb.append("data-ciphers-fallback ").append(ciph).append("\n");

        // Slow-Network & Weak-Signal Resilience (OpenVPN3 C++ already enables TCP_NODELAY on TCP transport sockets):
        // 1. tun-mtu 1360 avoids 2-segment TCP splitting on 3G/4G SIM (1420 MTU) and PTCL PPPoE (1480 MTU)
        // 2. keepalive 15 75 keeps mobile CGNAT alive while surviving up to 75s of slow-upload bufferbloat
        sb.append("tun-mtu 1360\n");
        sb.append("keepalive 15 75\n");

        if (useAdblock) {
            // Strict AdGuard AdBlock DNS only (no 1.1.1.1 fallback leak) — blocks MovieBox, AdMob, AppLovin, Unity & popup ads
            sb.append("dhcp-option DNS 94.140.14.14\ndhcp-option DNS 94.140.15.15\n");
        } else {
            sb.append("dhcp-option DNS 1.1.1.1\ndhcp-option DNS 8.8.8.8\n");
        }
        return sb.toString();
    }

    /**
     * Measures TCP RTT AND verifies that the mobile carrier / ISP firewall does NOT inject a TCP RST
     * (NETWORK_RECV_ERROR) on an actual OpenVPN P_CONTROL_HARD_RESET_CLIENT_V2 packet!
     */
    private int measureTcpReachableMs(Context appCtx, String cfg, int timeoutMs) {
        Socket s = null;
        try {
            java.util.regex.Matcher m = java.util.regex.Pattern
                .compile("(?im)^\\s*remote\\s+([^\\s]+)(?:\\s+(\\d+))?")
                .matcher(cfg);
            if (!m.find()) return 120;
            String host = m.group(1);
            int port = m.group(2) != null ? Integer.parseInt(m.group(2)) : 443;
            boolean isTcpOvpn = cfg.toLowerCase().contains("proto tcp");
            Network physNet = findPhysicalNetwork(appCtx);
            InetAddress addr = physNet != null ? physNet.getByName(host) : InetAddress.getByName(host);
            s = physNet != null ? physNet.getSocketFactory().createSocket() : new Socket();
            try { s.setTcpNoDelay(true); } catch (Exception ignored) {}
            long t0 = System.nanoTime();
            s.connect(new InetSocketAddress(addr, port), timeoutMs);
            int rttMs = Math.max(1, (int) ((System.nanoTime() - t0) / 1_000_000L));

            if (isTcpOvpn) {
                s.setSoTimeout(Math.min(2200, Math.max(1200, timeoutMs)));
                // 2-byte frame length (14) + 0x38 (P_CONTROL_HARD_RESET_CLIENT_V2) + 8-byte session_id + 5 zero bytes
                byte[] probe = new byte[16];
                probe[0] = 0x00;
                probe[1] = 0x0e;
                probe[2] = 0x38;
                long seed = System.nanoTime();
                for (int i = 0; i < 8; i++) {
                    probe[3 + i] = (byte) ((seed >>> (i * 8)) & 0xFF);
                }
                OutputStream os = s.getOutputStream();
                os.write(probe);
                os.flush();
                InputStream in = s.getInputStream();
                int b0 = in.read();
                int b1 = in.read();
                int b2 = in.read();
                if (b0 < 0 || b1 < 0 || b2 < 0) {
                    return -1;
                }
                int frameLen = ((b0 & 0xFF) << 8) | (b1 & 0xFF);
                int opcode = (b2 & 0xFF) >>> 3;
                // Valid OpenVPN server reply is P_CONTROL_HARD_RESET_SERVER_V2 (8), V1 (7), or P_CONTROL_V1 (4)
                if (frameLen < 12 || frameLen > 2048 || (opcode != 8 && opcode != 7 && opcode != 4)) {
                    return -1;
                }
            }
            return rttMs;
        } catch (Exception e) {
            return -1;
        } finally {
            if (s != null) {
                try { s.close(); } catch (Exception ignored) {}
            }
        }
    }

    private static void stopWgTcpBridge() {
        bridgeRunning = false;
        bridgeGen++;
        try { if (bridgeUdp != null) bridgeUdp.close(); } catch (Exception ignored) {}
        try { if (bridgeTcp != null) bridgeTcp.close(); } catch (Exception ignored) {}
        bridgeUdp = null;
        bridgeTcp = null;
        bridgeOut = null;
    }

    private static String excludeIpFromAllStatic(String ip) {
        String[] parts = ip.trim().split("\\.");
        if (parts.length != 4) return "0.0.0.0/0";
        try {
            long ipNum = 0;
            for (String p : parts) {
                int v = Integer.parseInt(p);
                if (v < 0 || v > 255) return "0.0.0.0/0";
                ipNum = (ipNum << 8) | v;
            }
            StringBuilder sb = new StringBuilder();
            for (int bit = 31; bit >= 0; bit--) {
                long flipped = ipNum ^ (1L << bit);
                int prefix = 32 - bit;
                long mask = (0xFFFFFFFFL << bit) & 0xFFFFFFFFL;
                long net = flipped & mask;
                if (sb.length() > 0) sb.append(", ");
                sb.append((net >> 24) & 255).append(".")
                  .append((net >> 16) & 255).append(".")
                  .append((net >> 8) & 255).append(".")
                  .append(net & 255).append("/").append(prefix);
            }
            return sb.toString();
        } catch (Exception e) {
            return "0.0.0.0/0";
        }
    }

    private static byte[] hexToBytes(String hex) {
        String h = hex.trim();
        byte[] out = new byte[h.length() / 2];
        for (int i = 0; i < out.length; i++) {
            out[i] = (byte) Integer.parseInt(h.substring(i * 2, i * 2 + 2), 16);
        }
        return out;
    }

    private static String sha256Hex(byte[] data) throws Exception {
        byte[] d = MessageDigest.getInstance("SHA-256").digest(data);
        StringBuilder sb = new StringBuilder();
        for (byte b : d) sb.append(String.format("%02x", b));
        return sb.toString();
    }

    private static Socket openBridgeSocket(BridgeTarget t) throws Exception {
        Socket raw = new Socket();
        raw.connect(new InetSocketAddress(t.host, t.port), 7000);
        raw.setTcpNoDelay(true);
        raw.setKeepAlive(true);
        if (!t.tls) return raw;

        final String pin = t.pin;
        TrustManager tm = new X509TrustManager() {
            @Override
            public void checkClientTrusted(X509Certificate[] chain, String authType) {}

            @Override
            public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                if (pin == null || pin.isEmpty()) return;
                try {
                    if (chain == null || chain.length == 0 || !pin.equalsIgnoreCase(sha256Hex(chain[0].getEncoded()))) {
                        throw new CertificateException("Stealth server certificate mismatch");
                    }
                } catch (CertificateException ce) {
                    throw ce;
                } catch (Exception e) {
                    throw new CertificateException(e);
                }
            }

            @Override
            public X509Certificate[] getAcceptedIssuers() {
                return new X509Certificate[0];
            }
        };
        SSLContext ctx = SSLContext.getInstance("TLS");
        ctx.init(null, new TrustManager[]{tm}, null);
        String sni = (t.sni != null && !t.sni.isEmpty()) ? t.sni : "www.bing.com";
        SSLSocket ssl = (SSLSocket) ctx.getSocketFactory().createSocket(raw, sni, t.port, true);
        try {
            SSLParameters params = ssl.getSSLParameters();
            params.setServerNames(Collections.singletonList(new SNIHostName(sni)));
            ssl.setSSLParameters(params);
        } catch (Exception ignored) {}
        ssl.setSoTimeout(10000);
        ssl.startHandshake();
        ssl.setSoTimeout(0);
        OutputStream os = ssl.getOutputStream();
        if (t.key != null) os.write(t.key);
        os.flush();
        return ssl;
    }

    private static int startWgTcpBridge(BridgeTarget t) throws Exception {
        stopWgTcpBridge();
        Socket first = openBridgeSocket(t);
        DatagramSocket udp = new DatagramSocket(0, InetAddress.getByName("127.0.0.1"));
        int localPort = udp.getLocalPort();

        final long gen = ++bridgeGen;
        bridgeUdp = udp;
        bridgeTcp = first;
        bridgeOut = new DataOutputStream(first.getOutputStream());
        bridgeRunning = true;

        final InetAddress[] clientAddr = new InetAddress[1];
        final int[] clientPort = new int[1];

        new Thread(() -> {
            byte[] buf = new byte[4096];
            while (bridgeRunning && gen == bridgeGen) {
                try {
                    DatagramPacket pkt = new DatagramPacket(buf, buf.length);
                    udp.receive(pkt);
                    clientAddr[0] = pkt.getAddress();
                    clientPort[0] = pkt.getPort();
                    DataOutputStream out = bridgeOut;
                    Socket sock = bridgeTcp;
                    if (out == null) continue;
                    try {
                        synchronized (out) {
                            out.writeShort(pkt.getLength());
                            out.write(pkt.getData(), pkt.getOffset(), pkt.getLength());
                            out.flush();
                        }
                    } catch (Exception writeErr) {
                        try { if (sock != null) sock.close(); } catch (Exception ignored) {}
                    }
                } catch (Exception e) {
                    break;
                }
            }
        }).start();

        new Thread(() -> {
            int backoff = 500;
            while (bridgeRunning && gen == bridgeGen) {
                Socket sock = bridgeTcp;
                if (sock == null) {
                    try {
                        Thread.sleep(backoff);
                        if (!bridgeRunning || gen != bridgeGen) break;
                        sock = openBridgeSocket(t);
                        if (!bridgeRunning || gen != bridgeGen) { sock.close(); break; }
                        bridgeOut = new DataOutputStream(sock.getOutputStream());
                        bridgeTcp = sock;
                        backoff = 500;
                    } catch (Exception e) {
                        backoff = Math.min(backoff * 2, 5000);
                        continue;
                    }
                }
                try {
                    DataInputStream dis = new DataInputStream(sock.getInputStream());
                    while (bridgeRunning && gen == bridgeGen) {
                        int len = dis.readUnsignedShort();
                        if (len <= 0 || len > 4096) throw new Exception("bad frame");
                        byte[] data = new byte[len];
                        dis.readFully(data);
                        if (clientAddr[0] != null && clientPort[0] > 0) {
                            udp.send(new DatagramPacket(data, len, clientAddr[0], clientPort[0]));
                        }
                    }
                } catch (Exception e) {
                    try { sock.close(); } catch (Exception ignored) {}
                    if (gen == bridgeGen) {
                        bridgeOut = null;
                        bridgeTcp = null;
                    }
                }
            }
        }).start();

        return localPort;
    }

    private static BridgeTarget parseBridgeTargetStatic(String cfg) throws Exception {
        java.util.regex.Matcher m = java.util.regex.Pattern
            .compile("(?im)^\\s*#\\s*wg-(tcp|tls):\\s*([^\\s:]+):(\\d+)([^\\n]*)$")
            .matcher(cfg);
        if (!m.find()) return null;
        BridgeTarget t = new BridgeTarget();
        t.tls = "tls".equalsIgnoreCase(m.group(1));
        t.host = InetAddress.getByName(m.group(2)).getHostAddress();
        t.port = Integer.parseInt(m.group(3));
        String opts = m.group(4) != null ? m.group(4) : "";
        java.util.regex.Matcher kv = java.util.regex.Pattern.compile("(\\w+)=([^\\s]+)").matcher(opts);
        while (kv.find()) {
            String k = kv.group(1).toLowerCase();
            String v = kv.group(2);
            if (k.equals("sni")) t.sni = v;
            else if (k.equals("key")) t.key = hexToBytes(v);
            else if (k.equals("pin")) t.pin = v.replace(":", "").toLowerCase();
        }
        return t;
    }

    private static List<String> filterInstalledPackagesStatic(Context ctx, List<String> pkgs) {
        List<String> valid = new ArrayList<>();
        if (pkgs == null || pkgs.isEmpty() || ctx == null) return valid;
        PackageManager pm = ctx.getPackageManager();
        String selfPkg = ctx.getPackageName();
        Set<String> seen = new HashSet<>();
        for (String raw : pkgs) {
            if (raw == null) continue;
            String pkg = raw.trim();
            if (pkg.isEmpty() || pkg.equals(selfPkg) || !seen.add(pkg)) continue;
            // CRITICAL: Never allow com.community.oneroom / MovieBox to remain in excludedApps!
            if (MovieBoxShieldService.isMovieBoxApp(ctx, pkg)) continue;
            try {
                pm.getApplicationInfo(pkg, 0);
                valid.add(pkg);
            } catch (Exception ignored) {
                // Skip uninstalled packages so WireGuard GoBackend never throws NameNotFoundException
            }
        }
        return valid;
    }

    private static String injectWgExcludedAppsStatic(String cfg, List<String> excluded) {
        if (excluded == null || excluded.isEmpty()) return cfg;
        String joined = String.join(", ", excluded);
        if (cfg.matches("(?is).*ExcludedApplications\\s*=.*")) {
            return cfg.replaceAll("(?im)^ExcludedApplications\\s*=.*$", "ExcludedApplications = " + joined);
        }
        return cfg.replaceFirst("(?i)\\[Interface\\]", "[Interface]\nExcludedApplications = " + joined);
    }

    private static boolean isWarpConfig(String cfg) {
        String lower = cfg.toLowerCase();
        return lower.contains("162.159.") || lower.contains("188.114.") || lower.contains("cloudflareclient.com");
    }

    private static boolean hasIpv6AddressStatic(String cfg) {
        java.util.regex.Matcher addrM = java.util.regex.Pattern
            .compile("(?im)^\\s*Address\\s*=\\s*([^\\n]+)$")
            .matcher(cfg);
        return addrM.find() && addrM.group(1).contains(":");
    }

    /**
     * Ensures commercial-grade WireGuard / WARP configuration parameters:
     * - Forces MTU = 1280 (RFC 9000 QUIC & RFC 8200 IPv6 minimum — upgrades broken legacy MTU < 1280!)
     * - Preserves Dual-Stack IPv4 + IPv6 on WARP & Stealth VPS so GoBackend never leaks IPv6 via allowFamily(AF_INET6).
     */
    private static String normalizeWgConfigStatic(String cfg, boolean isWarp) {
        String out = cfg;
        java.util.regex.Matcher mtuM = java.util.regex.Pattern
            .compile("(?im)^\\s*MTU\\s*=\\s*(\\d+)\\s*$")
            .matcher(out);
        if (mtuM.find()) {
            int parsedMtu = 1280;
            try { parsedMtu = Integer.parseInt(mtuM.group(1)); } catch (Exception ignored) {}
            if (isWarp || parsedMtu < 1280 || parsedMtu > 1420) {
                out = out.replaceAll("(?im)^\\s*MTU\\s*=.*$", "MTU = 1280");
            }
        } else {
            out = out.replaceFirst("(?i)\\[Interface\\]", "[Interface]\nMTU = 1280");
        }

        boolean hasV6 = hasIpv6AddressStatic(out);
        boolean useAdblock = out.contains("94.140.14.14") || out.contains("94.140.15.15");
        if (useAdblock) {
            // Strict Dual-Stack AdBlock DNS works on BOTH WARP+ Fast and custom WireGuard — blocks MovieBox & in-app ads!
            String adblockDns = hasV6
                ? "94.140.14.14, 94.140.15.15, 2a10:50c0::ad1:ff, 2a10:50c0::ad2:ff"
                : "94.140.14.14, 94.140.15.15";
            if (out.matches("(?ims).*^\\s*DNS\\s*=.*")) {
                out = out.replaceAll("(?im)^\\s*DNS\\s*=.*$", "DNS = " + adblockDns);
            } else {
                out = out.replaceFirst("(?i)\\[Interface\\]", "[Interface]\nDNS = " + adblockDns);
            }
            if (hasV6) {
                out = out.replaceAll("(?im)^\\s*AllowedIPs\\s*=.*$", "AllowedIPs = 0.0.0.0/0, ::/0");
            }
        } else if (isWarp) {
            String warpDns = hasV6
                ? "1.1.1.1, 1.0.0.1, 2606:4700:4700::1111, 2606:4700:4700::1001"
                : "1.1.1.1, 1.0.0.1";
            if (out.matches("(?ims).*^\\s*DNS\\s*=.*")) {
                out = out.replaceAll("(?im)^\\s*DNS\\s*=.*$", "DNS = " + warpDns);
            } else {
                out = out.replaceFirst("(?i)\\[Interface\\]", "[Interface]\nDNS = " + warpDns);
            }
            if (hasV6) {
                out = out.replaceAll("(?im)^\\s*AllowedIPs\\s*=.*$", "AllowedIPs = 0.0.0.0/0, ::/0");
            }
        } else {
            if (!out.matches("(?ims).*^\\s*DNS\\s*=.*")) {
                out = out.replaceFirst("(?i)\\[Interface\\]", "[Interface]\nDNS = 1.1.1.1, 8.8.8.8");
            }
            if (hasV6 && !out.matches("(?ims).*^\\s*AllowedIPs\\s*=.*::/0.*")) {
                out = out.replaceAll("(?im)^(\\s*AllowedIPs\\s*=\\s*0\\.0\\.0\\.0/0)\\s*$", "$1, ::/0");
            }
        }
        // Keep mobile SIM CGNAT UDP mappings alive across idle gaps on slow 3G/4G signals
        if (!out.matches("(?ims).*^\\s*PersistentKeepalive\\s*=.*") && out.matches("(?ims).*\\[Peer\\].*")) {
            out = out.trim() + "\nPersistentKeepalive = 20\n";
        }
        return out;
    }

    private boolean waitWgHandshake(Context appCtx, long timeoutMs) throws InterruptedException {
        long deadline = System.currentTimeMillis() + timeoutMs;
        while (System.currentTimeMillis() < deadline) {
            try {
                if (getBackend(appCtx).getStatistics(sharedTunnel).totalRx() >= 92) {
                    return true;
                }
            } catch (Exception ignored) {}
            Thread.sleep(160);
        }
        return false;
    }

    /**
     * Low-bandwidth & fast WireGuard transport verifier that catches PTCL's 92-byte DPI blackhole
     * while working cleanly even on slow 64-200 Kbps cellular connections (no heavy 10KB image required).
     */
    private boolean verifyWgTransportFast(Context appCtx, long maxWaitMs) throws InterruptedException {
        long start = System.currentTimeMillis();
        long deadline = start + maxWaitMs;
        Thread.sleep(180);
        while (System.currentTimeMillis() < deadline) {
            Network vpnNet = findActiveVpnNetwork(appCtx);
            if (vpnNet != null) {
                int genMs = probeLatencyOverNetwork(vpnNet, "https://www.youtube.com/generate_204", 2600);
                if (genMs > 0) {
                    try {
                        if (getBackend(appCtx).getStatistics(sharedTunnel).totalRx() > 320L) {
                            return true;
                        }
                    } catch (Exception ignored) {
                        return true;
                    }
                }
                int ytMs = downloadPayloadOverNetwork(
                    vpnNet,
                    "https://i.ytimg.com/vi/jNQXAC9IVRw/default.jpg",
                    1536,
                    2600
                );
                if (ytMs > 0) {
                    return true;
                }
                try {
                    long rxNow = getBackend(appCtx).getStatistics(sharedTunnel).totalRx();
                    // Allow up to 2.85s for slow 4G SIM DNS + TLS before declaring 92-byte UDP DPI blackhole
                    if (System.currentTimeMillis() - start >= 2850L && rxNow <= 300L) {
                        return false;
                    }
                } catch (Exception ignored) {}
            }
            Thread.sleep(180);
        }
        return false;
    }

    private static String extractWgEndpointIp(String cfg) {
        java.util.regex.Matcher m = java.util.regex.Pattern
            .compile("(?im)^\\s*Endpoint\\s*=\\s*([0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]+):\\d+")
            .matcher(cfg);
        return m.find() ? m.group(1) : "162.159.192.1";
    }

    private void startTunnel(String cfg, List<String> excluded, Promise promise) {
        new Thread(() -> {
            Context appCtx = getReactApplicationContext().getApplicationContext();
            List<String> validExcluded = filterInstalledPackagesStatic(appCtx, excluded);
            connectingNow = true;
            try {
                if (isAdShieldConfigStatic(cfg)) {
                    try { getBackend(appCtx).setState(sharedTunnel, Tunnel.State.DOWN, null); } catch (Exception ignored) {}
                    stopWgTcpBridge();
                    if (ovpnMode || MyOpenVpnService.isConnected()) {
                        MyOpenVpnService.stopTunnel(appCtx);
                        try { OpenVPNService.Companion.stopService(appCtx); } catch (Exception ignored) {}
                        ovpnMode = false;
                        waitForVpnDown(appCtx, 1200L);
                    }
                    VpnKeepAliveService.start(appCtx, "MovieBox Zero-Ad Shield");
                    adShieldMode = true;
                    ovpnBaseRx = Math.max(0L, TrafficStats.getTotalRxBytes());
                    ovpnBaseTx = Math.max(0L, TrafficStats.getTotalTxBytes());
                    MovieBoxShieldService.startShield(appCtx, validExcluded);

                    long shieldDeadline = System.currentTimeMillis() + 3000L;
                    boolean shieldUp = false;
                    while (System.currentTimeMillis() < shieldDeadline) {
                        if (MovieBoxShieldService.isRunning()) {
                            shieldUp = true;
                            break;
                        }
                        Thread.sleep(60);
                    }
                    if (!shieldUp) {
                        MovieBoxShieldService.stopShield(appCtx);
                        VpnKeepAliveService.stop(appCtx);
                        adShieldMode = false;
                        promise.reject("ADSHIELD", "Could not start MovieBox Zero-Ad Shield.");
                        return;
                    }
                    VpnKeepAliveService.saveTunnelState(appCtx, MovieBoxShieldService.CONFIG_MARKER, "MovieBox Zero-Ad Shield", validExcluded);
                    WritableMap res = Arguments.createMap();
                    res.putBoolean("connected", true);
                    res.putBoolean("adShield", true);
                    res.putString("protocol", "MovieBox Zero-Ad Shield");
                    promise.resolve(res);
                    return;
                }

                if (adShieldMode || MovieBoxShieldService.isRunning()) {
                    MovieBoxShieldService.stopShield(appCtx);
                    adShieldMode = false;
                    waitForVpnDown(appCtx, 1100L);
                }

                if (isOpenVpnConfigStatic(cfg)) {
                    try { getBackend(appCtx).setState(sharedTunnel, Tunnel.State.DOWN, null); } catch (Exception ignored) {}
                    stopWgTcpBridge();
                    try { OpenVPNService.Companion.stopService(appCtx); } catch (Exception ignored) {}

                    int preTcpRtt = measureTcpReachableMs(appCtx, cfg, 2200);
                    if (preTcpRtt < 0) {
                        promise.reject("UNREACHABLE", "Server TCP port unreachable — trying next server.");
                        return;
                    }
                    boolean slowLink = isSlowPhysicalNetwork(appCtx, preTcpRtt);
                    boolean useAdblockDns = cfg.contains("94.140.14.14");
                    String preparedOvpn = ensureOvpnDnsStatic(cfg);
                    VpnKeepAliveService.start(appCtx, "Stealth OpenVPN TCP");
                    ovpnMode = true;
                    ovpnBaseRx = Math.max(0L, TrafficStats.getTotalRxBytes());
                    ovpnBaseTx = Math.max(0L, TrafficStats.getTotalTxBytes());
                    MyOpenVpnService.startTunnel(appCtx, preparedOvpn, validExcluded, useAdblockDns);

                    boolean tunUp = false;
                    long ovpnWaitMs = slowLink ? 10800L : 6800L;
                    long deadline = System.currentTimeMillis() + ovpnWaitMs;
                    while (System.currentTimeMillis() < deadline) {
                        if (MyOpenVpnService.isConnected()) {
                            tunUp = true;
                            break;
                        }
                        String errNow = MyOpenVpnService.getLastError();
                        if (!errNow.isEmpty() && (errNow.contains("Config parse error")
                                || errNow.contains("AUTH_FAILED")
                                || errNow.contains("TUN error")
                                || errNow.contains("CONNECTION_TIMEOUT")
                                || errNow.contains("TRANSPORT_ERROR"))) {
                            break;
                        }
                        Thread.sleep(100);
                    }

                    long verifyWaitMs = slowLink ? 6200L : 3800L;
                    if (tunUp && verifyTunnelInternet(appCtx, verifyWaitMs, slowLink)) {
                        VpnKeepAliveService.saveTunnelState(appCtx, cfg, "Stealth OpenVPN TCP", validExcluded);
                        WritableMap res = Arguments.createMap();
                        res.putBoolean("connected", true);
                        res.putString("protocol", "Stealth TCP");
                        promise.resolve(res);
                        return;
                    }

                    String diag = MyOpenVpnService.getLastError();
                    MyOpenVpnService.stopTunnel(appCtx);
                    VpnKeepAliveService.stop(appCtx);
                    ovpnMode = false;
                    waitForVpnDown(appCtx, 900L);
                    promise.reject("OVPN_NO_YOUTUBE", !tunUp
                        ? (diag.isEmpty() ? "OpenVPN TCP handshake timed out." : "OpenVPN failed: " + diag)
                        : "Server failed YouTube throughput check — switching to faster server.");
                    return;
                }

                if (ovpnMode || MyOpenVpnService.isConnected()) {
                    MyOpenVpnService.stopTunnel(appCtx);
                    try { OpenVPNService.Companion.stopService(appCtx); } catch (Exception ignored) {}
                    ovpnMode = false;
                    waitForVpnDown(appCtx, 1800L);
                }
                stopWgTcpBridge();
                BridgeTarget bt = parseBridgeTargetStatic(cfg);
                boolean isWarp = bt == null && isWarpConfig(cfg);

                // Auto-upgrade legacy IPv4-only / MTU-1220 WARP profiles to fresh Dual-Stack MTU-1280 WARP (preserving AdBlock DNS if enabled)
                boolean wantAdblock = cfg.contains("94.140.14.14") || cfg.contains("94.140.15.15");
                String workingInputCfg = cfg;
                String upgradedRawCfg = null;
                if (isWarp && !hasIpv6AddressStatic(cfg)) {
                    try {
                        WarpRegistration fresh = createFreshWarpConfigStatic();
                        workingInputCfg = fresh.config;
                        if (wantAdblock) {
                            workingInputCfg = workingInputCfg.replaceAll(
                                "(?im)^\\s*DNS\\s*=.*$",
                                "DNS = 94.140.14.14, 94.140.15.15, 2a10:50c0::ad1:ff, 2a10:50c0::ad2:ff"
                            );
                        }
                        upgradedRawCfg = workingInputCfg;
                    } catch (Exception ignored) {
                        // proceed with normalized existing config if registration endpoint is blocked
                    }
                }

                String baseWgCfg = normalizeWgConfigStatic(injectWgExcludedAppsStatic(workingInputCfg, validExcluded), isWarp);
                String activeWgCfg = baseWgCfg;
                if (bt != null) {
                    int lPort = startWgTcpBridge(bt);
                    String allowed = excludeIpFromAllStatic(bt.host);
                    if (hasIpv6AddressStatic(baseWgCfg)) {
                        allowed = allowed + ", ::/0";
                    }
                    activeWgCfg = baseWgCfg
                        .replaceAll("(?im)^(Endpoint\\s*=\\s*).*$", "$1127.0.0.1:" + lPort)
                        .replaceAll("(?im)^(AllowedIPs\\s*=\\s*).*$", "$1" + allowed);
                }

                String protoLabel = bt != null && bt.tls ? "Stealth TLS 443" : (isWarp ? "WARP+ Dual-Stack" : "WireGuard");
                VpnKeepAliveService.start(appCtx, protoLabel);

                Config config = Config.parse(new ByteArrayInputStream(activeWgCfg.getBytes(StandardCharsets.UTF_8)));
                try { getBackend(appCtx).setState(sharedTunnel, Tunnel.State.DOWN, null); } catch (Exception ignored) {}
                getBackend(appCtx).setState(sharedTunnel, Tunnel.State.UP, config);

                boolean internetOk = waitWgHandshake(appCtx, 2800L) && verifyWgTransportFast(appCtx, 4100L);
                String verifiedCfg = baseWgCfg;

                // Multi-endpoint clean Anycast failover on Pakistani 4G SIMs & Wi-Fi before falling back to TCP-443
                if (!internetOk && isWarp) {
                    String assignedIp = extractWgEndpointIp(baseWgCfg);
                    Set<String> epSet = new LinkedHashSet<>();
                    epSet.add("188.114.96.3:4500");
                    epSet.add("188.114.97.3:500");
                    epSet.add("162.159.195.1:1701");
                    epSet.add(assignedIp + ":4500");

                    int triedAlt = 0;
                    for (String ep : epSet) {
                        if (activeWgCfg.contains("Endpoint = " + ep)) continue;
                        try { getBackend(appCtx).setState(sharedTunnel, Tunnel.State.DOWN, null); } catch (Exception ignored) {}
                        String altCfg = baseWgCfg.replaceAll("(?im)^(Endpoint\\s*=\\s*).*$", "$1" + ep);
                        Config altParsed = Config.parse(new ByteArrayInputStream(altCfg.getBytes(StandardCharsets.UTF_8)));
                        getBackend(appCtx).setState(sharedTunnel, Tunnel.State.UP, altParsed);
                        if (waitWgHandshake(appCtx, 2300L) && verifyWgTransportFast(appCtx, 3400L)) {
                            internetOk = true;
                            verifiedCfg = altCfg;
                            upgradedRawCfg = altCfg;
                            break;
                        }
                        if (++triedAlt >= 2) {
                            break;
                        }
                    }
                }

                if (!internetOk) {
                    try { getBackend(appCtx).setState(sharedTunnel, Tunnel.State.DOWN, null); } catch (Exception ignored) {}
                    stopWgTcpBridge();
                    VpnKeepAliveService.stop(appCtx);
                    waitForVpnDown(appCtx, 1400L);
                    promise.reject("WG_BLOCKED", bt != null && bt.tls
                        ? "Stealth server pe internet verify nahi hua. VPS pe wg-tls-bridge check karein."
                        : "ISP blocked WireGuard UDP — auto-switching to Stealth TCP-443 server.");
                    return;
                }

                VpnKeepAliveService.saveTunnelState(appCtx, verifiedCfg, protoLabel, validExcluded);
                WritableMap res = Arguments.createMap();
                res.putBoolean("connected", true);
                res.putString("protocol", protoLabel);
                if (upgradedRawCfg != null) {
                    res.putString("upgradedConfig", upgradedRawCfg);
                }
                promise.resolve(res);
            } catch (Exception e) {
                try { getBackend(appCtx).setState(sharedTunnel, Tunnel.State.DOWN, null); } catch (Exception ignored) {}
                MovieBoxShieldService.stopShield(appCtx);
                MyOpenVpnService.stopTunnel(appCtx);
                VpnKeepAliveService.stop(appCtx);
                adShieldMode = false;
                promise.reject("VPN", e.getMessage() != null ? e.getMessage() : e.toString());
            } finally {
                connectingNow = false;
            }
        }).start();
    }
}
