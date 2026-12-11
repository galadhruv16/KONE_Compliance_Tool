from typing import Any, Dict, List, Optional, Tuple

import cv2
import fitz  # PyMuPDF
import numpy as np

from pdf_utils import render_page_bgr


def render_upright_bgr(
    page: fitz.Page, rotation_deg: int, skew_deg: float, max_side: int = 2100
) -> np.ndarray:
    return render_page_bgr(
        page,
        max_dim=max_side,
        max_scale=2.4,
        rotation_deg=rotation_deg,
        skew_deg=skew_deg,
    )


def build_noise_mask_and_log(
    img_bgr: np.ndarray, page_number: int
) -> Tuple[np.ndarray, List[Dict[str, Any]]]:
    """
    Build a uint8 mask (255 = static border / grid bubble / stamp noise to ignore, 0 = drawable area).
    """
    h, w = img_bgr.shape[:2]
    mask = np.zeros((h, w), dtype=np.uint8)
    filtered: List[Dict[str, Any]] = []

    top_m = int(round(h * 0.052))
    bot_m = int(round(h * 0.948))
    left_m = int(round(w * 0.046))
    right_m = int(round(w * 0.954))

    mask[:top_m, :] = 255
    mask[bot_m:, :] = 255
    mask[:, :left_m] = 255
    mask[:, right_m:] = 255
    mask[int(round(h * 0.85)) :, int(round(w * 0.72)) :] = 255
    filtered.append(
        {
            "sourcePage": page_number,
            "category": "BORDER_FRAME",
            "label": "Outer CAD frame, title block & axis grid index margins",
            "rectNorm": [0.0, 0.0, 1.0, 0.052],
        }
    )

    gray = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2GRAY)
    blurred = cv2.GaussianBlur(gray, (5, 5), 1.2)
    circles = cv2.HoughCircles(
        blurred,
        cv2.HOUGH_GRADIENT,
        dp=1.2,
        minDist=max(24, int(min(h, w) * 0.025)),
        param1=90,
        param2=36,
        minRadius=max(10, int(min(h, w) * 0.008)),
        maxRadius=max(64, int(min(h, w) * 0.095)),
    )
    if circles is not None:
        for c in np.round(circles[0, :]).astype(int):
            cx, cy, r = int(c[0]), int(c[1]), int(c[2])
            nx, ny = cx / float(w), cy / float(h)
            in_grid_strip = nx < 0.068 or nx > 0.932 or ny < 0.075 or ny > 0.925
            if in_grid_strip:
                pad_r = int(r * 1.25)
                cv2.circle(mask, (cx, cy), pad_r, 255, -1)
                filtered.append(
                    {
                        "sourcePage": page_number,
                        "category": "GRID_BUBBLE",
                        "label": "Grid axis bubble",
                        "rectNorm": [
                            round(max(0.0, (cx - pad_r) / w), 4),
                            round(max(0.0, (cy - pad_r) / h), 4),
                            round(min(1.0, (cx + pad_r) / w), 4),
                            round(min(1.0, (cy + pad_r) / h), 4),
                        ],
                    }
                )

    return mask, filtered


def merge_nearby_boxes(
    boxes: List[Tuple[int, int, int, int, str]], pad_px: int = 24
) -> List[Tuple[int, int, int, int, str]]:
    """Merge overlapping or adjacent bounding boxes while preserving dominant ink tag."""
    if not boxes:
        return []

    rects = [[x0, y0, x1, y1, tag] for x0, y0, x1, y1, tag in boxes]
    changed = True
    while changed:
        changed = False
        merged: List[List[Any]] = []
        while rects:
            cur = rects.pop(0)
            i = 0
            while i < len(rects):
                other = rects[i]
                overlap_x = cur[0] - pad_px <= other[2] and cur[2] + pad_px >= other[0]
                overlap_y = cur[1] - pad_px <= other[3] and cur[3] + pad_px >= other[1]
                if overlap_x and overlap_y:
                    cur[0] = min(cur[0], other[0])
                    cur[1] = min(cur[1], other[1])
                    cur[2] = max(cur[2], other[2])
                    cur[3] = max(cur[3], other[3])
                    rects.pop(i)
                    changed = True
                else:
                    i += 1
            merged.append(cur)
        rects = merged

    return [(int(r[0]), int(r[1]), int(r[2]), int(r[3]), str(r[4])) for r in rects]


