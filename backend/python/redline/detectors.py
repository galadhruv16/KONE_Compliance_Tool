import math
from typing import Any, Dict, List, Optional, Tuple

import cv2
import fitz  # PyMuPDF
import numpy as np

from extractors.tokens import REV_MARKUP_SUBTYPES, transform_norm_rect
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
    Build a uint8 mask (255 = static border / grid bubble noise to ignore, 0 = drawable area).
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


def detect_digital_annotations(
    app_page: fitz.Page,
    rotation_deg: int,
    img_w: int,
    img_h: int,
) -> List[Dict[str, Any]]:
    """
    Extract native PDF annotations (FreeText, Text, Ink, Popup, Line, Highlight, StrikeOut, etc.)
    directly on an Approved PDF page while ignoring Links, Widgets, and AutoCAD SHX Square text boxes.
    """
    pw = max(float(app_page.rect.width), 1.0)
    ph = max(float(app_page.rect.height), 1.0)
    annots = list(app_page.annots() or [])
    if not annots:
        return []

    square_shx_or_cad = [
        a
        for a in annots
        if a.type
        and a.type[1] == "Square"
        and (
            "SHX" in str(a.info.get("subject") or "").upper()
            or "SHX" in str(a.info.get("title") or "").upper()
            or not str(a.info.get("title") or "").strip()
        )
    ]
    bulk_cad_square_mode = len(square_shx_or_cad) >= 30

    results: List[Dict[str, Any]] = []
    for annot in annots:
        subtype = str(annot.type[1]) if annot.type else "Unknown"
        if subtype in {"Link", "Widget"}:
            continue
        subj = str(annot.info.get("subject") or "").strip()
        title = str(annot.info.get("title") or "").strip()
        content = str(annot.info.get("content") or "").strip()

        is_shx = "SHX" in subj.upper() or "SHX" in title.upper()
        is_bulk_cad_square = (
            bulk_cad_square_mode and subtype == "Square" and not subj and (is_shx or not title)
        )
        if is_shx or is_bulk_cad_square:
            continue

        if subtype not in REV_MARKUP_SUBTYPES and subtype != "Square":
            continue
        if not content and subtype not in {"Ink", "Highlight", "StrikeOut", "Underline", "Square", "Circle", "Line"}:
            continue

        nx0, ny0, nx1, ny1 = transform_norm_rect(annot.rect * app_page.rotation_matrix, pw, ph, rotation_deg)
        x0 = max(0, int(round(nx0 * img_w)))
        y0 = max(0, int(round(ny0 * img_h)))
        x1 = min(img_w, max(x0 + 24, int(round(nx1 * img_w))))
        y1 = min(img_h, max(y0 + 24, int(round(ny1 * img_h))))

        results.append(
            {
                "box": (x0, y0, x1, y1, "DIGITAL"),
                "subtype": subtype,
                "author": title or None,
                "subject": subj or None,
                "content": content or f"[{subtype} digital markup]",
            }
        )

    return results


