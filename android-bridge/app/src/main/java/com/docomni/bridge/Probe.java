package com.docomni.bridge;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.net.URLEncoder;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public final class Probe {
    public static final String LAN_URL = "http://192.168.0.103:3000";
    public static final String TAILNET_URL = "http://100.90.88.36:3000";

    // Shared secret baked into the APK. The server only issues a session
    // cookie to a request that proves possession of this value.
    static final String BRIDGE_KEY = "efcdb56a8e9b0524cbc3fe25989e3d8b";
    private static final String KEY_HEADER = "X-DocOmni-Key";
    private static final int TIMEOUT_MS = 900;
    private static final int SESSION_TIMEOUT_MS = 3000;
    private static final int UPLOAD_CONNECT_TIMEOUT_MS = 4000;
    private static final int UPLOAD_READ_TIMEOUT_MS = 120000;
    private static final int DEEP_UPLOAD_READ_TIMEOUT_MS = 300000;
    private static final int UPDATE_CHECK_TIMEOUT_MS = 1500;
    private static final int DOWNLOAD_CONNECT_TIMEOUT_MS = 4000;
    private static final int DOWNLOAD_READ_TIMEOUT_MS = 30000;
    private static final long MAX_UPDATE_BYTES = 25L * 1024 * 1024;
    private static final int MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
    private static final long MAX_UPLOAD_BYTES = 20L * 1024 * 1024;
    private static final Pattern AUTHORIZED_OK =
            Pattern.compile("\"authorized\"\\s*:\\s*true");
    private static final Pattern TOKEN =
            Pattern.compile("\"token\"\\s*:\\s*\"([^\"]+)\"");
    private static final Pattern SHA256_HEX =
            Pattern.compile("^[a-fA-F0-9]{64}$");

    private Probe() {
    }

    public static final class Session {
        public final String baseUrl;
        final String cookie;

        Session(String baseUrl, String cookie) {
            this.baseUrl = baseUrl;
            this.cookie = cookie;
        }
    }

    public static final class UploadResult {
        public final boolean success;
        public final String text;
        public final String error;
        public final String warnings;
        public final int httpCode;

        UploadResult(boolean success, String text, String error, String warnings, int httpCode) {
            this.success = success;
            this.text = text;
            this.error = error;
            this.warnings = warnings;
            this.httpCode = httpCode;
        }
    }

    /**
     * Release metadata served by /api/app/version. The APK compares
     * versionCode with its own to decide whether an update is available.
     */
    public static final class UpdateInfo {
        public final int versionCode;
        public final String versionName;
        public final String sha256;
        public final long size;
        public final String notes;
        public final String url;

        UpdateInfo(int versionCode, String versionName, String sha256,
                   long size, String notes, String url) {
            this.versionCode = versionCode;
            this.versionName = versionName;
            this.sha256 = sha256;
            this.size = size;
            this.notes = notes;
            this.url = url;
        }
    }

    /**
     * Fetches the latest published APK metadata. Returns null when the server
     * is unreachable or has no published release.
     */
    public static UpdateInfo fetchUpdateInfo(String baseUrl) {
        String body = get(baseUrl, "/api/app/version", UPDATE_CHECK_TIMEOUT_MS);
        if (body == null) {
            return null;
        }
        try {
            JSONObject json = new JSONObject(body);
            if (!json.optBoolean("success", false)) {
                return null;
            }
            int versionCode = json.optInt("versionCode", 0);
            String versionName = json.optString("versionName", "").trim();
            String sha256 = json.optString("sha256", "").trim().toLowerCase(Locale.ROOT);
            long size = json.optLong("size", 0);
            String notes = json.optString("notes", "");
            String url = json.optString("url", "/api/app/download").trim();
            if (versionCode <= 0 || versionName.isEmpty()) {
                return null;
            }
            if (!SHA256_HEX.matcher(sha256).matches()) {
                return null;
            }
            if (!url.startsWith("/api/app/download")) {
                return null;
            }
            return new UpdateInfo(versionCode, versionName, sha256, size, notes, url);
        } catch (Exception e) {
            return null;
        }
    }

    /**
     * Downloads the published APK and verifies its size and SHA-256 against
     * the metadata. The file is left in place only when verification passes.
     */
    public static boolean downloadUpdate(String baseUrl, UpdateInfo info, File target) {
        if (info == null || target == null) {
            return false;
        }
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(baseUrl + info.url).openConnection();
            connection.setRequestMethod("GET");
            connection.setRequestProperty(KEY_HEADER, BRIDGE_KEY);
            connection.setConnectTimeout(DOWNLOAD_CONNECT_TIMEOUT_MS);
            connection.setReadTimeout(DOWNLOAD_READ_TIMEOUT_MS);
            connection.setInstanceFollowRedirects(false);
            if (connection.getResponseCode() != HttpURLConnection.HTTP_OK) {
                return false;
            }
            long declared = connection.getContentLengthLong();
            if (declared > MAX_UPDATE_BYTES) {
                return false;
            }
            MessageDigest digest = MessageDigest.getInstance("SHA-256");
            long total = 0;
            byte[] buffer = new byte[64 * 1024];
            try (InputStream in = connection.getInputStream();
                 FileOutputStream out = new FileOutputStream(target)) {
                int read;
                while ((read = in.read(buffer)) > 0) {
                    total += read;
                    if (total > MAX_UPDATE_BYTES) {
                        throw new IOException("Berkas pembaruan terlalu besar");
                    }
                    digest.update(buffer, 0, read);
                    out.write(buffer, 0, read);
                }
            }
            if (info.size > 0 && total != info.size) {
                return false;
            }
            return toHex(digest.digest()).equalsIgnoreCase(info.sha256);
        } catch (Exception e) {
            return false;
        } finally {
            if (connection != null) {
                connection.disconnect();
            }
        }
    }

    private static String toHex(byte[] bytes) {
        StringBuilder builder = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) {
            builder.append(String.format(Locale.ROOT, "%02x", value));
        }
        return builder.toString();
    }

    public static boolean isHealthy(String baseUrl) {
        return isHealthy(baseUrl, TIMEOUT_MS);
    }

    public static boolean isHealthy(String baseUrl, int timeoutMs) {
        String body = get(baseUrl, "/api/client-check", timeoutMs);
        return body != null && AUTHORIZED_OK.matcher(body).find();
    }

    public static String obtainToken(String baseUrl) {
        String body = get(baseUrl, "/api/bridge/token", TIMEOUT_MS);
        if (body == null) {
            return null;
        }
        Matcher matcher = TOKEN.matcher(body);
        return matcher.find() ? matcher.group(1) : null;
    }

    /**
     * Exchanges the APK key for a one-time bridge token, redeems it, and
     * returns the resulting signed session cookie. The cookie is required by
     * every non-loopback DocOmni API, including the upload endpoint.
     */
    public static Session openSession(String baseUrl) {
        String token = obtainToken(baseUrl);
        if (token == null) {
            return null;
        }
        HttpURLConnection connection = null;
        try {
            String consumeUrl = baseUrl + "/api/bridge/consume?token="
                    + URLEncoder.encode(token, "UTF-8");
            connection = (HttpURLConnection) new URL(consumeUrl).openConnection();
            connection.setRequestMethod("GET");
            connection.setRequestProperty(KEY_HEADER, BRIDGE_KEY);
            connection.setConnectTimeout(SESSION_TIMEOUT_MS);
            connection.setReadTimeout(SESSION_TIMEOUT_MS);
            connection.setInstanceFollowRedirects(false);
            int code = connection.getResponseCode();
            if (code != HttpURLConnection.HTTP_OK && code != HttpURLConnection.HTTP_MOVED_TEMP) {
                return null;
            }
            String cookie = extractGrantCookie(connection);
            return cookie == null ? null : new Session(baseUrl, cookie);
        } catch (Exception e) {
            return null;
        } finally {
            if (connection != null) {
                connection.disconnect();
            }
        }
    }

    /**
     * Uploads one shared file to /api/extract using the existing DocOmni
     * session. Fast mode is the default so a shared photo does not trigger
     * the multi-second Deep pipeline unintentionally.
     */
    public static UploadResult uploadExtraction(Session session, File file,
                                                String filename, String mimeType) {
        return uploadExtraction(session, file, filename, mimeType, "fast");
    }

    /**
     * Same as above with an explicit OCR mode. Only "fast" and "deep" are
     * accepted; any other value falls back to "fast". Deep gets a longer read
     * timeout because the server runs Tesseract plus PaddleOCR.
     */
    public static UploadResult uploadExtraction(Session session, File file,
                                                String filename, String mimeType,
                                                String requestedOcrMode) {
        if (session == null || session.cookie == null) {
            return new UploadResult(false, "", "Sesi DocOmni tidak tersedia.", "", 0);
        }
        if (file == null || !file.isFile()) {
            return new UploadResult(false, "", "Berkas sementara tidak ditemukan.", "", 0);
        }
        if (file.length() <= 0) {
            return new UploadResult(false, "", "Berkas kosong.", "", 0);
        }
        if (file.length() > MAX_UPLOAD_BYTES) {
            return new UploadResult(false, "", "Berkas melebihi batas 20 MB.", "", 0);
        }

        String ocrMode = "deep".equalsIgnoreCase(requestedOcrMode) ? "deep" : "fast";
        String boundary = "----DocOmniBridge" + System.currentTimeMillis();
        String safeName = sanitizeFilename(filename);
        String contentType = (mimeType == null || mimeType.trim().isEmpty())
                ? "application/octet-stream" : mimeType.trim();
        String prefix = "--" + boundary + "\r\n"
                + "Content-Disposition: form-data; name=\"ocrMode\"\r\n\r\n"
                + ocrMode + "\r\n"
                + "--" + boundary + "\r\n"
                + "Content-Disposition: form-data; name=\"file\"; filename=\""
                + safeName + "\"\r\n"
                + "Content-Type: " + contentType + "\r\n\r\n";
        String suffix = "\r\n--" + boundary + "--\r\n";
        byte[] prefixBytes = prefix.getBytes(StandardCharsets.UTF_8);
        byte[] suffixBytes = suffix.getBytes(StandardCharsets.UTF_8);
        long totalLength = prefixBytes.length + file.length() + suffixBytes.length;

        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(session.baseUrl + "/api/extract").openConnection();
            connection.setRequestMethod("POST");
            connection.setDoOutput(true);
            connection.setRequestProperty("Cookie", session.cookie);
            connection.setRequestProperty("Content-Type",
                    "multipart/form-data; boundary=" + boundary);
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty(KEY_HEADER, BRIDGE_KEY);
            connection.setConnectTimeout(UPLOAD_CONNECT_TIMEOUT_MS);
            connection.setReadTimeout("deep".equals(ocrMode)
                    ? DEEP_UPLOAD_READ_TIMEOUT_MS : UPLOAD_READ_TIMEOUT_MS);
            connection.setFixedLengthStreamingMode(totalLength);

            try (OutputStream out = connection.getOutputStream()) {
                out.write(prefixBytes);
                try (InputStream in = new FileInputStream(file)) {
                    byte[] buffer = new byte[64 * 1024];
                    int read;
                    while ((read = in.read(buffer)) > 0) {
                        out.write(buffer, 0, read);
                    }
                }
                out.write(suffixBytes);
            }

            int code = connection.getResponseCode();
            InputStream stream = code >= 200 && code < 300
                    ? connection.getInputStream() : connection.getErrorStream();
            String body = readAll(stream, MAX_RESPONSE_BYTES);
            if (code < 200 || code >= 300) {
                return new UploadResult(false, "", "Server menolak (" + code + "): "
                        + compactError(body), "", code);
            }

            JSONObject json = new JSONObject(body);
            if (!json.optBoolean("success", false)) {
                return new UploadResult(false, "",
                        json.optString("error", "Gagal memproses dokumen."), "", code);
            }
            String text = json.optString("rawText", "");
            if (text.isEmpty()) {
                text = json.optString("result", "");
            }
            if (text.isEmpty()) {
                text = "(Tidak ada teks yang terbaca.)";
            }
            StringBuilder warnings = new StringBuilder();
            JSONArray warningArray = json.optJSONArray("warnings");
            if (warningArray != null) {
                for (int i = 0; i < warningArray.length(); i++) {
                    if (warnings.length() > 0) {
                        warnings.append('\n');
                    }
                    warnings.append("- ").append(warningArray.optString(i));
                }
            }
            return new UploadResult(true, text, "", warnings.toString(), code);
        } catch (Exception e) {
            String message = e.getMessage();
            return new UploadResult(false, "", "Koneksi gagal: "
                    + (message == null ? e.getClass().getSimpleName() : message), "", 0);
        } finally {
            if (connection != null) {
                connection.disconnect();
            }
        }
    }

    private static String get(String baseUrl, String path, int timeoutMs) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(baseUrl + path).openConnection();
            connection.setRequestMethod("GET");
            connection.setRequestProperty(KEY_HEADER, BRIDGE_KEY);
            connection.setConnectTimeout(timeoutMs);
            connection.setReadTimeout(timeoutMs);
            connection.setInstanceFollowRedirects(false);
            if (connection.getResponseCode() != HttpURLConnection.HTTP_OK) {
                return null;
            }
            return readStream(connection.getInputStream());
        } catch (Exception e) {
            return null;
        } finally {
            if (connection != null) {
                connection.disconnect();
            }
        }
    }

    private static String extractGrantCookie(HttpURLConnection connection) {
        for (Map.Entry<String, List<String>> entry : connection.getHeaderFields().entrySet()) {
            if (entry.getKey() == null || !entry.getKey().equalsIgnoreCase("Set-Cookie")) {
                continue;
            }
            for (String value : entry.getValue()) {
                if (value != null && value.startsWith("docomni_grant=")) {
                    int semicolon = value.indexOf(';');
                    return semicolon >= 0 ? value.substring(0, semicolon) : value;
                }
            }
        }
        return null;
    }

    private static String readStream(InputStream stream) throws IOException {
        if (stream == null) {
            return "";
        }
        StringBuilder builder = new StringBuilder();
        try (BufferedReader reader = new BufferedReader(
                new InputStreamReader(stream, StandardCharsets.UTF_8))) {
            String line;
            while ((line = reader.readLine()) != null) {
                builder.append(line);
                if (builder.length() > 4096) {
                    break;
                }
            }
        }
        return builder.toString();
    }

    private static String readAll(InputStream stream, int maxBytes) throws IOException {
        if (stream == null) {
            return "";
        }
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        byte[] buffer = new byte[16 * 1024];
        int total = 0;
        try (InputStream in = stream) {
            int read;
            while ((read = in.read(buffer)) > 0) {
                int remaining = maxBytes - total;
                if (remaining <= 0) {
                    break;
                }
                int write = Math.min(read, remaining);
                output.write(buffer, 0, write);
                total += write;
            }
        }
        return output.toString("UTF-8");
    }

    private static String compactError(String body) {
        if (body == null || body.isEmpty()) {
            return "tanpa keterangan";
        }
        try {
            String error = new JSONObject(body).optString("error", "");
            if (!error.isEmpty()) {
                return error;
            }
        } catch (Exception ignored) {
            // Fall through to the truncated body.
        }
        String compact = body.replaceAll("\\s+", " ").trim();
        return compact.length() > 300 ? compact.substring(0, 300) + "..." : compact;
    }

    private static String sanitizeFilename(String filename) {
        String value = filename == null ? "" : filename.trim();
        if (value.isEmpty()) {
            value = "shared_file";
        }
        value = value.replace('\\', '_').replace('/', '_')
                .replace('"', '_').replace('\r', '_').replace('\n', '_');
        if (value.length() > 120) {
            value = value.substring(value.length() - 120);
        }
        return value;
    }
}
