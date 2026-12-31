package com.docomni.bridge;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;

import java.io.File;
import java.util.ArrayList;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

/**
 * Short-lived foreground service that uploads shared content to DocOmni.
 * A foreground notification is used so Android keeps the upload alive while
 * the user returns to the gallery or another app.
 */
public class ShareUploadService extends Service {
    static final String ACTION_UPLOAD = "com.docomni.bridge.action.UPLOAD_SHARE";
    static final String EXTRA_PATHS = "paths";
    static final String EXTRA_NAMES = "names";
    static final String EXTRA_MIMES = "mimes";
    static final String EXTRA_SOURCE = "source";
    static final String EXTRA_OCR_MODE = "ocrMode";

    private static final String CHANNEL_ID = "docomni_share";
    private static final int NOTIFICATION_ID = 2001;

    private final ExecutorService executor = Executors.newSingleThreadExecutor();

    @Override
    public void onCreate() {
        super.onCreate();
        createChannel();
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || !ACTION_UPLOAD.equals(intent.getAction())) {
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        ArrayList<String> paths = intent.getStringArrayListExtra(EXTRA_PATHS);
        ArrayList<String> names = intent.getStringArrayListExtra(EXTRA_NAMES);
        ArrayList<String> mimes = intent.getStringArrayListExtra(EXTRA_MIMES);
        String source = intent.getStringExtra(EXTRA_SOURCE);
        String ocrMode = "deep".equalsIgnoreCase(intent.getStringExtra(EXTRA_OCR_MODE))
                ? "deep" : "fast";
        if (paths == null || paths.isEmpty()) {
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        String modeLabel = "deep".equals(ocrMode) ? "Deep" : "Cepat";
        startInForeground(buildNotification(
                "Menyiapkan berkas",
                "DocOmni (" + modeLabel + ") sedang menyiapkan konten yang dibagikan.",
                true, false, null));
        executor.execute(() -> process(paths, names, mimes, source, ocrMode, startId));
        return START_NOT_STICKY;
    }

    @Override
    public void onDestroy() {
        executor.shutdownNow();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    private void process(ArrayList<String> paths, ArrayList<String> names,
                         ArrayList<String> mimes, String source, String ocrMode, int startId) {
        StringBuilder combined = new StringBuilder();
        StringBuilder errors = new StringBuilder();
        int successCount = 0;
        Probe.Session session = null;
        String modeLabel = "deep".equals(ocrMode) ? "Deep" : "Cepat";
        try {
            for (int i = 0; i < paths.size(); i++) {
                File file = new File(paths.get(i));
                String name = names != null && i < names.size() ? names.get(i) : file.getName();
                String mime = mimes != null && i < mimes.size() ? mimes.get(i) : "application/octet-stream";
                notifyProgress("Memproses (" + modeLabel + ") " + (i + 1) + " dari " + paths.size(), name);

                if (session == null) {
                    session = openAnySession();
                    if (session == null) {
                        errors.append("DocOmni tidak ditemukan di LAN maupun Tailscale. ")
                                .append("Aktifkan Tailscale lalu coba lagi.\n");
                        break;
                    }
                    updateMonitoring(session);
                }

                Probe.UploadResult result = Probe.uploadExtraction(session, file, name, mime, ocrMode);
                if (!result.success && (result.httpCode == 0 || result.httpCode == 401
                        || result.httpCode == 403)) {
                    Probe.Session retrySession = openAnySession();
                    if (retrySession != null) {
                        session = retrySession;
                        updateMonitoring(session);
                        result = Probe.uploadExtraction(session, file, name, mime, ocrMode);
                    }
                }

                if (result.success) {
                    successCount++;
                    if (paths.size() > 1) {
                        combined.append("=== ").append(name).append(" ===\n");
                    }
                    combined.append(result.text).append("\n\n");
                    if (result.warnings != null && !result.warnings.isEmpty()) {
                        combined.append("Catatan: ").append(result.warnings).append("\n\n");
                    }
                } else {
                    errors.append(name).append(": ").append(result.error).append('\n');
                }

                file.delete();
                File parent = file.getParentFile();
                if (parent != null) {
                    parent.delete();
                }
            }
        } catch (Exception e) {
            errors.append("Kesalahan: ")
                    .append(e.getMessage() == null ? e.getClass().getSimpleName() : e.getMessage());
        }

        boolean ok = successCount > 0;
        String text = combined.toString().trim();
        String error = errors.toString().trim();
        String title = ok
                ? ("Hasil DocOmni" + ("deep".equals(ocrMode) ? " (Deep)" : ""))
                : "Gagal memproses";
        ShareStore.save(this, ok, title, text, error);

        if (ok && error.isEmpty()) {
            notifyFinished("Selesai - ketuk untuk melihat hasil", false, modeLabel);
        } else if (ok) {
            notifyFinished("Selesai sebagian - ketuk untuk detail", false, modeLabel);
        } else {
            notifyFinished("Gagal memproses - ketuk untuk detail", true, modeLabel);
        }
        if (session != null) {
            AppUpdater.checkAndNotify(this, session.baseUrl);
        }
        stopForeground(STOP_FOREGROUND_DETACH);
        stopSelf(startId);
    }

    private Probe.Session openAnySession() {
        if (Probe.isHealthy(Probe.LAN_URL, 2000)) {
            Probe.Session session = Probe.openSession(Probe.LAN_URL);
            if (session != null) {
                return session;
            }
        }
        if (Probe.isHealthy(Probe.TAILNET_URL, 3000)) {
            Probe.Session session = Probe.openSession(Probe.TAILNET_URL);
            if (session != null) {
                return session;
            }
        }
        return null;
    }

    private void updateMonitoring(Probe.Session session) {
        if (Probe.TAILNET_URL.equals(session.baseUrl)) {
            DocOmniMonitorJobService.schedule(this);
        } else {
            DocOmniMonitorJobService.cancel(this);
        }
    }

    private void notifyProgress(String title, String text) {
        NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (manager != null) {
            manager.notify(NOTIFICATION_ID, buildNotification(title, text, true, false, null));
        }
    }

    private void notifyFinished(String text, boolean failure, String modeLabel) {
        NotificationManager manager = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (manager == null) {
            return;
        }
        Notification notification = buildNotification(
                "DocOmni " + modeLabel + (failure ? " gagal memproses" : " selesai"),
                text, false, failure, text);
        manager.notify(NOTIFICATION_ID, notification);
    }

    private Notification buildNotification(String title, String text,
                                           boolean ongoing, boolean failure,
                                           String bigText) {
        Intent openResult = new Intent(this, ShareResultActivity.class)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent contentIntent = PendingIntent.getActivity(
                this, 0, openResult,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL_ID)
                : new Notification.Builder(this);
        builder.setSmallIcon(R.drawable.ic_stat_doc)
                .setContentTitle(title)
                .setContentText(text)
                .setContentIntent(contentIntent)
                .setOngoing(ongoing)
                .setOnlyAlertOnce(true)
                .setAutoCancel(!ongoing);
        if (bigText != null && !bigText.isEmpty()) {
            builder.setStyle(new Notification.BigTextStyle().bigText(bigText));
        }
        if (ongoing) {
            builder.setProgress(0, 0, true);
        } else {
            builder.setProgress(0, 0, false);
        }
        if (failure) {
            Intent openBridge = new Intent(this, BridgeActivity.class)
                    .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            PendingIntent bridgeIntent = PendingIntent.getActivity(
                    this, 1, openBridge,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            builder.addAction(R.drawable.ic_stat_doc, "Buka DocOmni", bridgeIntent);
        }
        return builder.build();
    }

    private void startInForeground(Notification notification) {
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIFICATION_ID, notification,
                    ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(NOTIFICATION_ID, notification);
        }
    }

    private void createChannel() {
        if (Build.VERSION.SDK_INT < 26) {
            return;
        }
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (manager == null) {
            return;
        }
        NotificationChannel channel = new NotificationChannel(
                CHANNEL_ID, getString(R.string.share_channel_name),
                NotificationManager.IMPORTANCE_LOW);
        channel.setDescription(getString(R.string.share_channel_desc));
        manager.createNotificationChannel(channel);
    }
}
