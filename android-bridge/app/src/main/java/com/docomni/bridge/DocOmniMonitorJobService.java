package com.docomni.bridge;

import android.app.job.JobInfo;
import android.app.job.JobParameters;
import android.app.job.JobScheduler;
import android.app.job.JobService;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.ConnectivityManager;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Handler;
import android.os.Looper;
import android.util.Log;

public class DocOmniMonitorJobService extends JobService {
    static final int JOB_ID = 1001;
    static final String PREFS = "docomni";
    static final String KEY_MONITORING = "monitoring";
    static final String KEY_FAILURES = "failures";

    private static final String TAG = "DocOmniBridge";
    private static final String TAILNET_URL = Probe.TAILNET_URL;
    private static final String TAILSCALE_PACKAGE = "com.tailscale.ipn";
    private static final String ACTION_TOGGLE_VPN = "com.tailscale.ipn.TOGGLE_VPN";
    private static final int MAX_FAILURES = 2;
    private static final long PERIOD_MS = 15 * 60 * 1000L;

    private volatile boolean cancelled = false;

    static void schedule(Context context) {
        JobScheduler scheduler = (JobScheduler) context.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        if (scheduler == null) {
            return;
        }
        JobInfo job = new JobInfo.Builder(JOB_ID,
                new ComponentName(context, DocOmniMonitorJobService.class))
                .setPeriodic(PERIOD_MS)
                .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
                .setPersisted(false)
                .build();
        scheduler.cancel(JOB_ID);
        scheduler.schedule(job);
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(KEY_MONITORING, true)
                .putInt(KEY_FAILURES, 0)
                .apply();
    }

    static void cancel(Context context) {
        JobScheduler scheduler = (JobScheduler) context.getSystemService(Context.JOB_SCHEDULER_SERVICE);
        if (scheduler != null) {
            scheduler.cancel(JOB_ID);
        }
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(KEY_MONITORING, false)
                .putInt(KEY_FAILURES, 0)
                .apply();
    }

    @Override
    public boolean onStartJob(JobParameters params) {
        cancelled = false;
        SharedPreferences prefs = getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        if (!prefs.getBoolean(KEY_MONITORING, false)) {
            finish(params);
            return false;
        }

        new Thread(() -> {
            boolean healthy = Probe.isHealthy(TAILNET_URL);
            if (cancelled) {
                return;
            }
            int failures = healthy ? 0 : prefs.getInt(KEY_FAILURES, 0) + 1;
            boolean shouldStop = failures >= MAX_FAILURES;
            prefs.edit().putInt(KEY_FAILURES, failures).apply();

            if (shouldStop) {
                Log.d(TAG, "DocOmni tidak merespons " + failures + "x; memutus Tailscale");
                tryDisconnectTailscaleIfActive();
                cancel(this);
            } else if (!healthy) {
                Log.d(TAG, "DocOmni belum merespons; percobaan " + failures + " dari " + MAX_FAILURES);
            } else {
                AppUpdater.checkAndNotify(this, TAILNET_URL);
            }
            finish(params);
        }, "docomni-monitor").start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        cancelled = true;
        return false;
    }

    private void finish(JobParameters params) {
        new Handler(Looper.getMainLooper()).post(() -> jobFinished(params, false));
    }

    private void tryDisconnectTailscaleIfActive() {
        try {
            ConnectivityManager manager =
                    (ConnectivityManager) getSystemService(Context.CONNECTIVITY_SERVICE);
            if (manager == null) {
                return;
            }
            Network network = manager.getActiveNetwork();
            NetworkCapabilities capabilities = manager.getNetworkCapabilities(network);
            boolean vpnActive = capabilities != null
                    && capabilities.hasTransport(NetworkCapabilities.TRANSPORT_VPN);
            if (!vpnActive) {
                Log.d(TAG, "Tidak ada VPN aktif; tidak ada yang diputus");
                return;
            }
            Intent toggle = new Intent(ACTION_TOGGLE_VPN).setPackage(TAILSCALE_PACKAGE);
            sendBroadcast(toggle);
            Log.d(TAG, "Broadcast TOGGLE_VPN dikirim ke Tailscale");
        } catch (Exception e) {
            Log.d(TAG, "Gagal memutus Tailscale: " + e.getMessage());
        }
    }
}
