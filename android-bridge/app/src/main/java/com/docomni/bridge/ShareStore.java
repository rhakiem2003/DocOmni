package com.docomni.bridge;

import android.content.Context;
import android.content.SharedPreferences;

final class ShareStore {
    private static final String PREFS = "docomni_share";
    private static final String KEY_SUCCESS = "success";
    private static final String KEY_TITLE = "title";
    private static final String KEY_TEXT = "text";
    private static final String KEY_ERROR = "error";
    private static final String KEY_TIMESTAMP = "timestamp";

    private ShareStore() {
    }

    static final class Result {
        final boolean success;
        final String title;
        final String text;
        final String error;
        final long timestamp;

        Result(boolean success, String title, String text, String error, long timestamp) {
            this.success = success;
            this.title = title;
            this.text = text;
            this.error = error;
            this.timestamp = timestamp;
        }
    }

    static void save(Context context, boolean success, String title, String text, String error) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
                .edit()
                .putBoolean(KEY_SUCCESS, success)
                .putString(KEY_TITLE, title)
                .putString(KEY_TEXT, text)
                .putString(KEY_ERROR, error)
                .putLong(KEY_TIMESTAMP, System.currentTimeMillis())
                .apply();
    }

    static Result load(Context context) {
        SharedPreferences prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
        if (!prefs.contains(KEY_TIMESTAMP)) {
            return null;
        }
        return new Result(
                prefs.getBoolean(KEY_SUCCESS, false),
                prefs.getString(KEY_TITLE, "Hasil DocOmni"),
                prefs.getString(KEY_TEXT, ""),
                prefs.getString(KEY_ERROR, ""),
                prefs.getLong(KEY_TIMESTAMP, 0L));
    }
}
