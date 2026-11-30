import base64
import contextlib
import json
import os
import sys
import tempfile
import time
import traceback

# JSON OCR output can contain non-ASCII Indonesian names; force UTF-8 on Windows.
for stream in (sys.stdin, sys.stdout, sys.stderr):
    try:
        stream.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass

ocr = None
startup_ms = 0
cpu_threads = 1
geometry_models_enabled = os.environ.get('DOCOMNI_PADDLE_GEOMETRY_MODE', 'opencv').lower() == 'full'

def emit(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + chr(10))
    sys.stdout.flush()

def resolve_cpu_threads():
    cpu_count = max(1, int(os.cpu_count() or 4))
    try:
        requested = int(os.environ.get('DOCOMNI_PADDLE_CPU_THREADS', '0'))
    except (TypeError, ValueError):
        requested = 0
    # Leave at least one logical CPU for Node/Tesseract and the operating system.
    selected = requested if requested > 0 else max(1, min(3, cpu_count - 1))
    return max(1, min(cpu_count, selected))

def get_engine():
    global ocr, cpu_threads, startup_ms
    if ocr is None:
        cpu_threads = resolve_cpu_threads()
        os.environ.setdefault('OMP_NUM_THREADS', str(cpu_threads))
        os.environ.setdefault('MKL_NUM_THREADS', str(cpu_threads))
        started = time.perf_counter()
        from paddleocr import PaddleOCR
        with contextlib.redirect_stdout(sys.stderr):
            ocr = PaddleOCR(
                lang="id",
                device="cpu",
                cpu_threads=cpu_threads,
                enable_mkldnn=True,
                # OpenCV already performs perspective correction and deskewing.
                # Enable the additional Paddle geometry models only for diagnostics
                # or when a document is known to be rotated/strongly warped.
                use_doc_orientation_classify=geometry_models_enabled,
                use_doc_unwarping=geometry_models_enabled,
                use_textline_orientation=geometry_models_enabled
            )
        startup_ms = round((time.perf_counter() - started) * 1000, 1)
    return ocr

def normalize_result(result):
    payload = getattr(result, "json", None)
    if callable(payload):
        payload = payload()
    if not isinstance(payload, dict):
        try:
            payload = json.loads(str(payload))
        except Exception:
            payload = {}
    data = payload.get("res", payload) if isinstance(payload, dict) else {}
    texts = data.get("rec_texts") or []
    scores = data.get("rec_scores") or []
    polys = data.get("rec_polys") or data.get("dt_polys") or []
    lines = []
    for i, text in enumerate(texts):
        text = str(text or "").strip()
        if not text:
            continue
        try:
            score = float(scores[i]) if i < len(scores) else None
        except Exception:
            score = None
        box = polys[i] if i < len(polys) else []
        try:
            points = [[float(p[0]), float(p[1])] for p in box]
            left = min(p[0] for p in points); top = min(p[1] for p in points)
            right = max(p[0] for p in points); bottom = max(p[1] for p in points)
            rect = {"left": left, "top": top, "width": right-left, "height": bottom-top}
        except Exception:
            rect = None
        lines.append({"text": text, "confidence": score, "box": rect})
    # Preserve individual detections for audit, but group detections into spatial rows.
    lines.sort(key=lambda x: (((x["box"] or {}).get("top", 0) + (x["box"] or {}).get("height", 0) / 2), (x["box"] or {}).get("left", 0)))
    rows = []
    for item in lines:
        box = item.get("box") or {}
        center = float(box.get("top", 0)) + float(box.get("height", 0)) / 2
        height = float(box.get("height", 0))
        tolerance = max(9.0, height * 0.48)
        row = next((candidate for candidate in rows if abs(candidate["center"] - center) <= max(tolerance, candidate["tolerance"])), None)
        if row is None:
            row = {"center": center, "tolerance": tolerance, "items": []}
            rows.append(row)
        row["items"].append(item)
        row["center"] = sum(float((part.get("box") or {}).get("top", 0)) + float((part.get("box") or {}).get("height", 0)) / 2 for part in row["items"]) / len(row["items"])
        row["tolerance"] = max(row["tolerance"], tolerance)
    grouped = []
    for row in sorted(rows, key=lambda item: item["center"]):
        ordered = sorted(row["items"], key=lambda item: (item.get("box") or {}).get("left", 0))
        grouped.append(" ".join(item["text"] for item in ordered))
    return {"lines": lines, "text": chr(10).join(grouped)}

# Do not announce readiness until PaddleOCR and all configured models are initialized.
try:
    get_engine()
    emit({
        "ready": True,
        "engine": "PaddleOCR",
        "startupMs": startup_ms,
        "cpuThreads": cpu_threads,
        "geometryModels": geometry_models_enabled
    })
except Exception as exc:
    emit({
        "ready": False,
        "startupError": str(exc),
        "trace": traceback.format_exc(limit=6)
    })
    sys.exit(1)

for raw in sys.stdin:
    raw = raw.strip()
    if not raw:
        continue
    request_started = time.perf_counter()
    temp_path = None
    try:
        request = json.loads(raw)
        image_bytes = base64.b64decode(request["image"], validate=True)
        with tempfile.NamedTemporaryFile(delete=False, suffix=request.get("suffix", ".png")) as handle:
            handle.write(image_bytes)
            temp_path = handle.name
        engine = get_engine()
        prediction_started = time.perf_counter()
        with contextlib.redirect_stdout(sys.stderr):
            results = engine.predict(temp_path)
        prediction_ms = round((time.perf_counter() - prediction_started) * 1000, 1)
        normalized = normalize_result(results[0]) if results else {"lines": [], "text": ""}
        emit({
            "success": True,
            **normalized,
            "timings": {
                "predictionMs": prediction_ms,
                "requestMs": round((time.perf_counter() - request_started) * 1000, 1)
            }
        })
    except Exception as exc:
        emit({"success": False, "error": str(exc), "trace": traceback.format_exc(limit=4)})
    finally:
        if temp_path and os.path.exists(temp_path):
            try:
                os.unlink(temp_path)
            except OSError:
                pass
