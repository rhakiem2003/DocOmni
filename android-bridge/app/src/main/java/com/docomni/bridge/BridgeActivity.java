package com.docomni.bridge;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Bundle;
import android.widget.Toast;

public class BridgeActivity extends Activity {
    private static final String LAN_URL = "http://192.168.0.103:3000";
    private static final String TAILNET_URL = "http://100.90.88.36:3000";
    private static final String TAILSCALE_PACKAGE = "com.tailscale.ipn";

    private boolean awaitingTailscale = false;
    private boolean checking = false;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (savedInstanceState == null) {
            resumeMonitoringState();
            checkLan();
        }
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (awaitingTailscale) {
            awaitingTailscale = false;
            checkTailnet();
        }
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
        runProbe(LAN_URL, this::checkTailnet);
    }

    private void checkTailnet() {
        runProbe(TAILNET_URL, this::showTailscaleDialog);
    }

    private void runProbe(String baseUrl, Runnable onFailure) {
        if (checking) {
            return;
        }
        checking = true;
        new Thread(() -> {
            final String token = Probe.obtainToken(baseUrl);
            runOnUiThread(() -> {
                checking = false;
                if (token != null) {
                    openDocOmni(baseUrl, token);
                } else {
                    onFailure.run();
                }
            });
        }, "docomni-probe").start();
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
        if (launch != null) {
            launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
            startActivity(launch);
            Toast.makeText(this, "Membuka Tailscale…", Toast.LENGTH_SHORT).show();
            return;
        }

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
