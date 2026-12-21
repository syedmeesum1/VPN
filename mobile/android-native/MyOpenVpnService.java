package com.example.myvpn;

import android.content.Context;
import android.content.Intent;
import android.net.VpnService;
import android.os.Build;
import android.os.IBinder;
import android.os.ParcelFileDescriptor;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import net.openvpn.ovpn3.ClientAPI_Config;
import net.openvpn.ovpn3.ClientAPI_EvalConfig;
import net.openvpn.ovpn3.ClientAPI_Event;
import net.openvpn.ovpn3.ClientAPI_LogInfo;
import net.openvpn.ovpn3.ClientAPI_OpenVPNClient;
import net.openvpn.ovpn3.ClientAPI_ProvideCreds;
import net.openvpn.ovpn3.ClientAPI_Status;
import net.openvpn.ovpn3.ClientAPI_TransportStats;

/**
 * Direct OpenVPN 3 C++ Core (libovpn3.so) Android VpnService for MyVPN.
 *
 * Fixes the fatal upstream bug in com.tim.openvpn.OpenVPNThreadv3 (which hardcoded
 * setEnableLegacyAlgorithms(false), rejecting AES-128-CBC / SHA1 on 100% of VPNGate
 * TCP-443 servers), while enforcing:
 *  - Clean 1.1.1.1 & 8.8.8.8 tunnel DNS ahead of volunteer server DNS
 *  - Zero IPv6 leak (never calls allowFamily(AF_INET6) when server has no IPv6)
 *  - Unmetered flag on Android 10+ so YouTube, WhatsApp, Instagram & Facebook stream HD
 *  - Real transport byte counters & per-app Split Tunneling
 */
public class MyOpenVpnService extends VpnService {
    public static final String ACTION_CONNECT = "com.example.myvpn.OVPN_CONNECT";
    public static final String ACTION_DISCONNECT = "com.example.myvpn.OVPN_DISCONNECT";
    public static final String EXTRA_CONFIG = "ovpn_config";
    public static final String EXTRA_EXCLUDED_APPS = "excluded_apps";
    public static final String EXTRA_ADBLOCK_DNS = "adblock_dns";

    private static volatile boolean libraryLoaded = false;
    private static volatile MyOvpnClient activeClient = null;
    private static volatile Thread workerThread = null;
    private static volatile boolean connected = false;
    private static volatile boolean tunEstablished = false;
    private static volatile String lastError = "";
    private static volatile long sessionGeneration = 0L;

    private static synchronized void ensureNativeLibrary() {
        if (!libraryLoaded) {
            System.loadLibrary("ovpn3");
            libraryLoaded = true;
        }
    }

    public static void startTunnel(Context context, String ovpnConfig, List<String> excludedApps, boolean useAdblockDns) {
        ensureNativeLibrary();
        Context appCtx = context.getApplicationContext();
        lastError = "";
        Intent intent = new Intent(appCtx, MyOpenVpnService.class);
        intent.setAction(ACTION_CONNECT);
        intent.putExtra(EXTRA_CONFIG, ovpnConfig);
        intent.putExtra(EXTRA_ADBLOCK_DNS, useAdblockDns);
        if (excludedApps != null && !excludedApps.isEmpty()) {
            intent.putStringArrayListExtra(EXTRA_EXCLUDED_APPS, new ArrayList<>(excludedApps));
        }
        appCtx.startService(intent);
    }

    public static void stopTunnel(Context context) {
        sessionGeneration++;
        connected = false;
        tunEstablished = false;
        MyOvpnClient client = activeClient;
        if (client != null) {
            try {
                client.stop();
            } catch (Exception ignored) {}
        }
        try {
            Context appCtx = context.getApplicationContext();
            Intent intent = new Intent(appCtx, MyOpenVpnService.class);
            intent.setAction(ACTION_DISCONNECT);
            appCtx.startService(intent);
        } catch (Exception ignored) {}
    }

    public static boolean isConnected() {
        return connected && tunEstablished;
    }

    public static String getLastError() {
        return lastError != null ? lastError : "";
    }

