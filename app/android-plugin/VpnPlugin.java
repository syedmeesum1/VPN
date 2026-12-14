package com.example.myvpn;

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.net.VpnService;
import android.os.Build;
import android.provider.Settings;
import androidx.activity.result.ActivityResult;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.wireguard.android.backend.GoBackend;
import com.wireguard.android.backend.Statistics;
import com.wireguard.android.backend.Tunnel;
import com.wireguard.config.Config;
import com.wireguard.crypto.KeyPair;
import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import org.json.JSONObject;

@CapacitorPlugin(name = "VpnPlugin")
public class VpnPlugin extends Plugin {
    private GoBackend backend;
    private final Tunnel tunnel = new Tunnel() {
        @Override
        public String getName() {
            return "myvpn";
        }

        @Override
        public void onStateChange(State newState) {}
    };

    private synchronized GoBackend getBackend() {
        if (backend == null) {
            backend = new GoBackend(getContext().getApplicationContext());
        }
        return backend;
    }

    @PluginMethod
    public void connect(PluginCall call) {
        String cfg = call.getString("config");
        if (cfg == null || cfg.trim().isEmpty()) {
            call.reject("No WireGuard config provided");
            return;
        }
        Intent prepare = VpnService.prepare(getContext());
        if (prepare != null) {
            startActivityForResult(call, prepare, "onVpnPermissionResult");
        } else {
            startTunnel(cfg, call);
        }
    }

    @ActivityCallback
    private void onVpnPermissionResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        String cfg = call.getString("config");
        if (result.getResultCode() == Activity.RESULT_OK && cfg != null && !cfg.trim().isEmpty()) {
            startTunnel(cfg, call);
        } else {
            call.reject("VPN permission denied");
        }
    }

    @PluginMethod
    public void disconnect(PluginCall call) {
        new Thread(() -> {
            try {
                getBackend().setState(tunnel, Tunnel.State.DOWN, null);
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : e.toString());
            }
        }).start();
    }

    @PluginMethod
    public void status(PluginCall call) {
        String state = getBackend().getState(tunnel).name();
        call.resolve(new JSObject().put("status", state));
    }

    @PluginMethod
    public void stats(PluginCall call) {
        try {
            Statistics s = getBackend().getStatistics(tunnel);
            call.resolve(new JSObject().put("rx", s.totalRx()).put("tx", s.totalTx()));
        } catch (Exception e) {
            call.resolve(new JSObject().put("rx", 0L).put("tx", 0L));
        }
    }

    @PluginMethod
    public void registerWarp(PluginCall call) {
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
                    call.reject("Cloudflare WARP registration failed (HTTP " + code + ")");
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

                JSObject res = new JSObject();
                res.put("id", "warp-" + System.currentTimeMillis());
                res.put("name", "Cloudflare WARP");
                res.put("region", "Free • Auto");
                res.put("config", wgConf);
                call.resolve(res);
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : e.toString());
            }
        }).start();
    }

    @PluginMethod
    public void installUpdate(PluginCall call) {
        String apkUrl = call.getString("url");
        if (apkUrl == null || apkUrl.trim().isEmpty()) {
            call.reject("No APK URL provided");
            return;
        }

        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O
                && !getContext().getPackageManager().canRequestPackageInstalls()) {
            Intent permIntent = new Intent(
                Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                Uri.parse("package:" + getContext().getPackageName())
            );
            permIntent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            getContext().startActivity(permIntent);
            call.reject("Allow 'Install unknown apps' for MyVPN, then tap Update Now again.");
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
                    int status = conn.getResponseCode();
                    if (status == HttpURLConnection.HTTP_MOVED_TEMP
                            || status == HttpURLConnection.HTTP_MOVED_PERM
                            || status == HttpURLConnection.HTTP_SEE_OTHER
                            || status == 307 || status == 308) {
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
                    call.reject("Download failed (HTTP " + code + ")");
                    return;
                }

                int total = conn.getContentLength();
                File apkFile = new File(getContext().getCacheDir(), "MyVPN-update.apk");
                try (InputStream in = conn.getInputStream();
                     FileOutputStream out = new FileOutputStream(apkFile)) {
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
                                notifyListeners("updateProgress", new JSObject().put("percent", pct));
                            }
                        }
                    }
                }

                Uri contentUri = FileProvider.getUriForFile(
                    getContext(),
                    getContext().getPackageName() + ".fileprovider",
                    apkFile
                );
                Intent installIntent = new Intent(Intent.ACTION_VIEW);
                installIntent.setDataAndType(contentUri, "application/vnd.android.package-archive");
                installIntent.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
                getContext().startActivity(installIntent);
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : e.toString());
            }
        }).start();
    }

    private void startTunnel(String cfg, PluginCall call) {
        new Thread(() -> {
            try {
                Config config = Config.parse(new ByteArrayInputStream(cfg.getBytes(StandardCharsets.UTF_8)));
                getBackend().setState(tunnel, Tunnel.State.UP, config);
                call.resolve();
            } catch (Exception e) {
                call.reject(e.getMessage() != null ? e.getMessage() : e.toString());
            }
        }).start();
    }
}
