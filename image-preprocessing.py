import sys, json, base64, time, cv2, numpy as np

MAX_SIDE = 3200

def encode(img):
    ok, buf = cv2.imencode('.png', img, [int(cv2.IMWRITE_PNG_COMPRESSION), 3])
    if not ok:
        raise RuntimeError('Gagal encode hasil preprocessing')
    return base64.b64encode(buf.tobytes()).decode('ascii')

def order_points(points):
    pts = np.asarray(points, dtype=np.float32)
    sums = pts.sum(axis=1)
    diffs = np.diff(pts, axis=1).reshape(-1)
    return np.array([
        pts[np.argmin(sums)], pts[np.argmin(diffs)],
        pts[np.argmax(sums)], pts[np.argmax(diffs)]
    ], dtype=np.float32)

def variant_record(name, image, source_to_variant):
    matrix = np.asarray(source_to_variant, dtype=np.float64)
    return {
        'name': name,
        'image': encode(image),
        'variantToSource': np.linalg.inv(matrix).tolist()
    }

def find_document_quad(img, fast_mode=False, min_area_ratio=0.16):
    h, w = img.shape[:2]
    scale = min(1.0, 1400.0 / max(h, w))
    small = cv2.resize(img, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA) if scale < 1 else img
    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY)
    candidates = []
    modes = ('canny',) if fast_mode else ('canny', 'otsu', 'adaptive')
    contour_limit = 12 if fast_mode else 35
    epsilon_values = (0.025, 0.04) if fast_mode else (0.018, 0.025, 0.035, 0.045)
    for mode in modes:
        if mode == 'canny':
            base = cv2.GaussianBlur(gray, (5, 5), 0)
            edge = cv2.Canny(base, 25, 90)
        elif mode == 'otsu':
            _, edge = cv2.threshold(cv2.GaussianBlur(gray, (5, 5), 0), 0, 255, cv2.THRESH_BINARY_INV + cv2.THRESH_OTSU)
        else:
            edge = cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 41, 9)
        edge = cv2.morphologyEx(edge, cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8), iterations=2)
        retrieval = cv2.RETR_EXTERNAL if fast_mode else cv2.RETR_LIST
        contours, _ = cv2.findContours(edge, retrieval, cv2.CHAIN_APPROX_SIMPLE)
        for contour in sorted(contours, key=cv2.contourArea, reverse=True)[:contour_limit]:
            area = cv2.contourArea(contour)
            ratio_area = area / max(1, small.shape[0] * small.shape[1])
            if ratio_area < min_area_ratio or ratio_area > 0.985:
                continue
            perimeter = cv2.arcLength(contour, True)
            for epsilon in epsilon_values:
                approx = cv2.approxPolyDP(contour, epsilon * perimeter, True)
                if len(approx) != 4 or not cv2.isContourConvex(approx):
                    continue
                pts = order_points(approx.reshape(4, 2))
                tl, tr, br, bl = pts
                width = max(np.linalg.norm(br - bl), np.linalg.norm(tr - tl))
                height = max(np.linalg.norm(tr - br), np.linalg.norm(tl - bl))
                if min(width, height) < 180:
                    continue
                aspect = max(width, height) / max(1, min(width, height))
                if aspect > 7.5:
                    continue
                # Prefer large, near-page-like quads with corners away from image edges.
                margin = min(pts[:, 0].min(), pts[:, 1].min(), w * scale - pts[:, 0].max(), h * scale - pts[:, 1].max())
                score = ratio_area + min(max(margin, 0) / max(small.shape[:2]), 0.08)
                candidates.append((score, pts / scale))
                break
    if not candidates:
        return None
    candidates.sort(key=lambda item: item[0], reverse=True)
    return candidates[0][1]

