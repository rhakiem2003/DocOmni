package com.docomni.bridge;

import android.app.Activity;
import android.content.ClipData;
import android.content.Intent;
import android.database.Cursor;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.OpenableColumns;
import android.webkit.MimeTypeMap;
import android.widget.Toast;

import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;

/**
 * Share-sheet entry point. It receives ACTION_SEND / ACTION_SEND_MULTIPLE,
 * copies the granted content URIs into app cache while the URI permission is
 * valid, then hands the cached files to ShareUploadService.
 */
public class ShareActivity extends Activity {
    private static final int MAX_FILES = 10;
    private static final long MAX_FILE_BYTES = 20L * 1024 * 1024;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        if (savedInstanceState != null) {
            finish();
            return;
        }
        Intent intent = getIntent();
        String action = intent == null ? null : intent.getAction();
        if (!Intent.ACTION_SEND.equals(action) && !Intent.ACTION_SEND_MULTIPLE.equals(action)) {
            finish();
            return;
        }
        new Thread(() -> prepareShare(intent), "docomni-share-prepare").start();
    }

    /**
     * Overridden by ShareDeepActivity to request the Deep OCR pipeline.
     */
    protected String requestedOcrMode(Intent intent) {
        return "fast";
    }

    private void prepareShare(Intent intent) {
        try {
            String intentType = intent.getType();
            String ocrMode = "deep".equalsIgnoreCase(requestedOcrMode(intent)) ? "deep" : "fast";
            List<Uri> uris = collectUris(intent);
            if (uris.isEmpty()) {
                String text = intent.getStringExtra(Intent.EXTRA_TEXT);
                if (text != null && !text.trim().isEmpty()) {
                    File dir = new File(getCacheDir(), "share_in/" + System.currentTimeMillis());
                    if (!dir.exists() && !dir.mkdirs()) {
                        toastAndFinish("Tidak dapat menyiapkan penyimpanan sementara.");
                        return;
                    }
                    File out = new File(dir, "shared_text.txt");
                    try (OutputStream stream = new FileOutputStream(out)) {
                        stream.write(text.getBytes(StandardCharsets.UTF_8));
                    }
                    startUpload(
                            new ArrayList<>(Collections.singletonList(out.getAbsolutePath())),
                            new ArrayList<>(Collections.singletonList("shared_text.txt")),
                            new ArrayList<>(Collections.singletonList("text/plain")),
                            "teks",
                            ocrMode);
                    return;
                }
                toastAndFinish("Tidak ada gambar atau berkas untuk dibagikan.");
                return;
            }

            if (uris.size() > MAX_FILES) {
                uris = new ArrayList<>(uris.subList(0, MAX_FILES));
                toast("Maksimal 10 berkas; sisanya diabaikan.");
            }

            File dir = new File(getCacheDir(), "share_in/" + System.currentTimeMillis());
            if (!dir.exists() && !dir.mkdirs()) {
                toastAndFinish("Tidak dapat menyiapkan penyimpanan sementara.");
                return;
            }

            ArrayList<String> paths = new ArrayList<>();
            ArrayList<String> names = new ArrayList<>();
            ArrayList<String> mimes = new ArrayList<>();
            int skipped = 0;
            for (int index = 0; index < uris.size(); index++) {
                Uri uri = uris.get(index);
                String mime = resolveMime(uri, intentType);
                if (!isSupportedMime(mime)) {
                    skipped++;
                    continue;
                }
                String displayName = resolveDisplayName(uri, index + 1, mime);
                File target = new File(dir, (index + 1) + "_" + sanitizeName(displayName));
                try {
                    copyUriToFile(uri, target);
                    if (target.length() <= 0) {
                        target.delete();
                        skipped++;
                        continue;
                    }
                    if (target.length() > MAX_FILE_BYTES) {
                        target.delete();
                        skipped++;
                        continue;
                    }
                    paths.add(target.getAbsolutePath());
                    names.add(displayName);
                    mimes.add(mime);
                } catch (Exception e) {
                    target.delete();
                    skipped++;
                }
            }

            if (paths.isEmpty()) {
                toastAndFinish("Konten tidak didukung, kosong, atau melebihi 20 MB.");
                return;
            }
            if (skipped > 0) {
                toast(skipped + " berkas dilewati (tidak didukung/kosong/terlalu besar).");
            }
            startUpload(paths, names, mimes, intentType == null ? "berkas" : intentType, ocrMode);
        } catch (Exception e) {
            toastAndFinish("Gagal membaca konten: " + e.getMessage());
        }
    }

    private void startUpload(ArrayList<String> paths, ArrayList<String> names,
                             ArrayList<String> mimes, String source, String ocrMode) {
        Intent service = new Intent(this, ShareUploadService.class)
                .setAction(ShareUploadService.ACTION_UPLOAD)
                .putStringArrayListExtra(ShareUploadService.EXTRA_PATHS, paths)
                .putStringArrayListExtra(ShareUploadService.EXTRA_NAMES, names)
                .putStringArrayListExtra(ShareUploadService.EXTRA_MIMES, mimes)
                .putExtra(ShareUploadService.EXTRA_SOURCE, source)
                .putExtra(ShareUploadService.EXTRA_OCR_MODE, ocrMode);
        if (Build.VERSION.SDK_INT >= 26) {
            startForegroundService(service);
        } else {
            startService(service);
        }
        toastAndFinish("deep".equals(ocrMode)
                ? "Mengirim ke DocOmni (Deep)..."
                : "Mengirim ke DocOmni...");
    }

    private List<Uri> collectUris(Intent intent) {
        LinkedHashSet<Uri> unique = new LinkedHashSet<>();
        ClipData clipData = intent.getClipData();
        if (clipData != null) {
            for (int i = 0; i < clipData.getItemCount(); i++) {
                Uri uri = clipData.getItemAt(i).getUri();
                if (uri != null) {
                    unique.add(uri);
                }
            }
        }
        if (unique.isEmpty()) {
            if (Intent.ACTION_SEND_MULTIPLE.equals(intent.getAction())) {
                ArrayList<Uri> list;
                if (Build.VERSION.SDK_INT >= 33) {
                    list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri.class);
                } else {
                    list = intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM);
                }
                if (list != null) {
                    for (Uri uri : list) {
                        if (uri != null) {
                            unique.add(uri);
                        }
                    }
                }
            } else {
                Uri uri;
                if (Build.VERSION.SDK_INT >= 33) {
                    uri = intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri.class);
                } else {
                    uri = intent.getParcelableExtra(Intent.EXTRA_STREAM);
                }
                if (uri != null) {
                    unique.add(uri);
                }
            }
        }
        return new ArrayList<>(unique);
    }

    private String resolveMime(Uri uri, String intentType) {
        String mime = null;
        try {
            mime = getContentResolver().getType(uri);
        } catch (Exception ignored) {
            // Fall through to the intent MIME type and extension.
        }
        if (isEmptyMime(mime)) {
            mime = intentType;
        }
        if (isEmptyMime(mime)) {
            String name = queryDisplayName(uri);
            String extension = extensionOf(name);
            if (!extension.isEmpty()) {
                mime = MimeTypeMap.getSingleton().getMimeTypeFromExtension(extension);
            }
        }
        if (isEmptyMime(mime)) {
            mime = "application/octet-stream";
        }
        return mime;
    }

    private static boolean isEmptyMime(String mime) {
        return mime == null || mime.trim().isEmpty() || "*/*".equals(mime.trim());
    }

    private static boolean isSupportedMime(String mime) {
        return mime.startsWith("image/")
                || mime.startsWith("application/")
                || mime.startsWith("text/");
    }

    private String resolveDisplayName(Uri uri, int index, String mime) {
        String name = queryDisplayName(uri);
        if (name == null || name.trim().isEmpty()) {
            String extension = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime);
            name = "shared_" + index + (extension == null || extension.isEmpty() ? "" : "." + extension);
        }
        if (extensionOf(name).isEmpty()) {
            String extension = MimeTypeMap.getSingleton().getExtensionFromMimeType(mime);
            if (extension != null && !extension.isEmpty()) {
                name = name + "." + extension;
            }
        }
        return name;
    }

    private String queryDisplayName(Uri uri) {
        Cursor cursor = null;
        try {
            cursor = getContentResolver().query(uri,
                    new String[]{OpenableColumns.DISPLAY_NAME}, null, null, null);
            if (cursor != null && cursor.moveToFirst()) {
                int column = cursor.getColumnIndex(OpenableColumns.DISPLAY_NAME);
                if (column >= 0) {
                    return cursor.getString(column);
                }
            }
        } catch (Exception ignored) {
            // Some providers do not expose DISPLAY_NAME.
        } finally {
            if (cursor != null) {
                cursor.close();
            }
        }
        return null;
    }

    private static String extensionOf(String name) {
        if (name == null) {
            return "";
        }
        int dot = name.lastIndexOf('.');
        if (dot < 0 || dot == name.length() - 1) {
            return "";
        }
        return name.substring(dot + 1).toLowerCase(Locale.ROOT);
    }

    private static String sanitizeName(String name) {
        String value = name == null ? "" : name.trim();
        value = value.replace('\\', '_').replace('/', '_')
                .replace('"', '_').replace('\r', '_').replace('\n', '_');
        if (value.isEmpty()) {
            value = "shared_file";
        }
        if (value.length() > 100) {
            value = value.substring(value.length() - 100);
        }
        return value;
    }

    private void copyUriToFile(Uri uri, File target) throws Exception {
        try (InputStream in = getContentResolver().openInputStream(uri)) {
            if (in == null) {
                throw new IllegalStateException("URI tidak dapat dibuka");
            }
            try (OutputStream out = new FileOutputStream(target)) {
                byte[] buffer = new byte[64 * 1024];
                int read;
                while ((read = in.read(buffer)) > 0) {
                    out.write(buffer, 0, read);
                }
            }
        }
    }

    private void toast(String message) {
        runOnUiThread(() -> Toast.makeText(getApplicationContext(), message, Toast.LENGTH_SHORT).show());
    }

    private void toastAndFinish(String message) {
        runOnUiThread(() -> {
            Toast.makeText(getApplicationContext(), message, Toast.LENGTH_LONG).show();
            finish();
        });
    }
}
