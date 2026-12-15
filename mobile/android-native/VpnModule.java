package com.example.myvpn;

import android.app.Activity;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.net.TrafficStats;
import android.net.Uri;
import android.net.VpnService;
import android.os.Build;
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
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import org.json.JSONObject;

public class VpnModule extends ReactContextBaseJavaModule {
    private static final int REQ_VPN = 1001;
    private GoBackend backend;
    private String pendingConfig;
    private List<String> pendingExcluded = Collections.emptyList();
    private Promise pendingPromise;
    private boolean ovpnMode = false;
    private long ovpnBaseRx = 0L;
    private long ovpnBaseTx = 0L;
    private volatile boolean bridgeRunning = false;
    private Socket bridgeTcp;
    private DatagramSocket bridgeUdp;

    private final Tunnel tunnel = new Tunnel() {
        @Override
        public String getName() {
            return "myvpn";
        }

        @Override
        public void onStateChange(State newState) {}
    };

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

    private synchronized GoBackend getBackend() {
        if (backend == null) {
            backend = new GoBackend(getReactApplicationContext().getApplicationContext());
        }
        return backend;
    }

    @ReactMethod
    public void connect(String cfg, ReadableArray excludedApps, Promise promise) {
        if (cfg == null || cfg.trim().isEmpty()) {
            promise.reject("ARG", "No WireGuard config provided");
            return;
        }
        List<String> excluded = new ArrayList<>();
        if (excludedApps != null) {
            for (int i = 0; i < excludedApps.size(); i++) {
                String pkg = excludedApps.getString(i);
                if (pkg != null && !pkg.trim().isEmpty()) excluded.add(pkg.trim());
            }
        }
        Activity activity = getCurrentActivity();
        if (activity == null) {
            promise.reject("NO_ACTIVITY", "App activity not ready");
            return;
        }
        Intent prepare = VpnService.prepare(activity);
        if (prepare != null) {
            pendingConfig = cfg;
            pendingExcluded = excluded;
            pendingPromise = promise;
            activity.startActivityForResult(prepare, REQ_VPN);
        } else {
            startTunnel(cfg, excluded, promise);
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
                try {
                    getBackend().setState(tunnel, Tunnel.State.DOWN, null);
                } catch (Exception ignored) {}
                stopWgTcpBridge();
                if (ovpnMode) {
                    OpenVPNService.Companion.stopService(getReactApplicationContext());
                    ovpnMode = false;
                }
                promise.resolve(true);
            } catch (Exception e) {
                promise.reject("VPN", e.getMessage() != null ? e.getMessage() : e.toString());
            }
        }).start();
    }

    @ReactMethod
    public void status(Promise promise) {
        try {
            if (getBackend().getState(tunnel) == Tunnel.State.UP) {
                promise.resolve("UP");
                return;
            }
        } catch (Exception ignored) {}
        promise.resolve(isSystemVpnActive() ? "UP" : "DOWN");
    }

    @ReactMethod
    public void stats(Promise promise) {
        WritableMap map = Arguments.createMap();
        try {
            if (ovpnMode) {
                long rx = Math.max(0L, TrafficStats.getTotalRxBytes() - ovpnBaseRx);
                long tx = Math.max(0L, TrafficStats.getTotalTxBytes() - ovpnBaseTx);
                map.putDouble("rx", (double) rx);
                map.putDouble("tx", (double) tx);
            } else {
                Statistics s = getBackend().getStatistics(tunnel);
                map.putDouble("rx", (double) s.totalRx());
                map.putDouble("tx", (double) s.totalTx());
            }
        } catch (Exception e) {
            map.putDouble("rx", 0);
            map.putDouble("tx", 0);
        }
        promise.resolve(map);
    }

    private boolean isSystemVpnActive() {
        ConnectivityManager cm = (ConnectivityManager) getReactApplicationContext().getSystemService(Context.CONNECTIVITY_SERVICE);
        if (cm == null) return false;
        for (Network net : cm.getAllNetworks()) {
            NetworkCapabilities caps = cm.getNetworkCapabilities(net);
            if (caps != null && caps.hasTransport(NetworkCapabilities.TRANSPORT_VPN)) {
                return true;
            }
        }
        return false;
    }

    private boolean isOpenVpnConfig(String cfg) {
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
                String v4 = cfgObj.getJSONObject("interface").getJSONObject("addresses").optString("v4", "172.16.0.2");
                JSONObject peer = cfgObj.getJSONArray("peers").getJSONObject(0);
                String peerPub = peer.getString("public_key");
                String rawV4 = peer.getJSONObject("endpoint").optString("v4", "162.159.192.8:0");
                String warpIp = rawV4.contains(":") ? rawV4.split(":")[0] : "162.159.192.8";

                String wgConf = "[Interface]\n"
                    + "PrivateKey = " + priv + "\n"
                    + "Address = " + v4 + "/32\n"
                    + "DNS = 1.1.1.1, 1.0.0.1\n"
                    + "MTU = 1280\n\n"
                    + "[Peer]\n"
                    + "PublicKey = " + peerPub + "\n"
                    + "AllowedIPs = 0.0.0.0/0\n"
                    + "Endpoint = " + warpIp + ":2408\n"
                    + "PersistentKeepalive = 25";

                WritableMap res = Arguments.createMap();
                res.putString("id", "warp-" + System.currentTimeMillis());
                res.putString("name", "Cloudflare WARP");
                res.putString("region", "Free • Auto");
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

    private String ensureOvpnDns(String cfg) {
        if (cfg.toLowerCase().contains("dhcp-option dns")) return cfg;
        return cfg + "\ndhcp-option DNS 1.1.1.1\ndhcp-option DNS 8.8.8.8\n";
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
                s.connect(new InetSocketAddress(host, port), 2000);
                return true;
            }
        } catch (Exception e) {
            return false;
        }
    }

    private void stopWgTcpBridge() {
        bridgeRunning = false;
        try { if (bridgeUdp != null) bridgeUdp.close(); } catch (Exception ignored) {}
        try { if (bridgeTcp != null) bridgeTcp.close(); } catch (Exception ignored) {}
        bridgeUdp = null;
        bridgeTcp = null;
    }

    private String excludeIpFromAll(String ip) {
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

    private int startWgTcpBridge(String remoteHost, int remotePort) throws Exception {
        stopWgTcpBridge();
        Socket tcp = new Socket();
        tcp.connect(new InetSocketAddress(remoteHost, remotePort), 6000);
        tcp.setTcpNoDelay(true);
        DatagramSocket udp = new DatagramSocket(0, InetAddress.getByName("127.0.0.1"));
        int localPort = udp.getLocalPort();

        bridgeTcp = tcp;
        bridgeUdp = udp;
        bridgeRunning = true;

        final InetAddress[] clientAddr = new InetAddress[1];
        final int[] clientPort = new int[1];
        final DataOutputStream dos = new DataOutputStream(tcp.getOutputStream());
        final DataInputStream dis = new DataInputStream(tcp.getInputStream());

        // UDP -> TCP thread
        new Thread(() -> {
            byte[] buf = new byte[4096];
            while (bridgeRunning) {
                try {
                    DatagramPacket pkt = new DatagramPacket(buf, buf.length);
                    udp.receive(pkt);
                    clientAddr[0] = pkt.getAddress();
                    clientPort[0] = pkt.getPort();
                    synchronized (dos) {
                        dos.writeShort(pkt.getLength());
                        dos.write(pkt.getData(), pkt.getOffset(), pkt.getLength());
                        dos.flush();
                    }
                } catch (Exception e) {
                    break;
                }
            }
            stopWgTcpBridge();
        }).start();

        // TCP -> UDP thread
        new Thread(() -> {
            while (bridgeRunning) {
                try {
                    int len = dis.readUnsignedShort();
                    if (len <= 0 || len > 4096) break;
                    byte[] data = new byte[len];
                    dis.readFully(data);
                    if (clientAddr[0] != null && clientPort[0] > 0) {
                        udp.send(new DatagramPacket(data, len, clientAddr[0], clientPort[0]));
                    }
                } catch (Exception e) {
                    break;
                }
            }
            stopWgTcpBridge();
        }).start();

        return localPort;
    }

    private String injectWgExcludedApps(String cfg, List<String> excluded) {
        if (excluded == null || excluded.isEmpty()) return cfg;
        String joined = String.join(", ", excluded);
        if (cfg.matches("(?is).*ExcludedApplications\\s*=.*")) {
            return cfg.replaceAll("(?im)^ExcludedApplications\\s*=.*$", "ExcludedApplications = " + joined);
        }
        return cfg.replaceFirst("(?i)\\[Interface\\]", "[Interface]\nExcludedApplications = " + joined);
    }

    // Without an MTU, WireGuard uses 1420, which is too big for many mobile/WiFi links:
    // the handshake works but larger packets (web pages) are silently dropped.
    private String ensureWgMtu(String cfg) {
        if (cfg.matches("(?ims).*^\\s*MTU\\s*=.*")) return cfg;
        return cfg.replaceFirst("(?i)\\[Interface\\]", "[Interface]\nMTU = 1280");
    }

    private String[] computeOvpnAllowedApps(List<String> excluded) {
        if (excluded == null || excluded.isEmpty()) return new String[0];
        ReactApplicationContext ctx = getReactApplicationContext();
        PackageManager pm = ctx.getPackageManager();
        Intent mainIntent = new Intent(Intent.ACTION_MAIN, null);
        mainIntent.addCategory(Intent.CATEGORY_LAUNCHER);
        List<ResolveInfo> infos = pm.queryIntentActivities(mainIntent, 0);
        Set<String> exSet = new HashSet<>(excluded);
        List<String> allowed = new ArrayList<>();
        String selfPkg = ctx.getPackageName();
        for (ResolveInfo ri : infos) {
            String pkg = ri.activityInfo.packageName;
            if (pkg != null && !pkg.equals(selfPkg) && !exSet.contains(pkg) && !allowed.contains(pkg)) {
                allowed.add(pkg);
            }
        }
        return allowed.toArray(new String[0]);
    }

    private void startTunnel(String cfg, List<String> excluded, Promise promise) {
        new Thread(() -> {
            try {
                if (isOpenVpnConfig(cfg)) {
                    try { getBackend().setState(tunnel, Tunnel.State.DOWN, null); } catch (Exception ignored) {}
                    if (!isTcpReachable(cfg)) {
                        promise.reject("UNREACHABLE", "Server unreachable — trying next server.");
                        return;
                    }
                    ReactApplicationContext ctx = getReactApplicationContext();
                    ovpnMode = true;
                    ovpnBaseRx = Math.max(0L, TrafficStats.getTotalRxBytes());
                    ovpnBaseTx = Math.max(0L, TrafficStats.getTotalTxBytes());
                    OpenVPNConfig ovpnCfg = new OpenVPNConfig("MyVPN", null, null, null, null, null, null, null, null, null, ensureOvpnDns(cfg));
                    String[] allowedApps = computeOvpnAllowedApps(excluded);
                    OpenVPNService.Companion.startService(ctx, ovpnCfg, null, allowedApps);

                    long deadline = System.currentTimeMillis() + 10000L;
                    while (System.currentTimeMillis() < deadline) {
                        if (isSystemVpnActive()) {
                            promise.resolve(true);
                            return;
                        }
                        Thread.sleep(400);
                    }
                    OpenVPNService.Companion.stopService(ctx);
                    ovpnMode = false;
                    String diag = readOvpnDiagLog();
                    promise.reject("OVPN", diag.isEmpty()
                        ? "OpenVPN timed out — try another server."
                        : "OpenVPN failed: " + diag);
                    return;
                }

                ovpnMode = false;
                stopWgTcpBridge();
                String finalCfg = ensureWgMtu(injectWgExcludedApps(cfg, excluded));
                java.util.regex.Matcher tcpM = java.util.regex.Pattern
                    .compile("(?im)^\\s*#\\s*wg-tcp:\\s*([^\\s:]+):(\\d+)")
                    .matcher(finalCfg);
                if (tcpM.find()) {
                    // Resolve the bridge host to an IP first: excludeIpFromAll only accepts IPs, and a
                    // hostname would fall back to 0.0.0.0/0, sending the bridge's own TCP socket into the
                    // tunnel (routing loop: "connected" but no internet).
                    String rHost = InetAddress.getByName(tcpM.group(1)).getHostAddress();
                    int rPort = Integer.parseInt(tcpM.group(2));
                    int lPort = startWgTcpBridge(rHost, rPort);
                    String allowed = excludeIpFromAll(rHost);
                    finalCfg = finalCfg
                        .replaceAll("(?im)^(Endpoint\\s*=\\s*).*$", "$1127.0.0.1:" + lPort)
                        .replaceAll("(?im)^(AllowedIPs\\s*=\\s*).*$", "$1" + allowed);
                }
                Config config = Config.parse(new ByteArrayInputStream(finalCfg.getBytes(StandardCharsets.UTF_8)));
                getBackend().setState(tunnel, Tunnel.State.UP, config);

                // Verify WireGuard actually receives handshake/traffic so dead tunnels don't kill internet.
                // Mobile data can take several seconds for the first handshake, so allow 8s.
                long deadline = System.currentTimeMillis() + 8000L;
                boolean gotRx = false;
                while (System.currentTimeMillis() < deadline) {
                    try {
                        if (getBackend().getStatistics(tunnel).totalRx() > 0) {
                            gotRx = true;
                            break;
                        }
                    } catch (Exception ignored) {}
                    Thread.sleep(400);
                }
                if (!gotRx) {
                    try { getBackend().setState(tunnel, Tunnel.State.DOWN, null); } catch (Exception ignored) {}
                    stopWgTcpBridge();
                    promise.reject("WG_BLOCKED", "WireGuard handshake failed (ISP UDP block). Use VPNGate or wg-tcp!");
                    return;
                }
                promise.resolve(true);
            } catch (Exception e) {
                promise.reject("VPN", e.getMessage() != null ? e.getMessage() : e.toString());
            }
        }).start();
    }
}