def _filter_cc_boxes(
    stats: np.ndarray,
    min_area: int,
    min_w: int,
    min_h: int,
    max_w: Optional[float] = None,
    max_h: Optional[float] = None,
) -> List[Tuple[int, int, int, int]]:
    """Vectorized connected-component bounding-box filter returning (x, y, bw, bh) tuples."""
    if stats.shape[0] <= 1:
        return []
    comp = stats[1:]
    mask = (
        (comp[:, cv2.CC_STAT_AREA] >= min_area)
        & (comp[:, cv2.CC_STAT_WIDTH] >= min_w)
        & (comp[:, cv2.CC_STAT_HEIGHT] >= min_h)
    )
    if max_w is not None:
        mask &= comp[:, cv2.CC_STAT_WIDTH] <= max_w
    if max_h is not None:
        mask &= comp[:, cv2.CC_STAT_HEIGHT] <= max_h
    cols = [cv2.CC_STAT_LEFT, cv2.CC_STAT_TOP, cv2.CC_STAT_WIDTH, cv2.CC_STAT_HEIGHT]
    return [tuple(row) for row in comp[mask][:, cols].tolist()]  # type: ignore[misc]


def detect_color_ink_regions(
    img_bgr: np.ndarray, noise_mask: np.ndarray
) -> List[Tuple[int, int, int, int, str]]:
    hsv = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2HSV)
    h_ch, s_ch, v_ch = hsv[:, :, 0], hsv[:, :, 1], hsv[:, :, 2]
    active = noise_mask == 0

    red_mask = active & (((h_ch <= 11) | (h_ch >= 165)) & (s_ch >= 58) & (v_ch >= 45))
    magenta_mask = active & ((h_ch >= 140) & (h_ch < 165) & (s_ch >= 105) & (v_ch >= 55))
    blue_mask = active & ((h_ch >= 90) & (h_ch <= 135) & (s_ch >= 52) & (v_ch >= 40))
    hl_mask = active & ((h_ch >= 18) & (h_ch <= 85) & (s_ch >= 68) & (v_ch >= 100))

    combined = (red_mask | magenta_mask | blue_mask | hl_mask).astype(np.uint8) * 255
    if int(np.count_nonzero(combined)) < 60:
        return []

    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (11, 11))
    closed = cv2.dilate(combined, kernel, iterations=2)
    _, _, stats, _ = cv2.connectedComponentsWithStats(closed)

    raw_boxes: List[Tuple[int, int, int, int, str]] = []
    for x, y, bw, bh in _filter_cc_boxes(stats, min_area=160, min_w=10, min_h=10):
        x1, y1 = x + bw, y + bh
        r_cnt = int(np.count_nonzero(red_mask[y:y1, x:x1]))
        b_cnt = int(np.count_nonzero(blue_mask[y:y1, x:x1]))
        m_cnt = int(np.count_nonzero(magenta_mask[y:y1, x:x1]))
        hl_cnt = int(np.count_nonzero(hl_mask[y:y1, x:x1]))
        ink_total = r_cnt + b_cnt + m_cnt + hl_cnt
        if ink_total < 45:
            continue

        dominant = max(
            [("RED", r_cnt), ("BLUE", b_cnt), ("MAGENTA", m_cnt), ("HIGHLIGHTER", hl_cnt)],
            key=lambda kv: kv[1],
        )[0]
        if dominant == "BLUE" and bw >= 70 and bh >= 70 and 0.72 <= (bw / float(max(bh, 1))) <= 1.38:
            blue_crop = (blue_mask[y:y1, x:x1].astype(np.uint8)) * 255
            seal_circles = cv2.HoughCircles(
                cv2.GaussianBlur(blue_crop, (5, 5), 1.0),
                cv2.HOUGH_GRADIENT,
                dp=1.2,
                minDist=max(30, min(bw, bh) // 2),
                param1=80,
                param2=24,
                minRadius=max(24, min(bw, bh) // 5),
                maxRadius=max(30, min(bw, bh) // 2 + 10),
            )
            if seal_circles is not None:
                continue
        raw_boxes.append((int(x), int(y), int(x1), int(y1), dominant))

    return merge_nearby_boxes(raw_boxes, pad_px=28)


def align_sl_to_approved_gray(app_gray: np.ndarray, sl_gray: np.ndarray) -> np.ndarray:
    """
    Attempt bounded global affine ECC alignment (~1-3% scan scale/shift) from SL onto
    Approved grayscale. Skips ECC on blank or low-correlation sheets and rejects
    implausible warps that would corrupt downstream tile diffing.
    """
    h, w = app_gray.shape[:2]
    ds = 0.25
    app_ds = cv2.resize(app_gray, (0, 0), fx=ds, fy=ds, interpolation=cv2.INTER_AREA)
    sl_ds = cv2.resize(sl_gray, (0, 0), fx=ds, fy=ds, interpolation=cv2.INTER_AREA)

    if min(app_ds.shape) < 32 or float(np.std(app_ds)) < 3.0 or float(np.std(sl_ds)) < 3.0:
        return sl_gray

    app_blur = 255.0 - cv2.GaussianBlur(app_ds, (11, 11), 0).astype(np.float32)
    sl_blur = 255.0 - cv2.GaussianBlur(sl_ds, (11, 11), 0).astype(np.float32)
    app_zm = app_blur - float(app_blur.mean())
    sl_zm = sl_blur - float(sl_blur.mean())
    denom = float(np.sqrt(np.sum(app_zm * app_zm) * np.sum(sl_zm * sl_zm)))
    if denom <= 1e-6 or float(np.sum(app_zm * sl_zm) / denom) < 0.18:
        return sl_gray

    try:
        warp_mat = np.eye(2, 3, dtype=np.float32)
        criteria = (cv2.TERM_CRITERIA_EPS | cv2.TERM_CRITERIA_COUNT, 25, 5e-4)
        cc, warp_mat = cv2.findTransformECC(
            app_ds, sl_ds, warp_mat, cv2.MOTION_AFFINE, criteria
        )
    except Exception:
        return sl_gray

    if cc < 0.30 or not bool(np.isfinite(warp_mat).all()):
        return sl_gray

    sx = float(np.hypot(warp_mat[0, 0], warp_mat[1, 0]))
    sy = float(np.hypot(warp_mat[0, 1], warp_mat[1, 1]))
    if not (0.90 <= sx <= 1.10 and 0.90 <= sy <= 1.10):
        return sl_gray
    if abs(float(warp_mat[0, 1])) > 0.12 or abs(float(warp_mat[1, 0])) > 0.12:
        return sl_gray
    if (
        abs(float(warp_mat[0, 2])) > app_ds.shape[1] * 0.15
        or abs(float(warp_mat[1, 2])) > app_ds.shape[0] * 0.15
    ):
        return sl_gray

    warp_full = warp_mat.copy()
    warp_full[0, 2] /= ds
    warp_full[1, 2] /= ds
    return cv2.warpAffine(
        sl_gray,
        warp_full,
        (w, h),
        flags=cv2.INTER_LINEAR + cv2.WARP_INVERSE_MAP,
        borderValue=255,
    )


def detect_black_crossout_diffs(
    app_bgr: np.ndarray,
    sl_bgr: np.ndarray,
    noise_mask: np.ndarray,
    existing_boxes: List[Tuple[int, int, int, int, str]],
) -> List[Tuple[int, int, int, int, str]]:
    """
    Region-anchored local translation alignment diff (4x3 grid tiles with +/-28px shift tolerance)
    to catch black-ink handwriting or scratched-out cross-out edits even when view positions shift.
    """
    h, w = app_bgr.shape[:2]
    sl_resized = cv2.resize(sl_bgr, (w, h), interpolation=cv2.INTER_AREA)

    app_gray = cv2.cvtColor(app_bgr, cv2.COLOR_BGR2GRAY)
    sl_gray = cv2.cvtColor(sl_resized, cv2.COLOR_BGR2GRAY)
    sl_gray = align_sl_to_approved_gray(app_gray, sl_gray)

    app_bin = cv2.adaptiveThreshold(
        app_gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 25, 14
    )
    sl_bin = cv2.adaptiveThreshold(
        sl_gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 25, 14
    )
    app_bin[noise_mask > 0] = 0

    diff_accum = np.zeros((h, w), dtype=np.uint8)
    grid_rows, grid_cols = 3, 4
    margin = 28

    for r in range(grid_rows):
        for c in range(grid_cols):
            y0 = int(r * h / grid_rows)
            y1 = int((r + 1) * h / grid_rows)
            x0 = int(c * w / grid_cols)
            x1 = int((c + 1) * w / grid_cols)

            app_tile = app_bin[y0:y1, x0:x1]
            if int(np.count_nonzero(app_tile)) < 120:
                continue

            sy0 = max(0, y0 - margin)
            sy1 = min(h, y1 + margin)
            sx0 = max(0, x0 - margin)
            sx1 = min(w, x1 + margin)
            sl_search = sl_bin[sy0:sy1, sx0:sx1]

            if (
                sl_search.shape[0] > app_tile.shape[0]
                and sl_search.shape[1] > app_tile.shape[1]
            ):
                res = cv2.matchTemplate(sl_search, app_tile, cv2.TM_CCOEFF_NORMED)
                _, max_val, _, max_loc = cv2.minMaxLoc(res)
                if max_val >= 0.18:
                    aligned_sl = sl_search[
                        max_loc[1] : max_loc[1] + app_tile.shape[0],
                        max_loc[0] : max_loc[0] + app_tile.shape[1],
                    ]
                else:
                    aligned_sl = sl_bin[y0:y1, x0:x1]
            else:
                aligned_sl = sl_bin[y0:y1, x0:x1]

            sl_dilated = cv2.dilate(
                aligned_sl, cv2.getStructuringElement(cv2.MORPH_RECT, (17, 17)), iterations=1
            )
            novel = cv2.bitwise_and(app_tile, cv2.bitwise_not(sl_dilated))
            h_lines = cv2.morphologyEx(
                novel, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (35, 1))
            )
            v_lines = cv2.morphologyEx(
                novel, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (1, 35))
            )
            novel = cv2.bitwise_and(novel, cv2.bitwise_not(cv2.bitwise_or(h_lines, v_lines)))
            novel = cv2.morphologyEx(
                novel,
                cv2.MORPH_OPEN,
                cv2.getStructuringElement(cv2.MORPH_RECT, (2, 2)),
            )
            diff_accum[y0:y1, x0:x1] = novel

    if int(np.count_nonzero(diff_accum)) < 180:
        return []

    grouped = cv2.dilate(
        diff_accum, cv2.getStructuringElement(cv2.MORPH_RECT, (15, 11)), iterations=2
    )
    _, _, stats, _ = cv2.connectedComponentsWithStats(grouped)

    candidates: List[Tuple[int, int, int, int, str]] = []
    for x, y, bw, bh in _filter_cc_boxes(
        stats,
        min_area=750,
        min_w=22,
        min_h=14,
        max_w=w * 0.35,
        max_h=h * 0.35,
    ):
        x1, y1 = x + bw, y + bh
        novel_px = int(np.count_nonzero(diff_accum[y:y1, x:x1]))
        if novel_px < 220:
            continue

        overlaps_existing = False
        for ex0, ey0, ex1, ey1, _ in existing_boxes:
            ix0, iy0 = max(x, ex0), max(y, ey0)
            ix1, iy1 = min(x1, ex1), min(y1, ey1)
            if ix1 > ix0 and iy1 > iy0:
                inter = (ix1 - ix0) * (iy1 - iy0)
                if inter / float(max(bw * bh, 1)) > 0.35:
                    overlaps_existing = True
                    break
        if not overlaps_existing:
            candidates.append((int(x), int(y), int(x1), int(y1), "BLACK_INK"))

    return merge_nearby_boxes(candidates, pad_px=22)
