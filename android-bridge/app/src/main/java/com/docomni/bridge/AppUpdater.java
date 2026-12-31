package com.docomni.bridge;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;

import java.io.File;

/**
 * Self-update helpers for the bridge APK. The phone downloads the new APK
 * from the DocOmni server that is already on the same LAN or tailnet, checks
 * its SHA-256, then asks Android to install it. No file has to be sent to the
 * phone manually again.
 */
final class AppUpdater {
    static final String ACTION_CHECK_UPDATE = "com.docomni.bridge.action.CHECK_UPDATE";
    static final String ACTION_INSTALL_STATUS = "com.docomni.bridge.action.INSTALL_STATUS";

    static final String PREFS = "docomni_update";
    private static final String KEY_PENDING_PATH = "pending_path";
    private static final String KEY_PENDING_VERSION = "pending_version";
    private static final String KEY_NOTIFIED_VERSION = "notified_version";

    private static final String CHANNEL_ID = "docomni_updates";
    private static final int NOTIFICATION_ID = 2002;

    static final class Found {
        final String baseUrl;
        final Probe.UpdateInfo info;

        Found(String baseUrl, Probe.UpdateInfo info) {
            this.baseUrl = baseUrl;
            this.info = info;
        }
    }

    private AppUpdater() {
    }

    static int currentVersionCode(Context context) {
        try {
            PackageInfo info = context.getPackageManager()
                    .getPackageInfo(context.getPackageName(), 0);
            return Build.VERSION.SDK_INT >= 28
                    ? (int) info.getLongVersionCode() : info.versionCode;
        } catch (Exception e) {
            return 0;
        }
    }

    /**
     * Looks for a newer release on LAN first, then Tailscale. Returns null
     * when the server is unreachable or already at the installed version.
     */
    static Found findUpdate(Context context) {
        int current = currentVersionCode(context);
        for (String baseUrl : new String[]{Probe.LAN_URL, Probe.TAILNET_URL}) {
            Probe.UpdateInfo info = Probe.fetchUpdateInfo(baseUrl);
            if (info == null) {
                continue;
            }
            return info.versionCode > current ? new Found(baseUrl, info) : null;
        }
        return null;
    }

    /**
     * Background check used after share uploads and by the monitor job. Posts
     * one notification per release; tapping it opens BridgeActivity, which
     * shows the update dialog and handles download/install.
     */
    static void checkAndNotify(Context context, String baseUrl) {
        try {
            int current = currentVersionCode(context);
            Probe.UpdateInfo info = Probe.fetchUpdateInfo(baseUrl);
            if (info == null || info.versionCode <= current) {
                return;
            }
            SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
            if (prefs.getInt(KEY_NOTIFIED_VERSION, 0) >= info.versionCode) {
                return;
            }
            prefs.edit().putInt(KEY_NOTIFIED_VERSION, info.versionCode).apply();
            postUpdateNotification(context, info);
        } catch (Exception ignored) {
            // Update checks must never break sharing or monitoring.
        }
    }

    private static void postUpdateNotification(Context context, Probe.UpdateInfo info) {
        if (Build.VERSION.SDK_INT >= 33
                && context.checkSelfPermission(android.Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            return;
        }
        NotificationManager manager =
                (NotificationManager) context.getSystemService(Context.NOTIFICATION_SERVICE);
        if (manager == null) {
            return;
        }
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel(CHANNEL_ID,
                    context.getString(R.string.update_channel_name),
                    NotificationManager.IMPORTANCE_DEFAULT);
            channel.setDescription(context.getString(R.string.update_channel_desc));
            manager.createNotificationChannel(channel);
        }
        Intent open = new Intent(context, BridgeActivity.class)
                .setAction(ACTION_CHECK_UPDATE)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(context, 2, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(context, CHANNEL_ID)
                : new Notification.Builder(context);
        builder.setSmallIcon(R.drawable.ic_stat_doc)
                .setContentTitle("Pembaruan DocOmni tersedia")
                .setContentText("Versi " + info.versionName + " siap dipasang. Ketuk untuk memperbarui.")
                .setContentIntent(contentIntent)
                .setAutoCancel(true);
        manager.notify(NOTIFICATION_ID, builder.build());
    }

    /**
     * Downloads and verifies the release into cacheDir/updates. Returns the
     * verified APK file or null on any failure.
     */
    static File download(Context context, String baseUrl, Probe.UpdateInfo info) {
        File dir = new File(context.getCacheDir(), "updates");
        if (!dir.exists() && !dir.mkdirs()) {
            return null;
        }
        File[] old = dir.listFiles();
        if (old != null) {
            for (File file : old) {
                if (file.isFile()) {
                    file.delete();
                }
            }
        }
        File target = new File(dir, "DocOmniBridge-" + info.versionCode + ".apk");
        if (!Probe.downloadUpdate(baseUrl, info, target)) {
            if (target.exists()) {
                target.delete();
            }
            return null;
        }
        return target;
    }

    static boolean canInstall(Context context) {
        return Build.VERSION.SDK_INT < 26
                || context.getPackageManager().canRequestPackageInstalls();
    }

    static void openInstallPermissionSettings(Context context) {
        if (Build.VERSION.SDK_INT < 26) {
            return;
        }
        try {
            Intent intent = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                    Uri.parse("package:" + context.getPackageName()));
            intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            context.startActivity(intent);
        } catch (Exception ignored) {
            // The user can still grant the permission from Android settings.
        }
    }

    static void savePending(Context context, File apk, int versionCode) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .putString(KEY_PENDING_PATH, apk.getAbsolutePath())
                .putInt(KEY_PENDING_VERSION, versionCode)
                .apply();
    }

    /**
     * Returns the downloaded APK saved before the user was sent to the
     * "install unknown apps" screen, but only if it is still newer than the
     * installed version. Stale entries are discarded.
     */
    static File pendingIfNewer(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        String path = prefs.getString(KEY_PENDING_PATH, null);
        if (path == null) {
            return null;
        }
        int version = prefs.getInt(KEY_PENDING_VERSION, 0);
        int current = currentVersionCode(context);
        File apk = new File(path);
        if (version <= current || !apk.isFile()) {
            clearPending(context);
            return null;
        }
        return apk;
    }

    static void clearPending(Context context) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
                .remove(KEY_PENDING_PATH)
                .remove(KEY_PENDING_VERSION)
                .apply();
    }
}