def detect_color_ink_regions(
    img_bgr: np.ndarray, noise_mask: np.ndarray
) -> List[Tuple[int, int, int, int, str]]:
    """
    Detect colored-ink markups (RED, BLUE, GREEN, PURPLE/violet, HIGHLIGHTER) inside drawable canvas.
    Circular seals are returned here so the pipeline can classify them into filteredNoise with crops preserved.
    """
    hsv = cv2.cvtColor(img_bgr, cv2.COLOR_BGR2HSV)
    h_ch, s_ch, v_ch = hsv[:, :, 0], hsv[:, :, 1], hsv[:, :, 2]
    active = noise_mask == 0

    red_mask = active & (((h_ch <= 11) | (h_ch >= 165)) & (s_ch >= 58) & (v_ch >= 45))
    hl_mask = active & ((h_ch >= 14) & (h_ch <= 34) & (s_ch >= 65) & (v_ch >= 110))
    green_mask = active & ((h_ch >= 35) & (h_ch <= 85) & (s_ch >= 55) & (v_ch >= 40))
    blue_mask = active & ((h_ch >= 90) & (h_ch <= 128) & (s_ch >= 52) & (v_ch >= 40))
    purple_mask = active & ((h_ch >= 129) & (h_ch < 165) & (s_ch >= 55) & (v_ch >= 40))

    combined = (red_mask | hl_mask | green_mask | blue_mask | purple_mask).astype(np.uint8) * 255
    if int(np.count_nonzero(combined)) < 60:
        return []

    kernel = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (11, 11))
    closed = cv2.dilate(combined, kernel, iterations=2)
    _, _, stats, _ = cv2.connectedComponentsWithStats(closed)

    raw_boxes: List[Tuple[int, int, int, int, str]] = []
    for x, y, bw, bh in _filter_cc_boxes(stats, min_area=160, min_w=10, min_h=10):
        x1, y1 = x + bw, y + bh
        r_cnt = int(np.count_nonzero(red_mask[y:y1, x:x1]))
        hl_cnt = int(np.count_nonzero(hl_mask[y:y1, x:x1]))
        g_cnt = int(np.count_nonzero(green_mask[y:y1, x:x1]))
        b_cnt = int(np.count_nonzero(blue_mask[y:y1, x:x1]))
        p_cnt = int(np.count_nonzero(purple_mask[y:y1, x:x1]))
        ink_total = r_cnt + hl_cnt + g_cnt + b_cnt + p_cnt
        if ink_total < 45:
            continue

        dominant = max(
            [
                ("RED", r_cnt),
                ("BLUE", b_cnt),
                ("GREEN", g_cnt),
                ("PURPLE", p_cnt),
                ("HIGHLIGHTER", hl_cnt),
            ],
            key=lambda kv: kv[1],
        )[0]
        raw_boxes.append((int(x), int(y), int(x1), int(y1), dominant))

    return merge_nearby_boxes(raw_boxes, pad_px=28)


