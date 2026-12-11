import re
from pathlib import Path
from typing import Any, Optional, Tuple

import cv2
import numpy as np

from pdf_utils import save_bgr_png
from redline.filters import run_ocr_on_crop


def prepare_sl_match_surfaces(
    sl_bgr: np.ndarray,
) -> Tuple[np.ndarray, np.ndarray, np.ndarray]:
    """
    Precompute full-resolution binary, soft blurred full-res, and 0.5x downsampled
    surfaces for fast whole-sheet CAD block template matching.
    """
    sh, sw = sl_bgr.shape[:2]
    sl_gray = cv2.cvtColor(sl_bgr, cv2.COLOR_BGR2GRAY)
    sl_bin = cv2.adaptiveThreshold(
        sl_gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 25, 14
    )
    top_m = int(round(sh * 0.048))
    bot_m = int(round(sh * 0.952))
    left_m = int(round(sw * 0.042))
    right_m = int(round(sw * 0.958))
    sl_bin[:top_m, :] = 0
    sl_bin[bot_m:, :] = 0
    sl_bin[:, :left_m] = 0
    sl_bin[:, right_m:] = 0

    sl_soft = cv2.GaussianBlur(sl_bin, (5, 5), 1.1)
    sl_soft_ds = cv2.resize(sl_soft, (0, 0), fx=0.5, fy=0.5, interpolation=cv2.INTER_AREA)
    return sl_bin, sl_soft, sl_soft_ds


def _app_crop_clean_bin(app_crop: np.ndarray, strip_color_ink: bool) -> np.ndarray:
    gray = cv2.cvtColor(app_crop, cv2.COLOR_BGR2GRAY)
    app_bin = cv2.adaptiveThreshold(
        gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 25, 14
    )
    if strip_color_ink:
        hsv = cv2.cvtColor(app_crop, cv2.COLOR_BGR2HSV)
        ink = (hsv[:, :, 1] >= 52) & (hsv[:, :, 2] >= 40)
        app_bin[ink] = 0
    return app_bin