def perspective_correct_with_quad(img, fast_mode=False, min_area_ratio=0.16):
    points = find_document_quad(img, fast_mode=fast_mode, min_area_ratio=min_area_ratio)
    if points is None:
        return img, False, np.eye(3, dtype=np.float64), None
    tl, tr, br, bl = points
    width = int(max(np.linalg.norm(br - bl), np.linalg.norm(tr - tl)))
    height = int(max(np.linalg.norm(tr - br), np.linalg.norm(tl - bl)))
    if width < 160 or height < 160 or width * height > img.shape[0] * img.shape[1] * 2.5:
        return img, False, np.eye(3, dtype=np.float64), None
    target = np.array([[0, 0], [width - 1, 0], [width - 1, height - 1], [0, height - 1]], dtype=np.float32)
    matrix = cv2.getPerspectiveTransform(np.asarray(points, dtype=np.float32), target)
    warped = cv2.warpPerspective(img, matrix, (width, height), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE)
    return warped, True, matrix, points

def perspective_correct(img, fast_mode=False):
    corrected, applied, matrix, _ = perspective_correct_with_quad(img, fast_mode=fast_mode)
    return corrected, applied, matrix

def normalize_illumination_color(image, sigma_scale=18.0):
    # Estimate the lighting field per channel on a reduced copy and divide it
    # out. Paper becomes near-white and colour casts/shadows fade, while pen
    # ink, stamps, and highlighters keep their colour.
    h, w = image.shape[:2]
    small_w = max(32, w // 4)
    small_h = max(32, h // 4)
    small = cv2.resize(image, (small_w, small_h), interpolation=cv2.INTER_AREA)
    sigma = max(6.0, min(small_w, small_h) / sigma_scale)
    background = cv2.GaussianBlur(small, (0, 0), sigmaX=sigma)
    background = cv2.resize(background, (w, h), interpolation=cv2.INTER_CUBIC)
    flat = cv2.divide(image, np.maximum(background, 1), scale=245)
    return np.clip(flat, 0, 255).astype(np.uint8)

def apply_scan_filter(image, filter_name):
    if filter_name == 'original':
        return image
    if filter_name == 'bw':
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        gray = normalize_illumination(gray, fast_mode=False)
        gray = cv2.bilateralFilter(gray, 7, 45, 45)
        h, w = gray.shape[:2]
        window = max(25, min(71, (min(h, w) // 45) | 1))
        if window % 2 == 0:
            window += 1
        gray_f = gray.astype(np.float32)
        mean = cv2.boxFilter(gray_f, cv2.CV_32F, (window, window), normalize=True)
        sqmean = cv2.boxFilter(gray_f * gray_f, cv2.CV_32F, (window, window), normalize=True)
        std = np.sqrt(np.maximum(sqmean - mean * mean, 0.0))
        threshold = mean * (1.0 + 0.22 * (std / 128.0 - 1.0))
        binary = np.where(gray_f > threshold, 255, 0).astype(np.uint8)
        return cv2.cvtColor(binary, cv2.COLOR_GRAY2BGR)
    if filter_name == 'gray':
        gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        gray = normalize_illumination(gray, fast_mode=False)
        gray = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(gray)
        gray = cv2.bilateralFilter(gray, 7, 40, 40)
        blurred = cv2.GaussianBlur(gray, (0, 0), sigmaX=1.1)
        gray = cv2.addWeighted(gray, 1.25, blurred, -0.25, 0)
        return cv2.cvtColor(gray, cv2.COLOR_GRAY2BGR)
    color = normalize_illumination_color(image)
    lab = cv2.cvtColor(color, cv2.COLOR_BGR2LAB)
    l_channel, a_channel, b_channel = cv2.split(lab)
    l_channel = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8)).apply(l_channel)
    enhanced = cv2.cvtColor(cv2.merge([l_channel, a_channel, b_channel]), cv2.COLOR_LAB2BGR)
    hsv = cv2.cvtColor(enhanced, cv2.COLOR_BGR2HSV).astype(np.float32)
    hsv[:, :, 1] = np.clip(hsv[:, :, 1] * 1.08, 0, 255)
    enhanced = cv2.cvtColor(hsv.astype(np.uint8), cv2.COLOR_HSV2BGR)
    blurred = cv2.GaussianBlur(enhanced, (0, 0), sigmaX=1.1)
    return cv2.addWeighted(enhanced, 1.22, blurred, -0.22, 0)

def handle_scan(image, payload):
    started = time.perf_counter()
    filter_name = str(payload.get('filter') or 'auto').lower()
    if filter_name not in ('auto', 'original', 'gray', 'bw'):
        filter_name = 'auto'
    original_h, original_w = image.shape[:2]
    work = image
    if max(work.shape[:2]) > 3000:
        scale = 3000.0 / max(work.shape[:2])
        work = cv2.resize(work, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    corrected, perspective, transform, points = perspective_correct_with_quad(work, fast_mode=False, min_area_ratio=0.16)
    if not perspective:
        corrected, perspective, transform, points = perspective_correct_with_quad(work, fast_mode=False, min_area_ratio=0.08)
    gray_before = cv2.cvtColor(corrected, cv2.COLOR_BGR2GRAY)
    skew = estimate_skew(gray_before, fast_mode=False)
    corrected, rotation = rotate_bound(corrected, skew)
    result = apply_scan_filter(corrected, filter_name)
    h, w = result.shape[:2]
    if max(h, w) > 2600:
        scale = 2600.0 / max(h, w)
        result = cv2.resize(result, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
    ok, encoded = cv2.imencode('.jpg', result, [int(cv2.IMWRITE_JPEG_QUALITY), 92])
    if not ok:
        raise RuntimeError('Gagal menyimpan hasil scan')
    quad = [[round(float(x), 1), round(float(y), 1)] for x, y in points] if points is not None else None
    print(json.dumps({
        'mode': 'scan',
        'image': base64.b64encode(encoded.tobytes()).decode('ascii'),
        'mime': 'image/jpeg',
        'width': int(result.shape[1]),
        'height': int(result.shape[0]),
        'filter': filter_name,
        'detected': bool(perspective),
        'perspectiveCorrected': bool(perspective),
        'deskewDegrees': round(float(skew), 2),
        'quad': quad,
        'originalWidth': int(original_w),
        'originalHeight': int(original_h),
        'processingMs': round((time.perf_counter() - started) * 1000, 1)
    }), flush=True)

def estimate_skew(gray, fast_mode=False):
    h, w = gray.shape[:2]
    max_dimension = 1000.0 if fast_mode else 1400.0
    scale = min(1.0, max_dimension / max(h, w))
    small = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA) if scale < 1 else gray
    # Fast mode uses half-degree bins: enough for document text, with far fewer Hough votes.
    edges = cv2.Canny(cv2.GaussianBlur(small, (3, 3), 0), 40, 130)
    min_len = max(35, int(small.shape[1] * (0.14 if fast_mode else 0.12)))
    angle_step = np.pi / (360 if fast_mode else 1800)
    lines = cv2.HoughLinesP(edges, 1, angle_step, threshold=50 if fast_mode else 45,
                            minLineLength=min_len, maxLineGap=18 if fast_mode else 24)
    angles, weights = [], []
    if lines is not None:
        for x1, y1, x2, y2 in np.asarray(lines).reshape(-1, 4):
            dx, dy = float(x2 - x1), float(y2 - y1)
            angle = np.degrees(np.arctan2(dy, dx))
            if abs(angle) <= 12 and abs(angle) >= 0.25:
                angles.append(angle)
                weights.append(max(1.0, np.hypot(dx, dy)))
    if not angles:
        return 0.0
    # Weighted median rejects isolated long edges and non-text directions.
    order = np.argsort(angles)
    sorted_angles = np.asarray(angles)[order]
    sorted_weights = np.asarray(weights)[order]
    return float(sorted_angles[np.searchsorted(np.cumsum(sorted_weights), sorted_weights.sum() / 2)])

def rotate_bound(img, angle):
    if abs(angle) < 0.25:
        return img, np.eye(3, dtype=np.float64)
    h, w = img.shape[:2]
    matrix = cv2.getRotationMatrix2D((w / 2, h / 2), angle, 1.0)
    cosine, sine = abs(matrix[0, 0]), abs(matrix[0, 1])
    new_w, new_h = int(h * sine + w * cosine), int(h * cosine + w * sine)
    matrix[0, 2] += new_w / 2 - w / 2
    matrix[1, 2] += new_h / 2 - h / 2
    affine = np.vstack([matrix, [0.0, 0.0, 1.0]])
    return cv2.warpAffine(img, matrix, (new_w, new_h), flags=cv2.INTER_CUBIC, borderMode=cv2.BORDER_REPLICATE), affine

def normalize_illumination(gray, fast_mode=False):
    # Estimate slowly changing paper/background illumination, then divide it out.
    kernel = max(31, (min(gray.shape[:2]) // 8) | 1)
    sigma = max(12, kernel / 3)
    if fast_mode:
        # Blur a reduced background map rather than every full-resolution pixel.
        # The large-scale illumination field is smooth, so 1/6 resolution is enough.
        small_w = max(32, gray.shape[1] // 6)
        small_h = max(32, gray.shape[0] // 6)
        small = cv2.resize(gray, (small_w, small_h), interpolation=cv2.INTER_AREA)
        background_small = cv2.GaussianBlur(small, (0, 0), sigmaX=max(2, sigma / 6))
        background = cv2.resize(background_small, (gray.shape[1], gray.shape[0]), interpolation=cv2.INTER_CUBIC)
    else:
        background = cv2.GaussianBlur(gray, (0, 0), sigmaX=sigma)
    normalized = cv2.divide(gray, np.maximum(background, 1), scale=245)
    return np.clip(normalized, 0, 255).astype(np.uint8)

def main(payload):
    total_started = time.perf_counter()
    timings = {}
    fast_mode = bool(payload.get('fastMode'))
    # Photo-specific speed heuristics are opt-in and used only by Extract Text.
    # Other document/OCR paths keep the established preprocessing behavior.
    photo_fast_mode = bool(payload.get('photoFastMode'))
    stage_started = time.perf_counter()
    raw = base64.b64decode(payload['image'])
    image = cv2.imdecode(np.frombuffer(raw, dtype=np.uint8), cv2.IMREAD_COLOR)
    timings['decodeMs'] = round((time.perf_counter() - stage_started) * 1000, 1)
    if image is None:
        raise ValueError('Format gambar tidak dapat dibaca')
    if payload.get('mode') == 'scan':
        handle_scan(image, payload)
        return
    if payload.get('mode') == 'crop-batch':
        crops = payload.get('crops') or []
        if not crops or len(crops) > 24:
            raise ValueError('Batch crop harus berisi 1 sampai 24 area')
        encoded = []
        for index, item in enumerate(crops):
            rect = item.get('rectangle') or {}
            x1 = max(0, int(rect.get('left', 0)))
            y1 = max(0, int(rect.get('top', 0)))
            x2 = min(image.shape[1], x1 + max(1, int(rect.get('width', image.shape[1]))))
            y2 = min(image.shape[0], y1 + max(1, int(rect.get('height', image.shape[0]))))
            crop = image[y1:y2, x1:x2]
            if crop.size == 0:
                raise ValueError('Area crop OCR ke-' + str(index + 1) + ' berada di luar gambar')
            scale = max(1.0, min(6.0, float(item.get('scale', 2.0))))
            crop = cv2.resize(crop, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
            encoded.append(encode(crop))
        print(json.dumps({'images': encoded}), flush=True)
        return
    if payload.get('mode') == 'crop':
        rect = payload.get('rectangle') or {}
        x1 = max(0, int(rect.get('left', 0)))
        y1 = max(0, int(rect.get('top', 0)))
        x2 = min(image.shape[1], x1 + max(1, int(rect.get('width', image.shape[1]))))
        y2 = min(image.shape[0], y1 + max(1, int(rect.get('height', image.shape[0]))))
        crop = image[y1:y2, x1:x2]
        if crop.size == 0:
            raise ValueError('Area baris OCR berada di luar gambar')
        scale = max(1.0, min(4.0, float(payload.get('scale', 2.0))))
        crop = cv2.resize(crop, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
        print(json.dumps({'image': encode(crop)}), flush=True)
        return
    source_hsv = cv2.cvtColor(image, cv2.COLOR_BGR2HSV)
    source_saturation = source_hsv[:, :, 1]
    mean_saturation = round(float(np.mean(source_saturation)), 1)
    saturated_pixel_ratio = round(float(np.mean(source_saturation > 40)), 4)
    is_colorful = mean_saturation >= 38 and saturated_pixel_ratio >= 0.25
    original_h, original_w = image.shape[:2]
    source_to_work = np.eye(3, dtype=np.float64)
    if max(image.shape[:2]) > MAX_SIDE:
        before_resize_h, before_resize_w = image.shape[:2]
        scale = MAX_SIDE / max(image.shape[:2])
        image = cv2.resize(image, None, fx=scale, fy=scale, interpolation=cv2.INTER_AREA)
        source_to_work = np.array([
            [image.shape[1] / before_resize_w, 0, 0],
            [0, image.shape[0] / before_resize_h, 0],
            [0, 0, 1]
        ], dtype=np.float64)
    initial_source_to_work = source_to_work.copy()

    sharpness_score = None
    blur_detected = False
    sharpening_applied = False
    blurred_original = None
    timings['sharpnessAnalysisMs'] = 0.0
    if photo_fast_mode:
        stage_started = time.perf_counter()
        sharpness_gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
        sharpness_scale = min(1.0, 1200.0 / max(sharpness_gray.shape[:2]))
        sharpness_sample = cv2.resize(sharpness_gray, None, fx=sharpness_scale, fy=sharpness_scale,
                                      interpolation=cv2.INTER_AREA) if sharpness_scale < 1 else sharpness_gray
        sharpness_score = float(cv2.Laplacian(sharpness_sample, cv2.CV_64F).var())
        blur_detected = sharpness_score < 130.0
        # Moderate blur can benefit from a mild, geometry-preserving unsharp mask.
        # Severe blur has too little recoverable detail; avoid amplifying artifacts.
        if 15.0 <= sharpness_score < 130.0:
            softened = cv2.GaussianBlur(image, (0, 0), sigmaX=0.9)
            blurred_original = cv2.addWeighted(image, 1.3, softened, -0.3, 0)
            sharpening_applied = True
        timings['sharpnessAnalysisMs'] = round((time.perf_counter() - stage_started) * 1000, 1)

    stage_started = time.perf_counter()
    image, perspective, perspective_transform = perspective_correct(image, fast_mode=photo_fast_mode)
    source_to_work = perspective_transform @ source_to_work
    timings['documentGeometryMs'] = round((time.perf_counter() - stage_started) * 1000, 1)

    stage_started = time.perf_counter()
    gray_before = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    skew = estimate_skew(gray_before, fast_mode=photo_fast_mode)
    image, rotation_transform = rotate_bound(image, skew)
    source_to_work = rotation_transform @ source_to_work
    gray = cv2.cvtColor(image, cv2.COLOR_BGR2GRAY)
    timings['deskewMs'] = round((time.perf_counter() - stage_started) * 1000, 1)

    # Small phone photos often have too few pixels per character.
    stage_started = time.perf_counter()
    if max(gray.shape[:2]) < 1500:
        before_resize_h, before_resize_w = gray.shape[:2]
        scale = min(1.8, 1500.0 / max(gray.shape[:2]))
        gray = cv2.resize(gray, None, fx=scale, fy=scale, interpolation=cv2.INTER_CUBIC)
        source_to_work = np.array([
            [gray.shape[1] / before_resize_w, 0, 0],
            [0, gray.shape[0] / before_resize_h, 0],
            [0, 0, 1]
        ], dtype=np.float64) @ source_to_work
    timings['resizeMs'] = round((time.perf_counter() - stage_started) * 1000, 1)

    stage_started = time.perf_counter()
    illumination = normalize_illumination(gray, fast_mode=photo_fast_mode)
    timings['illuminationMs'] = round((time.perf_counter() - stage_started) * 1000, 1)
    stage_started = time.perf_counter()
    clahe = cv2.createCLAHE(clipLimit=2.2, tileGridSize=(8, 8)).apply(illumination)
    # Bilateral filtering preserves small printed strokes on low-resolution photos;
    # measured cost is only a few milliseconds on the AA device.
    frame_aspect = original_w / max(1, original_h)
    use_bilateral = not photo_fast_mode or frame_aspect < 0.70
    # Very tall, unevenly lit photos need edge-preserving denoise; for other
    # fast photos median blur avoids amplifying texture/noise and stays quicker.
    denoised = cv2.bilateralFilter(clahe, 7, 45, 45) if use_bilateral else cv2.medianBlur(clahe, 3)
    timings['contrastDenoiseMs'] = round((time.perf_counter() - stage_started) * 1000, 1)
    variants = []
    if blurred_original is not None:
        variants.append(variant_record('blur-sharpened', blurred_original, initial_source_to_work))
    variants.append(variant_record('clahe-denoised', cv2.cvtColor(denoised, cv2.COLOR_GRAY2BGR), source_to_work))
    if not fast_mode:
        block = max(25, min(51, (min(gray.shape[:2]) // 35) | 1))
        if block % 2 == 0:
            block += 1
        adaptive = cv2.adaptiveThreshold(denoised, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY, block, 9)
        variants.append(variant_record('adaptive-threshold', cv2.cvtColor(adaptive, cv2.COLOR_GRAY2BGR), source_to_work))

    # A centered portrait receipt can occupy only part of a square camera photo.
    # Whole-frame OCR then spends most of its attention on hands/newspaper/background.
    # Add a conservative center-strip candidate without replacing the full-frame views.
    aspect = original_w / max(1, original_h)
    if not fast_mode and 0.78 <= aspect <= 1.35:
        crop_x1 = int(image.shape[1] * 0.14)
        crop_x2 = int(image.shape[1] * 0.86)
        receipt_crop = image[:, crop_x1:crop_x2]
        if receipt_crop.shape[1] >= 180 and receipt_crop.shape[0] >= 240:
            crop_gray = cv2.cvtColor(receipt_crop, cv2.COLOR_BGR2GRAY)
            crop_scale = min(3.0, max(1.0, 1800.0 / max(crop_gray.shape[:2])))
            crop_gray = cv2.resize(crop_gray, None, fx=crop_scale, fy=crop_scale, interpolation=cv2.INTER_CUBIC)
            crop_gray = normalize_illumination(crop_gray)
            crop_clahe = cv2.createCLAHE(clipLimit=1.8, tileGridSize=(8, 8)).apply(crop_gray)
            crop_transform = np.array([
                [crop_scale, 0, -crop_x1 * crop_scale],
                [0, crop_scale, 0],
                [0, 0, 1]
            ], dtype=np.float64) @ source_to_work
            variants.append(variant_record('receipt-center-crop', cv2.cvtColor(crop_gray, cv2.COLOR_GRAY2BGR), crop_transform))
            variants.append(variant_record('receipt-center-crop-clahe', cv2.cvtColor(crop_clahe, cv2.COLOR_GRAY2BGR), crop_transform))
    if not fast_mode:
        rotated = cv2.rotate(denoised, cv2.ROTATE_180)
        orientation_transform = np.array([
            [-1, 0, denoised.shape[1] - 1],
            [0, -1, denoised.shape[0] - 1],
            [0, 0, 1]
        ], dtype=np.float64) @ source_to_work
        variants.append(variant_record('orientation-180', cv2.cvtColor(rotated, cv2.COLOR_GRAY2BGR), orientation_transform))
    print(json.dumps({
        'width': int(image.shape[1]), 'height': int(image.shape[0]),
        'originalWidth': int(original_w), 'originalHeight': int(original_h),
        'perspectiveCorrected': bool(perspective), 'deskewDegrees': round(skew, 2),
        'sharpnessScore': round(sharpness_score, 2) if sharpness_score is not None else None,
        'blurDetected': bool(blur_detected), 'sharpeningApplied': bool(sharpening_applied),
        'orientation180CandidateAvailable': not fast_mode,
        'meanSaturation': mean_saturation, 'saturatedPixelRatio': saturated_pixel_ratio,
        'isColorful': bool(is_colorful),
        'timingsMs': {**timings, 'totalMs': round((time.perf_counter() - total_started) * 1000, 1)},
        'variants': variants
    }), flush=True)

def process_line(raw, worker_mode=False):
    try:
        payload = json.loads(raw)
        main(payload)
    except Exception as error:
        import traceback
        traceback.print_exc(file=sys.stderr)
        print(json.dumps({'error': str(error)}), flush=True)
        if not worker_mode:
            raise


if __name__ == '__main__':
    if '--worker' in sys.argv:
        for raw in sys.stdin:
            if raw.strip():
                process_line(raw, worker_mode=True)
    else:
        process_line(sys.stdin.read(), worker_mode=False)