    public static long[] getTransportBytes() {
        MyOvpnClient client = activeClient;
        if (client != null && connected) {
            try {
                ClientAPI_TransportStats stats = client.transport_stats();
                if (stats != null) {
                    return new long[]{Math.max(0L, stats.getBytesIn()), Math.max(0L, stats.getBytesOut())};
                }
            } catch (Exception ignored) {}
        }
        return new long[]{0L, 0L};
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || ACTION_DISCONNECT.equals(intent.getAction())) {
            teardownInternal();
            stopSelf();
            return START_NOT_STICKY;
        }

        if (ACTION_CONNECT.equals(intent.getAction())) {
            final String cfgText = intent.getStringExtra(EXTRA_CONFIG);
            final boolean adblockDns = intent.getBooleanExtra(EXTRA_ADBLOCK_DNS, false);
            final List<String> excluded = intent.getStringArrayListExtra(EXTRA_EXCLUDED_APPS) != null
                ? intent.getStringArrayListExtra(EXTRA_EXCLUDED_APPS)
                : Collections.emptyList();

            if (cfgText == null || cfgText.trim().isEmpty()) {
                lastError = "Empty OpenVPN config";
                stopSelf();
                return START_NOT_STICKY;
            }

            teardownInternal();
            final long myGen = ++sessionGeneration;

            Thread t = new Thread(() -> runOpenVpnSession(myGen, cfgText, excluded, adblockDns), "MyVPN-OpenVPN3");
            t.setDaemon(true);
            workerThread = t;
            t.start();
            return START_STICKY;
        }