def find_aligned_sl_box(
    app_crop: np.ndarray,
    sl_bgr: np.ndarray,
    sl_surfaces: Tuple[np.ndarray, np.ndarray, np.ndarray],
    det_kind: str,
    app_orig_box: Tuple[int, int, int, int],
    ocr_engine: Any,
) -> Tuple[Optional[Tuple[int, int, int, int]], float]:
    """
    Search the entire paired SL page for the CAD block matching `app_crop` even if it
    relocated by 50-800px between SL and Approved revisions, validating distant jumps
    against tight structural overlap or shared OCR tokens so novel words never snap
    to unrelated distant labels.
    """
    ch, cw = app_crop.shape[:2]
    sh, sw = sl_bgr.shape[:2]
    if cw >= sw or ch >= sh or cw < 32 or ch < 32:
        return (None, 0.0)

    app_bin = _app_crop_clean_bin(app_crop, strip_color_ink=(det_kind == "COLOR_INK_HSV"))
    if int(np.count_nonzero(app_bin)) < 110:
        return (None, 0.0)

    sl_bin_full, sl_soft, sl_soft_ds = sl_surfaces
    app_soft = cv2.GaussianBlur(app_bin, (5, 5), 1.1)
    app_ds = cv2.resize(app_soft, (0, 0), fx=0.5, fy=0.5, interpolation=cv2.INTER_AREA)
    dsh, dsw = sl_soft_ds.shape[:2]

    best_coarse_val = -1.0
    best_coarse_loc = (0, 0)
    best_scale = 1.0
    for sc in (1.0, 0.98, 1.02):
        tw = max(8, int(round(app_ds.shape[1] * sc)))
        th = max(8, int(round(app_ds.shape[0] * sc)))
        if tw >= dsw or th >= dsh:
            continue
        tmpl = app_ds if sc == 1.0 else cv2.resize(app_ds, (tw, th), interpolation=cv2.INTER_AREA)
        if float(np.std(tmpl)) < 2.0:
            continue
        res = cv2.matchTemplate(sl_soft_ds, tmpl, cv2.TM_CCOEFF_NORMED)
        _, max_val, _, max_loc = cv2.minMaxLoc(res)
        if max_val > best_coarse_val:
            best_coarse_val = float(max_val)
            best_coarse_loc = (int(max_loc[0]), int(max_loc[1]))
            best_scale = sc
        if sc == 1.0 and best_coarse_val >= 0.55:
            break

    if best_coarse_val < 0.28:
        return (None, best_coarse_val)

    cx0 = int(round(best_coarse_loc[0] * 2.0))
    cy0 = int(round(best_coarse_loc[1] * 2.0))
    refine_pad = 20
    rx0 = max(0, cx0 - refine_pad)
    ry0 = max(0, cy0 - refine_pad)
    rx1 = min(sw, cx0 + cw + refine_pad)
    ry1 = min(sh, cy0 + ch + refine_pad)
    if (rx1 - rx0) >= cw and (ry1 - ry0) >= ch:
        tmpl_1x = (
            app_soft
            if best_scale == 1.0
            else cv2.resize(app_soft, (cw, ch), interpolation=cv2.INTER_AREA)
        )
        res_1x = cv2.matchTemplate(sl_soft[ry0:ry1, rx0:rx1], tmpl_1x, cv2.TM_CCOEFF_NORMED)
        _, ref_val, _, ref_loc = cv2.minMaxLoc(res_1x)
        sx0 = max(0, min(sw - cw, rx0 + int(ref_loc[0])))
        sy0 = max(0, min(sh - ch, ry0 + int(ref_loc[1])))
        final_val = float(max(best_coarse_val, ref_val))
    else:
        sx0 = max(0, min(sw - cw, cx0))
        sy0 = max(0, min(sh - ch, cy0))
        final_val = best_coarse_val

    if final_val < 0.34:
        return (None, final_val)

    px0, py0 = app_orig_box[0], app_orig_box[1]
    if abs(sx0 - px0) > 65 or abs(sy0 - py0) > 65:
        sl_patch_bin = sl_bin_full[sy0 : sy0 + ch, sx0 : sx0 + cw]
        k5 = cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5))
        app_fg = max(int(np.count_nonzero(app_bin)), 1)
        sl_fg = max(int(np.count_nonzero(sl_patch_bin)), 1)
        app_tight = float(np.count_nonzero(cv2.bitwise_and(app_bin, cv2.dilate(sl_patch_bin, k5)))) / float(app_fg)
        sl_tight = float(np.count_nonzero(cv2.bitwise_and(sl_patch_bin, cv2.dilate(app_bin, k5)))) / float(sl_fg)

        app_t, _, _ = run_ocr_on_crop(ocr_engine, app_crop)
        sl_t, _, _ = run_ocr_on_crop(ocr_engine, sl_bgr[sy0 : sy0 + ch, sx0 : sx0 + cw])
        app_w = {t for t in re.findall(r"[A-Z0-9]{2,}", app_t.upper()) if len(set(t)) > 1}
        sl_w = {t for t in re.findall(r"[A-Z0-9]{2,}", sl_t.upper()) if len(set(t)) > 1}
        shared_tokens = bool(app_w & sl_w) or any(
            w.endswith("V") and w[:-1] in sl_w for w in app_w
        )
        if app_w and sl_w and not shared_tokens:
            return (None, 0.0)
        if not shared_tokens and not (app_tight >= 0.52 and sl_tight >= 0.58):
            return (None, 0.0)

    return ((sx0, sy0, sx0 + cw, sy0 + ch), final_val)


