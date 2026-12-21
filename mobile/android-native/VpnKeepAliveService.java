package com.example.myvpn;

import android.app.AlarmManager;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.os.SystemClock;

/**
 * Persistent Foreground Service + Native Java Self-Healing Watchdog.
 * Keeps the VPN alive across YouTube, Telegram, Chrome, and games even when
 * React Native JS is backgrounded or MainActivity is evicted for RAM.
 */
public class VpnKeepAliveService extends Service {
    public static final String ACTION_START = "com.example.myvpn.KEEPALIVE_START";
    public static final String ACTION_STOP = "com.example.myvpn.KEEPALIVE_STOP";
    public static final String EXTRA_PROTOCOL = "protocol";

    private static final String PREFS_NAME = "myvpn_keepalive_prefs";
    private static final String KEY_SHOULD_RUN = "should_run";
    private static final String KEY_CONFIG = "saved_config";
    private static final String KEY_PROTO = "saved_proto";
    private static final String KEY_EXCLUDED = "saved_excluded_apps";

    private static final String CHANNEL_ID = "myvpn_tunnel_channel";
    private static final int NOTIF_ID = 44301;
    // ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE (API 34+) = 1 << 30
    private static final int FGS_TYPE_SPECIAL_USE = 0x40000000;
    private static final long WATCHDOG_INTERVAL_MS = 4000L;

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;
    private final Handler watchdogHandler = new Handler(Looper.getMainLooper());
    private volatile boolean watchdogRunning = false;
    private volatile boolean restoringNow = false;
    private int consecutiveDownTicks = 0;
    private long startedAtMs = 0L;

    private final Runnable watchdogTask = new Runnable() {
        @Override
        public void run() {
            if (!watchdogRunning) return;
            try {
                Context appCtx = getApplicationContext();
                if (!shouldRun(appCtx)) {
                    stopSelfCleanly();
                    return;
                }
                acquireLocks();
                long age = System.currentTimeMillis() - startedAtMs;
                if (age > 9000L && !VpnModule.isConnectingNow() && !restoringNow) {
                    if (VpnModule.isSystemVpnActiveStatic(appCtx)) {
                        consecutiveDownTicks = 0;
                    } else {
                        consecutiveDownTicks++;
                        if (consecutiveDownTicks >= 2) {
                            consecutiveDownTicks = 0;
                            restoringNow = true;
                            final String savedCfg = getSavedConfig(appCtx);
                            if (savedCfg != null && !savedCfg.isEmpty()) {
                                new Thread(() -> {
                                    try {
                                        VpnModule.restoreFromWatchdog(appCtx, savedCfg);
                                    } catch (Exception ignored) {
                                    } finally {
                                        restoringNow = false;
                                    }
                                }).start();
                            } else {
                                restoringNow = false;
                            }
                        }
                    }
                }
            } catch (Exception ignored) {}
            if (watchdogRunning) {
                watchdogHandler.postDelayed(this, WATCHDOG_INTERVAL_MS);
            }
        }
    };

    public static void saveTunnelState(Context context, String rawConfig, String protocolLabel) {
        saveTunnelState(context, rawConfig, protocolLabel, null);
    }

    public static void saveTunnelState(Context context, String rawConfig, String protocolLabel, java.util.List<String> excludedApps) {
        try {
            StringBuilder exSb = new StringBuilder();
            if (excludedApps != null) {
                for (String pkg : excludedApps) {
                    if (pkg != null && !pkg.trim().isEmpty()) {
                        if (exSb.length() > 0) exSb.append(",");
                        exSb.append(pkg.trim());
                    }
                }
            }
            SharedPreferences sp = context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            sp.edit()
                .putBoolean(KEY_SHOULD_RUN, true)
                .putString(KEY_CONFIG, rawConfig != null ? rawConfig : "")
                .putString(KEY_PROTO, protocolLabel != null ? protocolLabel : "Encrypted Tunnel")
                .putString(KEY_EXCLUDED, exSb.toString())
                .apply();
        } catch (Exception ignored) {}
    }

