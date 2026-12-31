package com.docomni.bridge;

import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.os.Bundle;
import android.widget.Button;
import android.widget.TextView;
import android.widget.Toast;

import java.text.DateFormat;
import java.util.Date;
import java.util.Locale;

/**
 * Minimal result screen opened from the share upload notification. It is not
 * a general app UI; it only shows the last extraction result and offers copy
 * or return to the bridge.
 */
public class ShareResultActivity extends Activity {
    private TextView resultText;
    private String currentText = "";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setContentView(R.layout.activity_share_result);

        TextView title = findViewById(R.id.share_result_title);
        TextView status = findViewById(R.id.share_result_status);
        resultText = findViewById(R.id.share_result_text);
        Button copyButton = findViewById(R.id.share_copy_button);
        Button openButton = findViewById(R.id.share_open_button);

        ShareStore.Result result = ShareStore.load(this);
        if (result == null) {
            title.setText("Hasil DocOmni");
            status.setText("Belum ada konten yang diproses.");
            resultText.setText("Bagikan foto atau berkas ke DocOmni dari aplikasi lain.");
        } else {
            title.setText(result.title);
            String when = DateFormat.getDateTimeInstance(
                    DateFormat.MEDIUM, DateFormat.SHORT, new Locale("id", "ID"))
                    .format(new Date(result.timestamp));
            status.setText((result.success ? "Selesai diproses " : "Gagal diproses ") + when);

            StringBuilder body = new StringBuilder();
            if (result.text != null && !result.text.isEmpty()) {
                body.append(result.text);
                currentText = result.text;
            }
            if (result.error != null && !result.error.isEmpty()) {
                if (body.length() > 0) {
                    body.append("\n\n");
                }
                body.append("Catatan / kesalahan:\n").append(result.error);
            }
            resultText.setText(body.length() == 0 ? "(Tidak ada teks.)" : body.toString());
        }

        copyButton.setOnClickListener(v -> copyResult());
        openButton.setOnClickListener(v -> startActivity(new Intent(this, BridgeActivity.class)));
    }

    private void copyResult() {
        if (currentText == null || currentText.isEmpty()) {
            Toast.makeText(this, "Tidak ada teks untuk disalin.", Toast.LENGTH_SHORT).show();
            return;
        }
        ClipboardManager clipboard =
                (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
        if (clipboard != null) {
            clipboard.setPrimaryClip(ClipData.newPlainText("DocOmni", currentText));
            Toast.makeText(this, "Teks disalin.", Toast.LENGTH_SHORT).show();
        }
    }
}
