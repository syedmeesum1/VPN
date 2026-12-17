package com.example.myvpn;

import android.app.Activity;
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
import com.facebook.react.bridge.WritableArray;
import com.facebook.react.bridge.WritableMap;
import com.facebook.react.modules.core.DeviceEventManagerModule;
import com.tim.openvpn.configuration.OpenVPNConfig;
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
import java.util.List;
import java.util.Set;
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
            if (isOpenVpnConfigStatic(savedCfg)) {
                try { getBackend(appCtx).setState(sharedTunnel, Tunnel.State.DOWN, null); } catch (Exception ignored) {}
                stopWgTcpBridge();
                ovpnMode = true;
                OpenVPNConfig ovpnCfg = new OpenVPNConfig("MyVPN", null, null, null, null, null, null, null, null, null, ensureOvpnDnsStatic(savedCfg));
                OpenVPNService.Companion.startService(appCtx, ovpnCfg, null, new String[0]);
                return;
            }

            if (ovpnMode) {
                try { OpenVPNService.Companion.stopService(appCtx); } catch (Exception ignored) {}
                ovpnMode = false;
            }
            stopWgTcpBridge();
            String finalCfg = savedCfg;
            BridgeTarget bt = parseBridgeTargetStatic(finalCfg);
            if (bt != null) {
                int lPort = startWgTcpBridge(bt);
                String allowed = excludeIpFromAllStatic(bt.host);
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
                    WritableMap m = Arguments.createMap();
                    m.putString("packageName", pkg);
                    m.putString("label", label);
                    items.add(m);
                }
                Collections.sort(items, (a, b) -> a.getString("label").compareToIgnoreCase(b.getString("label")));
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
                try {
                    OpenVPNService.Companion.stopService(appCtx);
                } catch (Exception ignored) {}
                ovpnMode = false;
                promise.resolve(true);
            } catch (Exception e) {
                promise.reject("VPN", e.getMessage() != null ? e.getMessage() : e.toString());
            }
        }).start();
    }

    @ReactMethod
    public void status(Promise promise) {
        Context appCtx = getReactApplicationContext().getApplicationContext();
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
            if (ovpnMode) {
                long rx = Math.max(0L, TrafficStats.getTotalRxBytes() - ovpnBaseRx);
                long tx = Math.max(0L, TrafficStats.getTotalTxBytes() - ovpnBaseTx);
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
        }
        promise.resolve(map);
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

    private static boolean probeUrlOverVpn(Network vpnNet, String urlStr, int timeoutMs) {
        HttpURLConnection conn = null;
        try {
            URL url = new URL(urlStr);
            conn = (HttpURLConnection) (vpnNet != null ? vpnNet.openConnection(url) : url.openConnection());
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(timeoutMs);
            conn.setReadTimeout(timeoutMs);
            conn.setUseCaches(false);
            conn.setRequestProperty("Connection", "close");
            conn.setRequestProperty("User-Agent", "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36");
            int code = conn.getResponseCode();
            return code >= 200 && code < 400;
        } catch (Exception e) {
            return false;
        } finally {
            if (conn != null) {
                try { conn.disconnect(); } catch (Exception ignored) {}
            }
        }
    }

    /**
     * Verifies REAL end-to-end internet + DNS + TLS MTU over the active VPN Network
     * using Google/YouTube's generate_204 endpoint so dead or DPI-blackholed tunnels
     * never leave the phone without internet.
     */
    private static boolean verifyTunnelInternet(Context appCtx, long maxWaitMs) throws InterruptedException {
        long deadline = System.currentTimeMillis() + maxWaitMs;
        Thread.sleep(500);
        while (System.currentTimeMillis() < deadline) {
            Network vpnNet = findActiveVpnNetwork(appCtx);
            if (vpnNet != null) {
                if (probeUrlOverVpn(vpnNet, "https://connectivitycheck.gstatic.com/generate_204", 2600)) {
                    return true;
                }
                if (probeUrlOverVpn(vpnNet, "https://www.google.com/generate_204", 2600)) {
                    return true;
                }
            }
            Thread.sleep(400);
        }
        return false;
    }

    private static void waitForVpnDown(Context appCtx, long maxWaitMs) throws InterruptedException {
        long deadline = System.currentTimeMillis() + maxWaitMs;
        while (System.currentTimeMillis() < deadline) {
            if (!isSystemVpnActiveStatic(appCtx)) return;
            Thread.sleep(250);
        }
    }

    public static boolean isSystemVpnActiveStatic(Context context) {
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

    private static boolean isOpenVpnConfigStatic(String cfg) {
        return !cfg.contains("[Interface]") && (cfg.contains("remote ") || cfg.contains("<ca>"));
    }

    @ReactMethod
    public void registerWarp(Promise promise) {
        new Thread(() -> {
            try {
                KeyPair kp = new KeyPair();
                String pub = kp.getPublicKey().toBase64();
                String priv = kp.getPrivateKey().toBase64();

                URL url = new URL("https://api.cloudflareclient.com/v0a2158/reg");
                HttpURLConnection conn = (HttpURLConnection) url.openConnection();
                conn.setRequestMethod("POST");
                conn.setRequestProperty("Content-Type", "application/json");
                conn.setRequestProperty("User-Agent", "okhttp/3.12.1");
                conn.setConnectTimeout(10000);
                conn.setReadTimeout(10000);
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
                    promise.reject("WARP", "Cloudflare WARP registration failed (HTTP " + code + ")");
                    return;
                }

                StringBuilder sb = new StringBuilder();
                try (BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = br.readLine()) != null) sb.append(line);
                }

                JSONObject json = new JSONObject(sb.toString());
                JSONObject cfgObj = json.getJSONObject("config");
                JSONObject addrObj = cfgObj.getJSONObject("interface").getJSONObject("addresses");
                String v4 = addrObj.optString("v4", "172.16.0.2");
                JSONObject peer = cfgObj.getJSONArray("peers").getJSONObject(0);
                String peerPub = peer.getString("public_key");

                // Strict IPv4-only + 1.1.1.1 native WARP DNS + MTU 1220:
                // Android blocks IPv6 cleanly on IPv4-only VpnService (instant 0ms IPv4 fallback for YouTube, zero grey-screen hang!)
                String wgConf = "[Interface]\n"
                    + "PrivateKey = " + priv + "\n"
                    + "Address = " + v4 + "/32\n"
                    + "DNS = 1.1.1.1, 1.0.0.1\n"
                    + "MTU = 1220\n\n"
                    + "[Peer]\n"
                    + "PublicKey = " + peerPub + "\n"
                    + "AllowedIPs = 0.0.0.0/0\n"
                    + "Endpoint = 188.114.96.3:4500\n"
                    + "PersistentKeepalive = 25";

                WritableMap res = Arguments.createMap();
                res.putString("id", "warp-" + System.currentTimeMillis());
                res.putString("name", "Cloudflare WARP+ (Fastest • YouTube & All Apps)");
                res.putString("region", "Free • Verified Internet • Anti-Block");
                res.putString("countryCode", "CF");
                res.putString("config", wgConf);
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

    private String readOvpnDiagLog() {
        try {
            Process p = Runtime.getRuntime().exec(new String[]{
                "logcat", "-d", "-t", "30", "-s", "OpenVPNThreadv3:*", "VpnStatusLog:*", "OpenVPNService:*"
            });
            try (BufferedReader br = new BufferedReader(new InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8))) {
                String last = "";
                String line;
                while ((line = br.readLine()) != null) {
                    if (line.contains("error") || line.contains("Error") || line.contains("WARN") || line.contains("NOPROCESS") || line.contains("parse")) {
                        last = line.trim();
                    }
                }
                return last.length() > 160 ? last.substring(last.length() - 160) : last;
            }
        } catch (Exception e) {
            return "";
        }
    }

    private static String ensureOvpnDnsStatic(String cfg) {
        StringBuilder sb = new StringBuilder();
        boolean hasDns = false;
        boolean hasKeepalive = false;
        for (String line : cfg.split("\\r?\\n")) {
            String trimmed = line.trim().toLowerCase();
            if (trimmed.equals("block-ipv6") || trimmed.startsWith("inactive ") || trimmed.startsWith("ping-exit ")) {
                continue;
            }
            // Replace slow/filtered 94.140.x.x DNS on volunteer OpenVPN servers with fast universal 1.1.1.1 & 8.8.8.8
            if (trimmed.startsWith("dhcp-option dns") && trimmed.contains("94.140.")) {
                continue;
            }
            if (trimmed.startsWith("dhcp-option dns")) hasDns = true;
            if (trimmed.startsWith("keepalive ") || trimmed.startsWith("ping ")) hasKeepalive = true;
            sb.append(line).append("\n");
        }
        if (!hasDns) {
            sb.append("dhcp-option DNS 1.1.1.1\ndhcp-option DNS 8.8.8.8\n");
        }
        if (!hasKeepalive) {
            sb.append("keepalive 10 60\n");
        }
        return sb.toString();
    }

    private boolean isTcpReachable(String cfg) {
        try {
            java.util.regex.Matcher m = java.util.regex.Pattern
                .compile("(?im)^\\s*remote\\s+([^\\s]+)(?:\\s+(\\d+))?")
                .matcher(cfg);
            if (!m.find()) return true;
            String host = m.group(1);
            int port = m.group(2) != null ? Integer.parseInt(m.group(2)) : 443;
            try (Socket s = new Socket()) {
                s.connect(new InetSocketAddress(host, port), 2200);
                return true;
            }
        } catch (Exception e) {
            return false;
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

    private String injectWgExcludedApps(String cfg, List<String> excluded) {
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

    /**
     * Repairs saved or newly generated WireGuard/WARP configs:
     * - For WARP: forces native 1.1.1.1, 1.0.0.1 DNS, IPv4-only Address & AllowedIPs (so YouTube never hangs 30s on dead WARP IPv6), and MTU = 1220.
     * - For custom VPS WireGuard: ensures MTU = 1220 and clean DNS.
     */
    private String normalizeWgConfig(String cfg, boolean isWarp) {
        String out = cfg;
        if (out.matches("(?ims).*^\\s*MTU\\s*=.*")) {
            if (isWarp) {
                out = out.replaceAll("(?im)^\\s*MTU\\s*=.*$", "MTU = 1220");
            }
        } else {
            out = out.replaceFirst("(?i)\\[Interface\\]", "[Interface]\nMTU = 1220");
        }

        if (isWarp) {
            // Force Cloudflare's native internal WARP DNS (external 94.140.x.x DNS fails inside free WARP PoPs)
            if (out.matches("(?ims).*^\\s*DNS\\s*=.*")) {
                out = out.replaceAll("(?im)^\\s*DNS\\s*=.*$", "DNS = 1.1.1.1, 1.0.0.1");
            } else {
                out = out.replaceFirst("(?i)\\[Interface\\]", "[Interface]\nDNS = 1.1.1.1, 1.0.0.1");
            }
            // Strip IPv6 address & ::/0 route on WARP so Android disables IPv6 cleanly on tun0 (0ms IPv4 fallback for YouTube!)
            java.util.regex.Matcher addrM = java.util.regex.Pattern
                .compile("(?im)^\\s*Address\\s*=\\s*([^\\n]+)$")
                .matcher(out);
            if (addrM.find()) {
                String[] tokens = addrM.group(1).split(",");
                StringBuilder v4Only = new StringBuilder();
                for (String tok : tokens) {
                    String t = tok.trim();
                    if (!t.isEmpty() && !t.contains(":")) {
                        if (v4Only.length() > 0) v4Only.append(", ");
                        v4Only.append(t);
                    }
                }
                if (v4Only.length() > 0) {
                    out = out.replaceAll("(?im)^\\s*Address\\s*=.*$", "Address = " + v4Only.toString());
                }
            }
            out = out.replaceAll("(?im)^\\s*AllowedIPs\\s*=.*$", "AllowedIPs = 0.0.0.0/0");
        } else {
            if (!out.matches("(?ims).*^\\s*DNS\\s*=.*")) {
                out = out.replaceFirst("(?i)\\[Interface\\]", "[Interface]\nDNS = 1.1.1.1, 8.8.8.8");
            }
        }
        return out;
    }

    private boolean waitWgTraffic(Context appCtx, long timeoutMs) throws InterruptedException {
        long deadline = System.currentTimeMillis() + timeoutMs;
        while (System.currentTimeMillis() < deadline) {
            try {
                if (getBackend(appCtx).getStatistics(sharedTunnel).totalRx() > 0) {
                    return true;
                }
            } catch (Exception ignored) {}
            Thread.sleep(300);
        }
        return false;
    }

    private String[] computeOvpnAllowedApps(List<String> excluded) {
        if (excluded == null || excluded.isEmpty()) return new String[0];
        ReactApplicationContext ctx = getReactApplicationContext();
        PackageManager pm = ctx.getPackageManager();
        List<ApplicationInfo> apps = pm.getInstalledApplications(0);
        Set<String> exSet = new HashSet<>(excluded);
        List<String> allowed = new ArrayList<>();
        String selfPkg = ctx.getPackageName();
        for (ApplicationInfo ai : apps) {
            String pkg = ai.packageName;
            if (pkg != null && !pkg.equals(selfPkg) && !exSet.contains(pkg)) {
                allowed.add(pkg);
            }
        }
        return allowed.toArray(new String[0]);
    }

    private void startTunnel(String cfg, List<String> excluded, Promise promise) {
        new Thread(() -> {
            Context appCtx = getReactApplicationContext().getApplicationContext();
            connectingNow = true;
            try {
                if (isOpenVpnConfigStatic(cfg)) {
                    try { getBackend(appCtx).setState(sharedTunnel, Tunnel.State.DOWN, null); } catch (Exception ignored) {}
                    stopWgTcpBridge();
                    if (!isTcpReachable(cfg)) {
                        promise.reject("UNREACHABLE", "Server unreachable — trying next server.");
                        return;
                    }
                    String preparedOvpn = ensureOvpnDnsStatic(cfg);
                    VpnKeepAliveService.start(appCtx, "OpenVPN TCP");
                    ovpnMode = true;
                    ovpnBaseRx = Math.max(0L, TrafficStats.getTotalRxBytes());
                    ovpnBaseTx = Math.max(0L, TrafficStats.getTotalTxBytes());
                    OpenVPNConfig ovpnCfg = new OpenVPNConfig("MyVPN", null, null, null, null, null, null, null, null, null, preparedOvpn);
                    String[] allowedApps = computeOvpnAllowedApps(excluded);
                    OpenVPNService.Companion.startService(appCtx, ovpnCfg, null, allowedApps);

                    boolean tunUp = false;
                    long deadline = System.currentTimeMillis() + 10000L;
                    while (System.currentTimeMillis() < deadline) {
                        if (isSystemVpnActiveStatic(appCtx)) {
                            tunUp = true;
                            break;
                        }
                        Thread.sleep(350);
                    }

                    if (tunUp && verifyTunnelInternet(appCtx, 6500L)) {
                        VpnKeepAliveService.saveTunnelState(appCtx, preparedOvpn, "OpenVPN TCP");
                        promise.resolve(true);
                        return;
                    }

                    try { OpenVPNService.Companion.stopService(appCtx); } catch (Exception ignored) {}
                    VpnKeepAliveService.stop(appCtx);
                    ovpnMode = false;
                    waitForVpnDown(appCtx, 2500L);
                    String diag = readOvpnDiagLog();
                    promise.reject("OVPN_NO_INTERNET", !tunUp
                        ? (diag.isEmpty() ? "OpenVPN handshake timed out." : "OpenVPN failed: " + diag)
                        : "Server connected but had no internet — switching to next working server.");
                    return;
                }

                if (ovpnMode) {
                    try { OpenVPNService.Companion.stopService(appCtx); } catch (Exception ignored) {}
                    ovpnMode = false;
                    waitForVpnDown(appCtx, 2000L);
                }
                stopWgTcpBridge();
                BridgeTarget bt = parseBridgeTargetStatic(cfg);
                boolean isWarp = bt == null && isWarpConfig(cfg);
                String baseWgCfg = normalizeWgConfig(injectWgExcludedApps(cfg, excluded), isWarp);
                String activeWgCfg = baseWgCfg;
                if (bt != null) {
                    int lPort = startWgTcpBridge(bt);
                    String allowed = excludeIpFromAllStatic(bt.host);
                    activeWgCfg = baseWgCfg
                        .replaceAll("(?im)^(Endpoint\\s*=\\s*).*$", "$1127.0.0.1:" + lPort)
                        .replaceAll("(?im)^(AllowedIPs\\s*=\\s*).*$", "$1" + allowed);
                }

                String protoLabel = bt != null && bt.tls ? "Stealth TLS 443" : (isWarp ? "WARP+ Clean IP" : "WireGuard");
                VpnKeepAliveService.start(appCtx, protoLabel);

                Config config = Config.parse(new ByteArrayInputStream(activeWgCfg.getBytes(StandardCharsets.UTF_8)));
                try { getBackend(appCtx).setState(sharedTunnel, Tunnel.State.DOWN, null); } catch (Exception ignored) {}
                getBackend(appCtx).setState(sharedTunnel, Tunnel.State.UP, config);

                boolean internetOk = waitWgTraffic(appCtx, 4500L) && verifyTunnelInternet(appCtx, 4500L);
                String verifiedCfg = baseWgCfg;

                // Rotate Cloudflare WARP clean IPs & ports if first endpoint fails handshake OR DPI blocks internet data
                if (!internetOk && isWarp) {
                    String[] warpFallbacks = new String[]{
                        "162.159.192.1:854",
                        "188.114.97.3:500",
                        "188.114.96.3:4500",
                        "162.159.193.10:2408",
                        "162.159.195.1:1701"
                    };
                    for (String ep : warpFallbacks) {
                        if (activeWgCfg.contains("Endpoint = " + ep)) continue;
                        try { getBackend(appCtx).setState(sharedTunnel, Tunnel.State.DOWN, null); } catch (Exception ignored) {}
                        String altCfg = baseWgCfg.replaceAll("(?im)^(Endpoint\\s*=\\s*).*$", "$1" + ep);
                        Config altParsed = Config.parse(new ByteArrayInputStream(altCfg.getBytes(StandardCharsets.UTF_8)));
                        getBackend(appCtx).setState(sharedTunnel, Tunnel.State.UP, altParsed);
                        if (waitWgTraffic(appCtx, 3800L) && verifyTunnelInternet(appCtx, 4200L)) {
                            internetOk = true;
                            verifiedCfg = altCfg;
                            break;
                        }
                    }
                }

                if (!internetOk) {
                    try { getBackend(appCtx).setState(sharedTunnel, Tunnel.State.DOWN, null); } catch (Exception ignored) {}
                    stopWgTcpBridge();
                    VpnKeepAliveService.stop(appCtx);
                    waitForVpnDown(appCtx, 1500L);
                    promise.reject("WG_BLOCKED", bt != null && bt.tls
                        ? "Stealth server pe internet verify nahi hua. VPS pe wg-tls-bridge check karein."
                        : "ISP blocked WireGuard UDP data — switching to TCP-443 server.");
                    return;
                }

                VpnKeepAliveService.saveTunnelState(appCtx, verifiedCfg, protoLabel);
                promise.resolve(true);
            } catch (Exception e) {
                try { getBackend(appCtx).setState(sharedTunnel, Tunnel.State.DOWN, null); } catch (Exception ignored) {}
                VpnKeepAliveService.stop(appCtx);
                promise.reject("VPN", e.getMessage() != null ? e.getMessage() : e.toString());
            } finally {
                connectingNow = false;
            }
        }).start();
    }
}
