package com.docomni.bridge;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.app.PendingIntent;
import android.content.ActivityNotFoundException;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.SharedPreferences;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.widget.Toast;

import java.io.File;
import java.io.FileInputStream;
import java.io.InputStream;
import java.io.OutputStream;

public class BridgeActivity extends Activity {
    private static final String LAN_URL = Probe.LAN_URL;
    private static final String TAILNET_URL = Probe.TAILNET_URL;
    private static final String TAILSCALE_PACKAGE = "com.tailscale.ipn";

    private boolean awaitingTailscale = false;
    private boolean awaitingInstallPermission = false;
    private boolean checking = false;
    private boolean installReceiverRegistered = false;

    private final BroadcastReceiver installStatusReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS,
                    PackageInstaller.STATUS_FAILURE);
            if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
                Intent confirm;
                if (Build.VERSION.SDK_INT >= 33) {
                    confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class);
                } else {
                    confirm = intent.getParcelableExtra(Intent.EXTRA_INTENT);
                }
                if (confirm != null) {
                    confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                    try {
                        startActivity(confirm);
                    } catch (ActivityNotFoundException e) {
                        Toast.makeText(getApplicationContext(),
                                "Tidak dapat membuka layar pemasangan.", Toast.LENGTH_LONG).show();
                    }
                }
            } else if (status == PackageInstaller.STATUS_SUCCESS) {
                AppUpdater.clearPending(BridgeActivity.this);
                Toast.makeText(getApplicationContext(),
                        "DocOmni berhasil diperbarui.", Toast.LENGTH_LONG).show();
            } else {
                String detail = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);
                String message = "Pembaruan gagal dipasang";
                if (detail != null && !detail.trim().isEmpty()) {
                    message += ": " + detail;
                }
                Toast.makeText(getApplicationContext(), message, Toast.LENGTH_LONG).show();
            }
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        registerInstallReceiver();
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1002);
        }
        if (savedInstanceState == null) {
            String action = getIntent() == null ? null : getIntent().getAction();
            if (AppUpdater.ACTION_CHECK_UPDATE.equals(action)) {
                runManualUpdateCheck();
            } else {
                resumeMonitoringState();
                checkLan();
            }
        }
    }

    @Override
    protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent);
        setIntent(intent);
        if (intent != null && AppUpdater.ACTION_CHECK_UPDATE.equals(intent.getAction())) {
            runManualUpdateCheck();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (awaitingTailscale) {
            awaitingTailscale = false;
            checkTailnet();
        }
        if (awaitingInstallPermission) {
            awaitingInstallPermission = false;
            if (AppUpdater.canInstall(this)) {
                maybeInstallPending();
            } else {
                Toast.makeText(this,
                        "Izin pemasangan belum diberikan. Ketuk Perbarui lagi untuk mencoba.",
                        Toast.LENGTH_LONG).show();
            }
        } else {
            maybeInstallPending();
        }
    }

    @Override
    protected void onDestroy() {
        if (installReceiverRegistered) {
            try {
                unregisterReceiver(installStatusReceiver);
            } catch (Exception ignored) {
                // Already unregistered.
            }
            installReceiverRegistered = false;
        }
        super.onDestroy();
    }

    private void registerInstallReceiver() {
        IntentFilter filter = new IntentFilter(AppUpdater.ACTION_INSTALL_STATUS);
        if (Build.VERSION.SDK_INT >= 33) {
            registerReceiver(installStatusReceiver, filter, Context.RECEIVER_NOT_EXPORTED);
        } else {
            registerReceiver(installStatusReceiver, filter);
        }
        installReceiverRegistered = true;
    }

    private void resumeMonitoringState() {
        SharedPreferences prefs = getSharedPreferences(
                DocOmniMonitorJobService.PREFS, MODE_PRIVATE);
        if (!prefs.getBoolean(DocOmniMonitorJobService.KEY_MONITORING, false)) {
            return;
        }
        new Thread(() -> {
            boolean lanAvailable = Probe.isHealthy(LAN_URL);
            if (lanAvailable) {
                runOnUiThread(() -> DocOmniMonitorJobService.cancel(this));
            }
        }, "docomni-resume").start();
    }

    private void checkLan() {
        runProbe(LAN_URL, this::checkTailnet, true);
    }

    private void checkTailnet() {
        runProbe(TAILNET_URL, this::showTailscaleDialog, true);
    }

    private Runnable failureFor(String baseUrl) {
        return TAILNET_URL.equals(baseUrl) ? this::showTailscaleDialog : this::checkTailnet;
    }

    /**
     * Obtains a bridge token for baseUrl. When offerUpdate is true the
     * release manifest is checked on the same server first; if a newer APK is
     * published the user is offered the update before DocOmni opens.
     */
    private void runProbe(String baseUrl, Runnable onFailure, boolean offerUpdate) {
        if (checking) {
            return;
        }
        checking = true;
        new Thread(() -> {
            final String token = Probe.obtainToken(baseUrl);
            if (token == null) {
                runOnUiThread(() -> {
                    checking = false;
                    onFailure.run();
                });
                return;
            }
            if (offerUpdate) {
                final int current = AppUpdater.currentVersionCode(this);
                final Probe.UpdateInfo info = Probe.fetchUpdateInfo(baseUrl);
                if (info != null && info.versionCode > current) {
                    runOnUiThread(() -> {
                        checking = false;
                        showUpdateDialog(baseUrl, info);
                    });
                    return;
                }
            }
            runOnUiThread(() -> {
                checking = false;
                openDocOmni(baseUrl, token);
            });
        }, "docomni-probe").start();
    }

    private void runManualUpdateCheck() {
        if (checking) {
            return;
        }
        checking = true;
        new Thread(() -> {
            final AppUpdater.Found found = AppUpdater.findUpdate(this);
            runOnUiThread(() -> {
                checking = false;
                if (found != null) {
                    showUpdateDialog(found.baseUrl, found.info);
                } else {
                    Toast.makeText(this, "DocOmni sudah versi terbaru.", Toast.LENGTH_SHORT).show();
                    finish();
                }
            });
        }, "docomni-update-check").start();
    }

    private void showUpdateDialog(String baseUrl, Probe.UpdateInfo info) {
        String notes = info.notes == null ? "" : info.notes.trim();
        StringBuilder message = new StringBuilder();
        message.append("Versi ").append(info.versionName).append(" sudah tersedia");
        if (!notes.isEmpty()) {
            message.append(".\n\n").append(notes);
        }
        message.append("\n\nPerbarui sekarang? DocOmni akan mengunduh APK dari server, "
                + "memverifikasinya, lalu meminta konfirmasi pemasangan.");

        new AlertDialog.Builder(this)
                .setTitle("Pembaruan DocOmni")
                .setMessage(message.toString())
                .setPositiveButton("Perbarui", (dialog, which) -> startUpdate(baseUrl, info))
                .setNegativeButton("Nanti", (dialog, which) -> {
                    Runnable onFailure = failureFor(baseUrl);
                    runProbe(baseUrl, onFailure, false);
                })
                .setCancelable(true)
                .setOnCancelListener(dialog -> finish())
                .show();
    }

    private void startUpdate(String baseUrl, Probe.UpdateInfo info) {
        AlertDialog progress = new AlertDialog.Builder(this)
                .setTitle("Mengunduh pembaruan")
                .setMessage("Mengunduh DocOmni v" + info.versionName + "…")
                .setCancelable(false)
                .create();
        progress.show();
        new Thread(() -> {
            final File apk = AppUpdater.download(this, baseUrl, info);
            runOnUiThread(() -> {
                if (isFinishing() || isDestroyed()) {
                    return;
                }
                progress.dismiss();
                if (apk == null) {
                    showUpdateError(baseUrl, info);
                } else {
                    installDownloadedApk(apk, info.versionCode);
                }
            });
        }, "docomni-update-download").start();
    }

    private void showUpdateError(String baseUrl, Probe.UpdateInfo info) {
        new AlertDialog.Builder(this)
                .setTitle("Pembaruan gagal")
                .setMessage("Gagal mengunduh atau memverifikasi berkas pembaruan. "
                        + "Pastikan DocOmni masih berjalan, lalu coba lagi.")
                .setPositiveButton("Coba lagi", (dialog, which) -> startUpdate(baseUrl, info))
                .setNegativeButton("Batal", (dialog, which) -> finish())
                .setCancelable(true)
                .setOnCancelListener(dialog -> finish())
                .show();
    }

    private void installDownloadedApk(File apk, int versionCode) {
        if (!AppUpdater.canInstall(this)) {
            AppUpdater.savePending(this, apk, versionCode);
            awaitingInstallPermission = true;
            Toast.makeText(this,
                    "Izinkan pemasangan dari DocOmni, lalu kembali ke aplikasi ini.",
                    Toast.LENGTH_LONG).show();
            AppUpdater.openInstallPermissionSettings(this);
            return;
        }
        installApk(apk);
    }

    private void maybeInstallPending() {
        if (!AppUpdater.canInstall(this)) {
            return;
        }
        File pending = AppUpdater.pendingIfNewer(this);
        if (pending != null) {
            installApk(pending);
        }
    }

    /**
     * Installs the verified APK through PackageInstaller. Android shows its
     * own confirmation screen (user taps "Install"); the result arrives at
     * installStatusReceiver.
     */
    private void installApk(File apk) {
        try {
            PackageInstaller installer = getPackageManager().getPackageInstaller();
            PackageInstaller.SessionParams params =
                    new PackageInstaller.SessionParams(PackageInstaller.SessionParams.MODE_FULL_INSTALL);
            params.setSize(apk.length());
            int sessionId = installer.createSession(params);
            try (PackageInstaller.Session session = installer.openSession(sessionId)) {
                try (InputStream in = new FileInputStream(apk);
                     OutputStream out = session.openWrite("base.apk", 0, apk.length())) {
                    byte[] buffer = new byte[64 * 1024];
                    int read;
                    while ((read = in.read(buffer)) > 0) {
                        out.write(buffer, 0, read);
                    }
                    out.flush();
                    session.fsync(out);
                }
                Intent statusIntent = new Intent(AppUpdater.ACTION_INSTALL_STATUS)
                        .setPackage(getPackageName());
                int flags = PendingIntent.FLAG_UPDATE_CURRENT;
                if (Build.VERSION.SDK_INT >= 31) {
                    flags |= PendingIntent.FLAG_MUTABLE;
                }
                PendingIntent statusPendingIntent = PendingIntent.getBroadcast(
                        this, sessionId, statusIntent, flags);
                session.commit(statusPendingIntent.getIntentSender());
            }
            AppUpdater.clearPending(this);
        } catch (Exception e) {
            String detail = e.getMessage();
            Toast.makeText(this, "Gagal memulai pemasangan"
                    + (detail == null || detail.isEmpty() ? "." : ": " + detail),
                    Toast.LENGTH_LONG).show();
        }
    }

    private void showTailscaleDialog() {
        String message = "DocOmni tidak ditemukan atau kunci APK belum diterima. "
                + "Aktifkan Tailscale lalu buka kembali aplikasi ini.";

        new AlertDialog.Builder(this)
                .setTitle("Tailscale diperlukan")
                .setMessage(message)
                .setPositiveButton("Aktifkan Tailscale", (dialog, which) -> {
                    awaitingTailscale = true;
                    openTailscale();
                })
                .setNegativeButton("Batal", (dialog, which) -> finish())
                .setCancelable(true)
                .setOnCancelListener(dialog -> finish())
                .show();
    }

    private void openTailscale() {
        Intent launch = getPackageManager().getLaunchIntentForPackage(TAILSCALE_PACKAGE);
        if (launch != null && launch.resolveActivity(getPackageManager()) != null) {
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            try {
                startActivity(launch);
                Toast.makeText(this, "Membuka Tailscale…", Toast.LENGTH_SHORT).show();
                return;
            } catch (ActivityNotFoundException ignored) {
                // Fall through to the explicit launcher intent below.
            }
        }

        Intent explicitLaunch = new Intent(Intent.ACTION_MAIN)
                .setPackage(TAILSCALE_PACKAGE)
                .addCategory(Intent.CATEGORY_LAUNCHER)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        if (explicitLaunch.resolveActivity(getPackageManager()) != null) {
            try {
                startActivity(explicitLaunch);
                Toast.makeText(this, "Membuka Tailscale…", Toast.LENGTH_SHORT).show();
                return;
            } catch (ActivityNotFoundException ignored) {
                // Fall through to the store only after every launch path failed.
            }
        }

        Toast.makeText(this, "Tailscale belum terpasang. Membuka Play Store…", Toast.LENGTH_LONG).show();
        Intent market = new Intent(Intent.ACTION_VIEW, Uri.parse("market://details?id=" + TAILSCALE_PACKAGE));
        try {
            startActivity(market);
        } catch (ActivityNotFoundException e) {
            startActivity(new Intent(Intent.ACTION_VIEW,
                    Uri.parse("https://play.google.com/store/apps/details?id=" + TAILSCALE_PACKAGE)));
        }
    }

    private void openDocOmni(String baseUrl, String token) {
        if (TAILNET_URL.equals(baseUrl)) {
            DocOmniMonitorJobService.schedule(this);
        } else {
            DocOmniMonitorJobService.cancel(this);
        }

        String url = baseUrl + "/api/bridge/consume?token=" + Uri.encode(token);
        Intent intent = new Intent(Intent.ACTION_VIEW, Uri.parse(url));
        intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        try {
            startActivity(intent);
        } catch (ActivityNotFoundException e) {
            Toast.makeText(this, "Tidak ada browser untuk membuka DocOmni", Toast.LENGTH_LONG).show();
        }
        finish();
    }
}
