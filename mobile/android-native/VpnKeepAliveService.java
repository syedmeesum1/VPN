package com.example.myvpn;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.net.wifi.WifiManager;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

/**
 * Persistent Foreground Service that prevents Android 12-15 Cached App Freezer
 * and OEM battery killers (Xiaomi, Infinix, Tecno, Vivo, Oppo, Samsung) from
 * freezing or killing the VPN tunnel when switching to YouTube or other heavy apps.
 */
public class VpnKeepAliveService extends Service {
    public static final String ACTION_START = "com.example.myvpn.KEEPALIVE_START";
    public static final String ACTION_STOP = "com.example.myvpn.KEEPALIVE_STOP";
    public static final String EXTRA_PROTOCOL = "protocol";

    private static final String CHANNEL_ID = "myvpn_tunnel_channel";
    private static final int NOTIF_ID = 44301;
    // ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE (API 34+) = 1 << 30
    private static final int FGS_TYPE_SPECIAL_USE = 0x40000000;

    private PowerManager.WakeLock wakeLock;
    private WifiManager.WifiLock wifiLock;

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
            releaseLocks();
            stopForeground(STOP_FOREGROUND_REMOVE);
            stopSelf();
            return START_NOT_STICKY;
        }

        String proto = (intent != null && intent.getStringExtra(EXTRA_PROTOCOL) != null)
            ? intent.getStringExtra(EXTRA_PROTOCOL)
            : "Encrypted Tunnel";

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

        acquireLocks();
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        releaseLocks();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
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
            ch.setDescription("Keeps MyVPN encrypted tunnel active across all apps");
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
            .setContentTitle("MyVPN Protected")
            .setContentText("Active (" + proto + ") — All apps routed through VPN")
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