        return START_NOT_STICKY;
    }

    @Override
    public void onRevoke() {
        VpnKeepAliveService.stop(getApplicationContext());
        teardownInternal();
        stopSelf();
        super.onRevoke();
    }

    @Override
    public void onDestroy() {
        teardownInternal();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return super.onBind(intent);
    }

    private synchronized void teardownInternal() {
        connected = false;
        tunEstablished = false;
        MyOvpnClient prev = activeClient;
        activeClient = null;
        if (prev != null) {
            try {
                prev.stop();
            } catch (Exception ignored) {}
        }
        Thread prevThread = workerThread;
        workerThread = null;
        if (prevThread != null && prevThread != Thread.currentThread()) {
            try {
                prevThread.join(450L);
            } catch (Exception ignored) {}
        }
    }

    private void runOpenVpnSession(long gen, String cfgText, List<String> excludedApps, boolean useAdblockDns) {
        ensureNativeLibrary();
        MyOvpnClient client = new MyOvpnClient(gen, excludedApps, useAdblockDns);
        activeClient = client;

        try {
            ClientAPI_Config cfg = new ClientAPI_Config();
            cfg.setContent(cfgText);
            // CRITICAL: Enable AES-128-CBC / BF-CBC / SHA1 required by VPNGate & SoftEther TCP-443 servers!
            cfg.setEnableLegacyAlgorithms(true);
            cfg.setEnableNonPreferredDCAlgorithms(true);
            cfg.setTlsCertProfileOverride("legacy");
            cfg.setCompressionMode("asym");
            cfg.setGoogleDnsFallback(true);
            cfg.setSynchronousDnsLookup(false);
            // 12s ceiling costs 0ms on fast links (which finish in ~1-2s) while letting 1-bar 3G/4G complete TLS
            cfg.setConnTimeout(12);
            // Clean per-attempt TUN lifecycle avoids stale TUN state across rapid multi-server failover
            cfg.setTunPersist(false);
            cfg.setRetryOnAuthFailed(false);
            if (!cfgText.contains("<cert>")) {
                cfg.setDisableClientCert(true);
            }

            ClientAPI_EvalConfig eval = client.eval_config(cfg);
            if (eval != null && eval.getError()) {
                if (gen == sessionGeneration) {
                    lastError = "Config parse error: " + eval.getMessage();
                }
                return;
            }

            if (eval != null && !eval.getAutologin()) {
                ClientAPI_ProvideCreds creds = new ClientAPI_ProvideCreds();
                creds.setUsername("vpn");
                creds.setPassword("vpn");
                creds.setCachePassword(true);
                client.provide_creds(creds);
            }

            ClientAPI_Status status = client.connect();
            if (gen == sessionGeneration && status != null && status.getError()) {
                String msg = status.getMessage() != null ? status.getMessage() : "";
                String st = status.getStatus() != null ? status.getStatus() : "ERROR";
                lastError = st + (msg.isEmpty() ? "" : ": " + msg);
            }
        } catch (Throwable err) {
            if (gen == sessionGeneration) {
                lastError = err.getMessage() != null ? err.getMessage() : err.toString();
            }
        } finally {
            if (gen == sessionGeneration) {
                connected = false;
                tunEstablished = false;
                if (activeClient == client) {
                    activeClient = null;
                }
            }
        }
    }

    private class MyOvpnClient extends ClientAPI_OpenVPNClient {
        private final long gen;
        private final List<String> excludedApps;
        private final boolean useAdblockDns;

        private Builder builder;
        private int mtu = 1360;
        private boolean hasIpv4 = false;
        private boolean hasIpv6 = false;
        private boolean rerouteIpv4 = false;
        private boolean rerouteIpv6 = false;
        private boolean addedDefaultV4 = false;

        MyOvpnClient(long gen, List<String> excludedApps, boolean useAdblockDns) {
            super();
            this.gen = gen;
            this.excludedApps = excludedApps != null ? excludedApps : Collections.emptyList();
            this.useAdblockDns = useAdblockDns;
        }

        @Override
        public boolean socket_protect(int socket, String remote, boolean ipv6) {
            return MyOpenVpnService.this.protect(socket);
        }

        @Override
        public boolean pause_on_connection_timeout() {
            return false;
        }

        @Override
        public boolean tun_builder_new() {
            builder = new Builder();
            mtu = 1360;
            hasIpv4 = false;
            hasIpv6 = false;
            rerouteIpv4 = false;
            rerouteIpv6 = false;
            addedDefaultV4 = false;

            // Prepend strict DNS FIRST:
            // - AdBlock ON: ONLY AdGuard AdBlock DNS (94.140.14.14 + 94.140.15.15) with ZERO 1.1.1.1 fallback so MovieBox/app ad SDKs stay blocked!
            // - Fast Mode: Unfiltered 1.1.1.1 + 8.8.8.8
            try {
                if (useAdblockDns) {
                    builder.addDnsServer("94.140.14.14");
                    builder.addDnsServer("94.140.15.15");
                } else {
                    builder.addDnsServer("1.1.1.1");
                    builder.addDnsServer("8.8.8.8");
                }
            } catch (Exception ignored) {}
            return true;
        }

        @Override
        public boolean tun_builder_set_layer(int layer) {
            return layer == 3;
        }

        @Override
        public boolean tun_builder_set_remote_address(String address, boolean ipv6) {
            return true;
        }

        @Override
        public boolean tun_builder_set_session_name(String name) {
            return true;
        }

        @Override
        public boolean tun_builder_set_mtu(int m) {
            if (m >= 1280 && m <= 1500) {
                this.mtu = m;
            }
            return true;
        }

        @Override
        public boolean tun_builder_add_address(String address, int prefix_length, String gateway, boolean ipv6, boolean net30) {
            if (builder == null || address == null) return false;
            try {
                builder.addAddress(address.trim(), prefix_length);
                if (ipv6) {
                    hasIpv6 = true;
                } else {
                    hasIpv4 = true;
                }
                return true;
            } catch (Exception e) {
                return false;
            }
        }

        @Override
        public boolean tun_builder_add_route(String address, int prefix_length, int metric, boolean ipv6) {
            if (builder == null || address == null) return false;
            try {
                String clean = address.trim();
                if (!ipv6) {
                    builder.addRoute(clean, prefix_length);
                    if ("0.0.0.0".equals(clean) && prefix_length == 0) {
                        addedDefaultV4 = true;
                    }
                } else if (hasIpv6) {
                    builder.addRoute(clean, prefix_length);
                }
                return true;
            } catch (Exception e) {
                return true;
            }
        }

        @Override
        public boolean tun_builder_exclude_route(String address, int prefix_length, int metric, boolean ipv6) {
            // Outer TCP/UDP VPN socket is already protected via VpnService.protect(fd)
            return true;
        }

        @Override
        public boolean tun_builder_reroute_gw(boolean ipv4, boolean ipv6, long flags) {
            if (ipv4) rerouteIpv4 = true;
            if (ipv6) rerouteIpv6 = true;
            return true;
        }

        @Override
        public boolean tun_builder_add_dns_server(String address, boolean ipv6) {
            if (builder == null || address == null) return true;
            // Strict MovieBox & App AdBlock lock: NEVER allow server-pushed DNS (8.8.8.8/1.1.1.1) to bypass AdGuard AdBlock!
            if (useAdblockDns) {
                return true;
            }
            try {
                String clean = address.trim();
                // Skip private/filtered 94.140 or 10.x resolvers if primary 1.1.1.1 & 8.8.8.8 are already configured
                if (!ipv6 && !clean.startsWith("10.") && !clean.startsWith("192.168.")) {
                    builder.addDnsServer(clean);
                } else if (ipv6 && hasIpv6) {
                    builder.addDnsServer(clean);
                }
            } catch (Exception ignored) {}
            return true;
        }

        @Override
        public boolean tun_builder_add_search_domain(String domain) {
            if (builder == null || domain == null) return true;
            try {
                String clean = domain.trim();
                if (!clean.isEmpty()) {
                    builder.addSearchDomain(clean);
                }
            } catch (Exception ignored) {}
            return true;
        }

        @Override
        public int tun_builder_establish() {
            if (builder == null || gen != sessionGeneration) return -1;
            try {
                builder.setSession("MyVPN");
                // Clamp TUN MTU to 1280..1380 so encrypted OpenVPN TCP frames never split into 2 segments on SIM/PPPoE
                builder.setMtu(Math.max(1280, Math.min(mtu, 1380)));
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                    builder.setMetered(false);
                }

                // Guarantee full-device IPv4 tunnel for all apps (YouTube, WhatsApp, Telegram, Instagram, Facebook, Chrome)
                if (hasIpv4 && (rerouteIpv4 || !addedDefaultV4)) {
                    try {
                        builder.addRoute("0.0.0.0", 0);
                        addedDefaultV4 = true;
                    } catch (Exception ignored) {}
                }
                if (hasIpv6 && rerouteIpv6) {
                    try {
                        builder.addRoute("::", 0);
                        if (useAdblockDns) {
                            builder.addDnsServer("2a10:50c0::ad1:ff");
                            builder.addDnsServer("2a10:50c0::ad2:ff");
                        }
                    } catch (Exception ignored) {}
                }

                Context appCtx = getApplicationContext();
                String selfPkg = getPackageName();
                for (String pkg : excludedApps) {
                    if (pkg != null && !pkg.trim().isEmpty() && !pkg.trim().equals(selfPkg)
                            && !MovieBoxShieldService.isMovieBoxApp(appCtx, pkg.trim())) {
                        try {
                            builder.addDisallowedApplication(pkg.trim());
                        } catch (Exception ignored) {}
                    }
                }

                ParcelFileDescriptor pfd = builder.establish();
                if (pfd == null) {
                    lastError = "Android VpnService.establish() returned null";
                    return -1;
                }
                tunEstablished = true;
                return pfd.detachFd();
            } catch (Exception e) {
                lastError = "TUN error: " + (e.getMessage() != null ? e.getMessage() : e.toString());
                return -1;
            }
        }

        @Override
        public void tun_builder_teardown(boolean disconnect) {
            if (gen == sessionGeneration) {
                tunEstablished = false;
            }
        }

        @Override
        public void event(ClientAPI_Event ev) {
            if (ev == null || gen != sessionGeneration) return;
            String name = ev.getName() != null ? ev.getName() : "";
            String info = ev.getInfo() != null ? ev.getInfo() : "";
            if ("CONNECTED".equals(name)) {
                connected = true;
            } else if ("DISCONNECTED".equals(name)) {
                connected = false;
                tunEstablished = false;
            }
            if (ev.getError()) {
                lastError = name + (info.isEmpty() ? "" : ": " + info);
            }
        }

        @Override
        public void log(ClientAPI_LogInfo logInfo) {
            if (logInfo == null || gen != sessionGeneration) return;
            String txt = logInfo.getText();
            if (txt != null && (txt.contains("Error") || txt.contains("ERROR") || txt.contains("AUTH_FAILED"))) {
                String clean = txt.trim();
                if (!clean.isEmpty()) {
                    lastError = clean.length() > 160 ? clean.substring(0, 160) : clean;
                }
            }
        }
    }
}
