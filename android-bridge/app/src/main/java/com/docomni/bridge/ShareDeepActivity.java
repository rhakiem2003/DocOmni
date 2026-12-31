package com.docomni.bridge;

import android.content.Intent;

/**
 * Share-sheet target for photos that explicitly requests DocOmni's Deep OCR
 * pipeline (Tesseract + PaddleOCR). It reuses ShareActivity's URI handling
 * and only changes the requested OCR mode.
 */
public class ShareDeepActivity extends ShareActivity {
    @Override
    protected String requestedOcrMode(Intent intent) {
        return "deep";
    }
}