    public static java.util.List<String> getSavedExcludedApps(Context context) {
        java.util.List<String> out = new java.util.ArrayList<>();
        try {
            SharedPreferences sp = context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            String raw = sp.getString(KEY_EXCLUDED, "");
            if (raw != null && !raw.trim().isEmpty()) {
                for (String part : raw.split(",")) {
                    String p = part.trim();
                    if (!p.isEmpty()) out.add(p);
                }
            }
        } catch (Exception ignored) {}
        return out;
    }

    public static void clearTunnelState(Context context) {
        try {
            SharedPreferences sp = context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            sp.edit()
                .putBoolean(KEY_SHOULD_RUN, false)
                .remove(KEY_CONFIG)
                .apply();
        } catch (Exception ignored) {}
    }

    public static boolean shouldRun(Context context) {
        try {
            SharedPreferences sp = context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            return sp.getBoolean(KEY_SHOULD_RUN, false);
        } catch (Exception e) {
            return false;
        }
    }

    public static String getSavedConfig(Context context) {
        try {
            SharedPreferences sp = context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            return sp.getString(KEY_CONFIG, "");
        } catch (Exception e) {
            return "";
        }
    }

    public static String getSavedProto(Context context) {
        try {
            SharedPreferences sp = context.getApplicationContext().getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
            return sp.getString(KEY_PROTO, "Encrypted Tunnel");
        } catch (Exception e) {
            return "Encrypted Tunnel";
        }
    }