def evaluate_aligned_residual(
    ocr_engine: Any,
    app_crop: np.ndarray,
    sl_crop: np.ndarray,
    match_score: float,
    app_ocr_txt: str = "",
) -> Tuple[bool, str, Optional[str]]:
    """
    Compare aligned Approved vs SL crops pixel-for-pixel (with +/-4px jitter tolerance)
    to filter relocated identical CAD blocks and verification checkmarks while rescuing
    and OCR'ing genuine added handwritten notes or cross-outs cleanly.
    """
    if match_score < 0.34 or app_crop.shape[:2] != sl_crop.shape[:2]:
        return (False, "", None)

    app_bin = _app_crop_clean_bin(app_crop, strip_color_ink=False)
    sl_bin = _app_crop_clean_bin(sl_crop, strip_color_ink=False)

    k9 = cv2.getStructuringElement(cv2.MORPH_RECT, (9, 9))
    k2 = cv2.getStructuringElement(cv2.MORPH_RECT, (2, 2))
    sl_dil = cv2.dilate(sl_bin, k9, iterations=1)
    app_dil = cv2.dilate(app_bin, k9, iterations=1)

    app_only = cv2.morphologyEx(cv2.bitwise_and(app_bin, cv2.bitwise_not(sl_dil)), cv2.MORPH_OPEN, k2)
    sl_only = cv2.morphologyEx(cv2.bitwise_and(sl_bin, cv2.bitwise_not(app_dil)), cv2.MORPH_OPEN, k2)

    sl_fg = max(int(np.count_nonzero(sl_bin)), 1)
    app_fg = max(int(np.count_nonzero(app_bin)), 1)
    sl_matched_ratio = float(np.count_nonzero(cv2.bitwise_and(sl_bin, app_dil))) / float(sl_fg)
    app_matched_ratio = float(np.count_nonzero(cv2.bitwise_and(app_bin, sl_dil))) / float(app_fg)
    if sl_matched_ratio < 0.70 or app_matched_ratio < 0.55:
        return (False, "", None)

    app_only_px = int(np.count_nonzero(app_only))
    sl_only_px = int(np.count_nonzero(sl_only))

    sl_crop_txt, _, _ = run_ocr_on_crop(ocr_engine, sl_crop)
    sl_crop_words = set(re.findall(r"[A-Z0-9]{2,}", sl_crop_txt.upper()))
    app_crop_words = [
        w for w in re.findall(r"[A-Z]{3,}", app_ocr_txt.upper()) if len(set(w)) > 1
    ]
    novel_app_words = [
        w
        for w in app_crop_words
        if w not in sl_crop_words
        and not (w.endswith("V") and w[:-1] in sl_crop_words)
        and w not in sl_crop_txt.upper()
    ]

    if (
        not novel_app_words
        and app_only_px < max(90, int(app_fg * 0.08))
        and sl_only_px < max(90, int(sl_fg * 0.08))
    ):
        return (True, f"Aligned CAD block matches SL ({match_score:.2f})", None)

    res_vis = np.full_like(app_crop, 255)
    app_only_thick = cv2.dilate(app_only, k2, iterations=1)
    res_vis[app_only_thick > 0] = (0, 0, 0)
    res_txt, _, _ = run_ocr_on_crop(ocr_engine, res_vis)
    res_words = [
        w
        for w in re.findall(r"[A-Za-z]{3,}", res_txt)
        if w.upper() not in {"LCS", "LCSV", "HLI", "HLIV", "COP", "LOP"} and len(set(w.upper())) > 1
    ]
    res_nums = re.findall(r"\d{3,}", res_txt)

    if res_words or res_nums:
        clean_parts = [
            ln.strip()
            for ln in res_txt.split(" | ")
            if len(re.findall(r"[A-Za-z]{3,}", ln)) >= 1 or len(re.findall(r"\d{3,}", ln)) >= 1
        ]
        clean_res = " | ".join(clean_parts) if len(res_words) >= 2 and clean_parts else None
        return (False, "", clean_res)

    if (
        sl_matched_ratio >= 0.72
        and app_matched_ratio >= 0.68
        and sl_only_px < 260
        and app_only_px <= 1400
    ):
        return (
            True,
            f"Relocated CAD block matches SL with verification tick only ({app_only_px}px residual)",
            None,
        )

    grouped = cv2.dilate(app_only, cv2.getStructuringElement(cv2.MORPH_RECT, (5, 5)), iterations=1)
    num_ccs, _, stats, _ = cv2.connectedComponentsWithStats(grouped)
    meaningful_w = 0
    meaningful_h = 0
    meaningful_cnt = 0
    for idx in range(1, num_ccs):
        area = int(stats[idx, cv2.CC_STAT_AREA])
        bw = int(stats[idx, cv2.CC_STAT_WIDTH])
        bh = int(stats[idx, cv2.CC_STAT_HEIGHT])
        if area >= 45:
            meaningful_cnt += 1
            meaningful_w = max(meaningful_w, bw)
            meaningful_h = max(meaningful_h, bh)

    if (
        sl_only_px < 240
        and app_only_px <= 900
        and meaningful_cnt <= 6
        and meaningful_w <= 130
        and meaningful_h <= 95
    ):
        return (
            True,
            f"Relocated CAD block with verification checkmark only ({app_only_px}px residual)",
            None,
        )

    return (False, "", None)