def is_circular_seal_crop(img_bgr: np.ndarray, box: Tuple[int, int, int, int]) -> bool:
    """Return True if the tight bounding box contains a circular rubber approval seal."""
    x0, y0, x1, y1 = box
    bw, bh = x1 - x0, y1 - y0
    if bw < 64 or bh < 64:
        return False
    aspect = bw / float(max(bh, 1))
    if not (0.68 <= aspect <= 1.45):
        return False

    patch = img_bgr[y0:y1, x0:x1]
    hsv = cv2.cvtColor(patch, cv2.COLOR_BGR2HSV)
    color_mask = ((hsv[:, :, 1] >= 48) & (hsv[:, :, 2] >= 35)).astype(np.uint8) * 255
    if int(np.count_nonzero(color_mask)) >= 80:
        src = cv2.GaussianBlur(color_mask, (5, 5), 1.0)
    else:
        gray = cv2.cvtColor(patch, cv2.COLOR_BGR2GRAY)
        src = cv2.GaussianBlur(255 - gray, (5, 5), 1.0)

    circles = cv2.HoughCircles(
        src,
        cv2.HOUGH_GRADIENT,
        dp=1.2,
        minDist=max(30, min(bw, bh) // 2),
        param1=80,
        param2=24,
        minRadius=max(22, min(bw, bh) // 5),
        maxRadius=max(30, min(bw, bh) // 2 + 10),
    )
    return circles is not None


def detect_black_handwriting_regions(
    app_bgr: np.ndarray,
    noise_mask: np.ndarray,
    existing_boxes: List[Tuple[int, int, int, int, str]],
) -> List[Tuple[int, int, int, int, str]]:
    """
    Coordinate-free, SL-independent detector for black-ink handwritten comments and hand-drawn
    cross-outs using stroke morphology, thickness, height variance, and diagonal cross-stroke checks.
    Rejects straight H/V CAD linework, thin architectural hatching, and uniform printed CAD text.
    """
    h, w = app_bgr.shape[:2]
    gray = cv2.cvtColor(app_bgr, cv2.COLOR_BGR2GRAY)
    app_bin = cv2.adaptiveThreshold(
        gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 25, 16
    )

    hsv = cv2.cvtColor(app_bgr, cv2.COLOR_BGR2HSV)
    color_ink = ((hsv[:, :, 1] >= 48) & (hsv[:, :, 2] >= 35)).astype(np.uint8) * 255
    color_ink = cv2.dilate(color_ink, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)), iterations=1)

    app_bin[noise_mask > 0] = 0
    app_bin[color_ink > 0] = 0
    for ex0, ey0, ex1, ey1, _ in existing_boxes:
        app_bin[max(0, ey0 - 8) : min(h, ey1 + 8), max(0, ex0 - 8) : min(w, ex1 + 8)] = 0

    h_lines = cv2.morphologyEx(app_bin, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (27, 1)))
    v_lines = cv2.morphologyEx(app_bin, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (1, 27)))
    hv_mask = cv2.dilate(cv2.bitwise_or(h_lines, v_lines), cv2.getStructuringElement(cv2.MORPH_RECT, (3, 3)))
    rem = cv2.bitwise_and(app_bin, cv2.bitwise_not(hv_mask))
    rem = cv2.morphologyEx(rem, cv2.MORPH_OPEN, cv2.getStructuringElement(cv2.MORPH_RECT, (2, 2)))

    if int(np.count_nonzero(rem)) < 140:
        return []

    grouped = cv2.dilate(rem, cv2.getStructuringElement(cv2.MORPH_RECT, (15, 11)), iterations=1)
    _, _, stats, _ = cv2.connectedComponentsWithStats(grouped)

    candidates: List[Tuple[int, int, int, int, str]] = []
    for x, y, bw, bh in _filter_cc_boxes(
        stats,
        min_area=320,
        min_w=24,
        min_h=16,
        max_w=w * 0.35,
        max_h=h * 0.30,
    ):
        x1, y1 = x + bw, y + bh
        sub = rem[y:y1, x:x1]
        fg_cnt = int(np.count_nonzero(sub))
        if fg_cnt < 140:
            continue
        density = fg_cnt / float(max(bw * bh, 1))
        if not (0.03 <= density <= 0.65):
            continue

        dist = cv2.distanceTransform((sub > 0).astype(np.uint8), cv2.DIST_L2, 3)
        fg_dists = dist[sub > 0]
        mean_radius = float(np.mean(fg_dists))
        p75_radius = float(np.percentile(fg_dists, 75))

        # Check diagonal cross-out / X-mark strokes
        min_len = max(24, int(min(bw, bh) * 0.24))
        lines = cv2.HoughLinesP(
            sub, 1, np.pi / 180.0, threshold=24, minLineLength=min_len, maxLineGap=6
        )
        diag_angles: List[float] = []
        max_diag_len = 0.0
        if lines is not None:
            for seg in lines[:, 0]:
                lx1, ly1, lx2, ly2 = int(seg[0]), int(seg[1]), int(seg[2]), int(seg[3])
                deg = math.degrees(math.atan2(ly2 - ly1, lx2 - lx1))
                abs_deg = abs(deg)
                if (18.0 <= abs_deg <= 72.0) or (108.0 <= abs_deg <= 162.0):
                    diag_angles.append(deg)
                    seg_len = math.hypot(lx2 - lx1, ly2 - ly1)
                    if seg_len > max_diag_len:
                        max_diag_len = seg_len

        has_x_cross = False
        if len(diag_angles) >= 2:
            for i in range(len(diag_angles)):
                for j in range(i + 1, len(diag_angles)):
                    diff_ang = abs(diag_angles[i] - diag_angles[j])
                    if 25.0 <= diff_ang <= 155.0:
                        has_x_cross = True
                        break
                if has_x_cross:
                    break

        is_bold_crossout = has_x_cross or (
            len(diag_angles) in {1, 2, 3}
            and max_diag_len >= max(34.0, min(bw, bh) * 0.30)
            and mean_radius >= 1.40
        )

        # Measure component height variance & organic stroke irregularity vs uniform printed CAD text
        _, _, sub_stats, _ = cv2.connectedComponentsWithStats((sub > 0).astype(np.uint8))
        heights = [
            int(sub_stats[idx, cv2.CC_STAT_HEIGHT])
            for idx in range(1, sub_stats.shape[0])
            if int(sub_stats[idx, cv2.CC_STAT_AREA]) >= 12
        ]
        cv_h = 0.0
        if len(heights) >= 2:
            mean_h = float(np.mean(heights))
            if mean_h > 0:
                cv_h = float(np.std(heights)) / mean_h

        is_thick_handwriting = (
            mean_radius >= 1.45
            and p75_radius >= 1.85
            and (cv_h >= 0.20 or (len(heights) >= 3 and bw >= 38))
        )

        if is_bold_crossout or is_thick_handwriting:
            candidates.append((int(x), int(y), int(x1), int(y1), "BLACK_INK"))

    return merge_nearby_boxes(candidates, pad_px=22)