    public static void start(Context context, String protocolLabel) {
        try {
            Context appCtx = context.getApplicationContext();
            Intent intent = new Intent(appCtx, VpnKeepAliveService.class);
            intent.setAction(ACTION_START);
            intent.putExtra(EXTRA_PROTOCOL, protocolLabel != null ? protocolLabel : "Encrypted Tunnel");
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
                appCtx.startForegroundService(intent);
            } else {
                appCtx.startService(intent);
            }
        } catch (Exception ignored) {}
    }

    public static void stop(Context context) {
        clearTunnelState(context);
        try {
            Context appCtx = context.getApplicationContext();
            Intent intent = new Intent(appCtx, VpnKeepAliveService.class);
            intent.setAction(ACTION_STOP);
            appCtx.stopService(intent);
        } catch (Exception ignored) {}
    }

    @Override
    public void onCreate() {
        super.onCreate();
        ensureChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && ACTION_STOP.equals(intent.getAction())) {
            stopSelfCleanly();
            return START_NOT_STICKY;
        }

        String proto = (intent != null && intent.getStringExtra(EXTRA_PROTOCOL) != null)
            ? intent.getStringExtra(EXTRA_PROTOCOL)
            : getSavedProto(this);

        Notification notification = buildNotification(proto);
        try {
            if (Build.VERSION.SDK_INT >= 34) {
                startForeground(NOTIF_ID, notification, FGS_TYPE_SPECIAL_USE);
            } else {
                startForeground(NOTIF_ID, notification);
            }
        } catch (Exception ignored) {
            try {
                startForeground(NOTIF_ID, notification);
            } catch (Exception ignored2) {}
        }

        startedAtMs = System.currentTimeMillis();
        consecutiveDownTicks = 0;
        acquireLocks();
        startWatchdog();

        // If Android restarted this START_STICKY service after freeing RAM for YouTube, restore tunnel immediately
        if (intent == null && shouldRun(this)) {
            final Context appCtx = getApplicationContext();
            final String savedCfg = getSavedConfig(appCtx);
            if (savedCfg != null && !savedCfg.isEmpty() && !VpnModule.isSystemVpnActiveStatic(appCtx)) {
                new Thread(() -> {
                    try {
                        VpnModule.restoreFromWatchdog(appCtx, savedCfg);
                    } catch (Exception ignored) {}
                }).start();
            }
        }

        return START_STICKY;
    }

    @Override
    public void onTaskRemoved(Intent rootIntent) {
        if (shouldRun(this)) {
            try {
                Context appCtx = getApplicationContext();
                Intent restart = new Intent(appCtx, VpnKeepAliveService.class);
                restart.setAction(ACTION_START);
                restart.putExtra(EXTRA_PROTOCOL, getSavedProto(appCtx));
                int piFlags = PendingIntent.FLAG_ONE_SHOT;
                if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
                    piFlags |= PendingIntent.FLAG_IMMUTABLE;
                }
                PendingIntent pi = PendingIntent.getService(appCtx, 44302, restart, piFlags);
                AlarmManager am = (AlarmManager) appCtx.getSystemService(Context.ALARM_SERVICE);
                if (am != null && pi != null) {
                    am.set(AlarmManager.ELAPSED_REALTIME, SystemClock.elapsedRealtime() + 750L, pi);
                }
            } catch (Exception ignored) {}
        }
        super.onTaskRemoved(rootIntent);
    }

    @Override
    public void onDestroy() {
        stopWatchdog();
        releaseLocks();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void startWatchdog() {
        if (!watchdogRunning) {
            watchdogRunning = true;
            watchdogHandler.removeCallbacks(watchdogTask);
            watchdogHandler.postDelayed(watchdogTask, WATCHDOG_INTERVAL_MS);
        }
    }

    private void stopWatchdog() {
        watchdogRunning = false;
        watchdogHandler.removeCallbacks(watchdogTask);
    }

    private void stopSelfCleanly() {
        stopWatchdog();
        releaseLocks();
        try {
            stopForeground(STOP_FOREGROUND_REMOVE);
        } catch (Exception ignored) {}
        stopSelf();
    }

    private void ensureChannel() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            NotificationChannel ch = new NotificationChannel(
                CHANNEL_ID,
                "MyVPN Active Connection",
                NotificationManager.IMPORTANCE_LOW
            );
            ch.setDescription("Keeps MyVPN encrypted tunnel active across YouTube and all apps");
            ch.setShowBadge(false);
            nm.createNotificationChannel(ch);
        }
    }

    private Notification buildNotification(String proto) {
        Intent launchIntent = getPackageManager().getLaunchIntentForPackage(getPackageName());
        int piFlags = PendingIntent.FLAG_UPDATE_CURRENT;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.M) {
            piFlags |= PendingIntent.FLAG_IMMUTABLE;
        }
        PendingIntent contentIntent = launchIntent != null
            ? PendingIntent.getActivity(this, 0, launchIntent, piFlags)
            : null;

        int iconRes = getApplicationInfo().icon;
        if (iconRes == 0) {
            iconRes = android.R.drawable.ic_lock_lock;
        }

        Notification.Builder builder;
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
            builder = new Notification.Builder(this, CHANNEL_ID);
        } else {
            builder = new Notification.Builder(this);
        }

        builder.setSmallIcon(iconRes)
            .setContentTitle("MyVPN Protected (" + proto + ")")
            .setContentText("Active across YouTube, Telegram & all apps")
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setCategory(Notification.CATEGORY_SERVICE);

        if (contentIntent != null) {
            builder.setContentIntent(contentIntent);
        }
        return builder.build();
    }

    private synchronized void acquireLocks() {
        try {
            if (wakeLock == null) {
                PowerManager pm = (PowerManager) getSystemService(Context.POWER_SERVICE);
                if (pm != null) {
                    wakeLock = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "MyVPN::TunnelKeepAlive");
                    wakeLock.setReferenceCounted(false);
                }
            }
            if (wakeLock != null && !wakeLock.isHeld()) {
                wakeLock.acquire();
            }
        } catch (Exception ignored) {}

        try {
            if (wifiLock == null) {
                WifiManager wm = (WifiManager) getApplicationContext().getSystemService(Context.WIFI_SERVICE);
                if (wm != null) {
                    wifiLock = wm.createWifiLock(WifiManager.WIFI_MODE_FULL_HIGH_PERF, "MyVPN::WifiKeepAlive");
                    wifiLock.setReferenceCounted(false);
                }
            }
            if (wifiLock != null && !wifiLock.isHeld()) {
                wifiLock.acquire();
            }
        } catch (Exception ignored) {}
    }

    private synchronized void releaseLocks() {
        try {
            if (wakeLock != null && wakeLock.isHeld()) {
                wakeLock.release();
            }
        } catch (Exception ignored) {}
        try {
            if (wifiLock != null && wifiLock.isHeld()) {
                wifiLock.release();
            }
        } catch (Exception ignored) {}
    }
}