def save_padded_crop_pair(
    app_bgr: np.ndarray,
    sl_bgr: Optional[np.ndarray],
    box: Tuple[int, int, int, int],
    crops_dir: Path,
    base_name: str,
    det_kind: str = "BLACK_CROSSOUT_DIFF",
    sl_surfaces: Optional[Tuple[np.ndarray, np.ndarray, np.ndarray]] = None,
    ocr_engine: Optional[Any] = None,
) -> Tuple[
    Tuple[float, float, float, float],
    Optional[Tuple[float, float, float, float]],
    str,
    Optional[str],
    np.ndarray,
    Optional[np.ndarray],
    float,
]:
    h, w = app_bgr.shape[:2]
    x0, y0, x1, y1 = box
    pad_x = max(55, int(w * 0.04))
    pad_y = max(45, int(h * 0.04))

    px0 = max(0, x0 - pad_x)
    py0 = max(0, y0 - pad_y)
    px1 = min(w, x1 + pad_x)
    py1 = min(h, y1 + pad_y)

    if (px1 - px0) < 220:
        extra = (220 - (px1 - px0)) // 2
        px0 = max(0, px0 - extra)
        px1 = min(w, px1 + extra)
    if (py1 - py0) < 140:
        extra = (140 - (py1 - py0)) // 2
        py0 = max(0, py0 - extra)
        py1 = min(h, py1 + extra)

    app_crop = app_bgr[py0:py1, px0:px1]
    app_filename = f"{base_name}_app.png"
    if not save_bgr_png(app_crop, crops_dir / app_filename):
        raise RuntimeError(f"Failed to encode crop PNG: {app_filename}")

    sl_crop: Optional[np.ndarray] = None
    sl_filename: Optional[str] = None
    sl_rect_norm: Optional[Tuple[float, float, float, float]] = None
    match_score = 0.0

    if sl_bgr is not None:
        sh, sw = sl_bgr.shape[:2]
        matched_box: Optional[Tuple[int, int, int, int]] = None
        if sl_surfaces is not None and ocr_engine is not None:
            matched_box, match_score = find_aligned_sl_box(
                app_crop,
                sl_bgr,
                sl_surfaces,
                det_kind,
                (px0, py0, px1, py1),
                ocr_engine,
            )

        if matched_box is not None:
            sx0, sy0, sx1, sy1 = matched_box
        else:
            sx0 = max(0, min(sw - 1, int(round(px0 * sw / float(w)))))
            sy0 = max(0, min(sh - 1, int(round(py0 * sh / float(h)))))
            sx1 = max(sx0 + 1, min(sw, int(round(px1 * sw / float(w)))))
            sy1 = max(sy0 + 1, min(sh, int(round(py1 * sh / float(h)))))

        sl_crop = sl_bgr[sy0:sy1, sx0:sx1]
        sl_filename = f"{base_name}_sl.png"
        if not save_bgr_png(sl_crop, crops_dir / sl_filename):
            raise RuntimeError(f"Failed to encode crop PNG: {sl_filename}")
        sl_rect_norm = (
            round(sx0 / float(sw), 4),
            round(sy0 / float(sh), 4),
            round(sx1 / float(sw), 4),
            round(sy1 / float(sh), 4),
        )

    rect_norm = (
        round(px0 / float(w), 4),
        round(py0 / float(h), 4),
        round(px1 / float(w), 4),
        round(py1 / float(h), 4),
    )
    return rect_norm, sl_rect_norm, app_filename, sl_filename, app_crop, sl_crop, match_score
