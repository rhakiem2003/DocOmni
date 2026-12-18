package com.docomni.bridge;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public final class Probe {
    // Shared secret baked into the APK. The server only issues a session
    // cookie to a request that proves possession of this value.
    static final String BRIDGE_KEY = "efcdb56a8e9b0524cbc3fe25989e3d8b";
    private static final String KEY_HEADER = "X-DocOmni-Key";
    private static final int TIMEOUT_MS = 900;
    private static final Pattern AUTHORIZED_OK =
            Pattern.compile("\"authorized\"\\s*:\\s*true");
    private static final Pattern TOKEN =
            Pattern.compile("\"token\"\\s*:\\s*\"([^\"]+)\"");

    private Probe() {
    }

    public static boolean isHealthy(String baseUrl) {
        String body = get(baseUrl, "/api/client-check");
        return body != null && AUTHORIZED_OK.matcher(body).find();
    }

    public static String obtainToken(String baseUrl) {
        String body = get(baseUrl, "/api/bridge/token");
        if (body == null) {
            return null;
        }
        Matcher matcher = TOKEN.matcher(body);
        return matcher.find() ? matcher.group(1) : null;
    }

    private static String get(String baseUrl, String path) {
        HttpURLConnection connection = null;
        try {
            connection = (HttpURLConnection) new URL(baseUrl + path).openConnection();
            connection.setRequestMethod("GET");
            connection.setRequestProperty(KEY_HEADER, BRIDGE_KEY);
            connection.setConnectTimeout(TIMEOUT_MS);
            connection.setReadTimeout(TIMEOUT_MS);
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
}
