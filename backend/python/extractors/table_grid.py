from typing import Any, Dict, List, Optional, Tuple

import cv2
import fitz  # PyMuPDF
import numpy as np

from extractors.tokens import render_crop_bgr, transform_norm_point


def _cluster_1d(vals: List[float], tol: float) -> List[float]:
    if not vals:
        return []
    pts = sorted(vals)
    groups: List[List[float]] = [[pts[0]]]
    for v in pts[1:]:
        if v - groups[-1][-1] <= tol:
            groups[-1].append(v)
        else:
            groups.append([v])
    return [sum(g) / len(g) for g in groups]


def _analyze_segments(
    h_segs: List[Tuple[float, float, float]],
    v_segs: List[Tuple[float, float, float]],
) -> Dict[str, Any]:
    """
    Group orthogonal line segments `(x0, x1, y)` and `(y0, y1, x)` into candidate
    table grids (`colXs`, `rowYs`, `bbox`) and detect any bottom-right title block.
    All coordinates are upright normalized `[0..1]`.
    """
    # Drop full-sheet border frame lines spanning almost the entire canvas
    clean_h = [
        (max(0.0, min(1.0, min(x0, x1))), max(0.0, min(1.0, max(x0, x1))), max(0.0, min(1.0, y)))
        for x0, x1, y in h_segs
        if abs(x1 - x0) >= 0.025 and not (abs(x1 - x0) > 0.92 and (y <= 0.03 or y >= 0.97))
    ]
    clean_v = [
        (max(0.0, min(1.0, min(y0, y1))), max(0.0, min(1.0, max(y0, y1))), max(0.0, min(1.0, x)))
        for y0, y1, x in v_segs
        if abs(y1 - y0) >= 0.015 and not (abs(y1 - y0) > 0.90 and (x <= 0.03 or x >= 0.97))
    ]

    # Cluster medium/long horizontal segments by matching horizontal span (x0, x1)
    # to recover multi-row tables anywhere on the sheet.
    long_h = [seg for seg in clean_h if (seg[1] - seg[0]) >= 0.12]
    span_groups: List[List[Tuple[float, float, float]]] = []
    for seg in sorted(long_h, key=lambda s: (s[0], s[2])):
        placed = False
        for grp in span_groups:
            gx0 = sum(s[0] for s in grp) / len(grp)
            gx1 = sum(s[1] for s in grp) / len(grp)
            inter = min(gx1, seg[1]) - max(gx0, seg[0])
            min_w = min(gx1 - gx0, seg[1] - seg[0])
            if (
                min_w > 1e-6
                and inter / min_w >= 0.68
                and abs(gx0 - seg[0]) <= 0.06
                and abs(gx1 - seg[1]) <= 0.10
            ):
                grp.append(seg)
                placed = True
                break
        if not placed:
            span_groups.append([seg])

    tables: List[Dict[str, Any]] = []
    for grp in span_groups:
        row_ys = _cluster_1d([s[2] for s in grp], tol=0.004)
        if len(row_ys) < 4:
            continue

        # Reject isolated multi-band stacks with huge empty gaps (> 0.16) by splitting
        y_bands: List[List[float]] = [[row_ys[0]]]
        for ry in row_ys[1:]:
            if ry - y_bands[-1][-1] <= 0.12:
                y_bands[-1].append(ry)
            else:
                y_bands.append([ry])

        for band_ys in y_bands:
            if len(band_ys) < 4:
                continue
            ty0, ty1 = band_ys[0], band_ys[-1]
            if ty1 - ty0 < 0.06:
                continue
            band_segs = [s for s in grp if ty0 - 0.005 <= s[2] <= ty1 + 0.005]
            tx0 = min(s[0] for s in band_segs)
            tx1 = max(s[1] for s in band_segs)
            if tx1 - tx0 < 0.14:
                continue

            # Gather vertical grid lines intersecting this band horizontally & vertically
            cand_vx = [tx0, tx1]
            for vy0, vy1, vx in clean_v:
                if tx0 - 0.012 <= vx <= tx1 + 0.012:
                    v_overlap = min(vy1, ty1) - max(vy0, ty0)
                    if v_overlap >= min(0.06, 0.18 * (ty1 - ty0)):
                        cand_vx.append(vx)
            col_xs = _cluster_1d(cand_vx, tol=0.008)
            if len(col_xs) < 3:
                continue

            # Also merge shorter internal horizontal borders inside [tx0..tx1, ty0..ty1]
            inner_ys = list(band_ys)
            for hx0, hx1, hy in clean_h:
                if (
                    ty0 - 0.004 <= hy <= ty1 + 0.004
                    and hx0 >= tx0 - 0.012
                    and hx1 <= tx1 + 0.012
                    and (hx1 - hx0) >= 0.25 * (tx1 - tx0)
                ):
                    inner_ys.append(hy)
            refined_row_ys = _cluster_1d(inner_ys, tol=0.004)
            if len(refined_row_ys) < 4:
                continue

            tables.append(
                {
                    "bbox": (
                        round(col_xs[0], 5),
                        round(refined_row_ys[0], 5),
                        round(col_xs[-1], 5),
                        round(refined_row_ys[-1], 5),
                    ),
                    "colXs": [round(x, 5) for x in col_xs],
                    "rowYs": [round(y, 5) for y in refined_row_ys],
                    "rows": len(refined_row_ys) - 1,
                    "cols": len(col_xs) - 1,
                }
            )

    # Identify bottom-right / bottom-edge title block grid cluster
    tb_h = [s for s in clean_h if s[1] >= 0.48 and s[2] >= 0.62 and (s[1] - s[0]) >= 0.06]
    tb_v = [s for s in clean_v if s[2] >= 0.44 and s[1] >= 0.65 and (s[1] - s[0]) >= 0.025]
    title_block_bbox: Optional[Tuple[float, float, float, float]] = None
    if len(tb_h) >= 3 and len(tb_v) >= 2:
        xs = [s[0] for s in tb_h] + [s[1] for s in tb_h] + [s[2] for s in tb_v]
        ys = [s[2] for s in tb_h] + [s[0] for s in tb_v] + [s[1] for s in tb_v]
        bx0, bx1 = max(0.35, min(xs)), min(0.998, max(xs))
        by0, by1 = max(0.60, min(ys)), min(0.998, max(ys))
        if 0.14 <= (bx1 - bx0) <= 0.65 and 0.05 <= (by1 - by0) <= 0.38:
            title_block_bbox = (round(bx0, 4), round(by0, 4), round(bx1, 4), round(by1, 4))

    return {
        "tables": tables,
        "titleBlockBbox": title_block_bbox,
    }


def extract_vector_table_cells(
    page: fitz.Page, rotation_deg: int = 0
) -> Dict[str, Any]:
    """
    Detect vector horizontal/vertical gridlines via page.get_drawings() and return
    upright normalized table grids and title-block bounds.
    """
    w = max(float(page.rect.width), 1.0)
    h = max(float(page.rect.height), 1.0)
    h_segs: List[Tuple[float, float, float]] = []
    v_segs: List[Tuple[float, float, float]] = []

    def add_seg(p0x: float, p0y: float, p1x: float, p1y: float) -> None:
        ux0, uy0 = transform_norm_point(p0x / w, p0y / h, rotation_deg)
        ux1, uy1 = transform_norm_point(p1x / w, p1y / h, rotation_deg)
        dx = abs(ux1 - ux0)
        dy = abs(uy1 - uy0)
        if dy <= 0.004 and dx >= 0.025:
            h_segs.append((min(ux0, ux1), max(ux0, ux1), (uy0 + uy1) * 0.5))
        elif dx <= 0.004 and dy >= 0.015:
            v_segs.append((min(uy0, uy1), max(uy0, uy1), (ux0 + ux1) * 0.5))

    for d in page.get_drawings() or []:
        for item in d.get("items") or []:
            if not item:
                continue
            op = item[0]
            if op == "l" and len(item) >= 3:
                p1, p2 = item[1], item[2]
                add_seg(float(p1.x), float(p1.y), float(p2.x), float(p2.y))
            elif op == "re" and len(item) >= 2:
                rect = item[1]
                add_seg(rect.x0, rect.y0, rect.x1, rect.y0)
                add_seg(rect.x0, rect.y1, rect.x1, rect.y1)
                add_seg(rect.x0, rect.y0, rect.x0, rect.y1)
                add_seg(rect.x1, rect.y0, rect.x1, rect.y1)

    res = _analyze_segments(h_segs, v_segs)
    res["source"] = "VECTOR"
    return res


def extract_raster_table_cells(bgr: np.ndarray) -> Dict[str, Any]:
    """
    Detect orthogonal table gridlines from an upright normalized BGR page image via
    morphological horizontal/vertical line opening and return candidate grids + title-block bbox.
    """
    if bgr is None or bgr.size == 0:
        return {"tables": [], "titleBlockBbox": None, "source": "RASTER"}

    ih, iw = bgr.shape[:2]
    gray = cv2.cvtColor(bgr, cv2.COLOR_BGR2GRAY) if bgr.ndim == 3 else bgr
    dark = (gray < 205).astype(np.uint8) * 255

    hk_len = max(28, iw // 42)
    vk_len = max(20, ih // 52)
    h_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (hk_len, 1))
    v_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (1, vk_len))

    h_lines = cv2.morphologyEx(dark, cv2.MORPH_OPEN, h_kernel, iterations=1)
    v_lines = cv2.morphologyEx(dark, cv2.MORPH_OPEN, v_kernel, iterations=1)

    h_segs: List[Tuple[float, float, float]] = []
    v_segs: List[Tuple[float, float, float]] = []

    num_h, _, h_stats, _ = cv2.connectedComponentsWithStats(h_lines, connectivity=8)
    for idx in range(1, num_h):
        x, y, bw, bh, _ = [int(v) for v in h_stats[idx]]
        if bw / max(iw, 1) >= 0.025 and bh <= max(8, ih // 80):
            h_segs.append((float(x) / float(iw), float(x + bw) / float(iw), float(y + bh * 0.5) / float(ih)))

    num_v, _, v_stats, _ = cv2.connectedComponentsWithStats(v_lines, connectivity=8)
    for idx in range(1, num_v):
        x, y, bw, bh, _ = [int(v) for v in v_stats[idx]]
        if bh / max(ih, 1) >= 0.015 and bw <= max(8, iw // 80):
            v_segs.append((float(y) / float(ih), float(y + bh) / float(ih), float(x + bw * 0.5) / float(iw)))

    res = _analyze_segments(h_segs, v_segs)
    res["source"] = "RASTER"
    return res


def _pick_spec_table_grid(analysis: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    tables = analysis.get("tables") or []
    candidates: List[Tuple[float, Dict[str, Any]]] = []
    for tbl in tables:
        gx0, gy0, gx1, gy1 = tbl["bbox"]
        # Exclude bottom-right title blocks (small grids near bottom-right corner)
        if gy0 >= 0.65 and gx0 >= 0.45 and (tbl["rows"] < 6 or gy1 >= 0.93):
            continue
        # G-Sheet spec tables sit anywhere from top through bottom-shifted layouts with >= 4 rows & >= 2 columns
        if gy0 > 0.72 or tbl["rows"] < 4 or tbl["cols"] < 2:
            continue
        score = tbl["rows"] * 2.0 + tbl["cols"] * 1.5 - gy0 * 8.0
        candidates.append((score, tbl))

    if not candidates:
        return None
    candidates.sort(key=lambda item: item[0], reverse=True)
    best = dict(candidates[0][1])
    best["source"] = analysis.get("source", "RASTER")
    return best


def find_spec_table_grid(
    page: fitz.Page,
    rotation_deg: int,
    skew_deg: float,
    bgr_coarse: Optional[np.ndarray] = None,
) -> Optional[Dict[str, Any]]:
    """
    Locate a G-Sheet specification table grid anywhere on the page using vector
    paths first, falling back to morphological raster grid detection.
    """
    vec_analysis = extract_vector_table_cells(page, rotation_deg)
    vec_best = _pick_spec_table_grid(vec_analysis)
    if vec_best is not None:
        return vec_best

    bgr = (
        bgr_coarse
        if bgr_coarse is not None
        else render_crop_bgr(
            page, (0.0, 0.0, 1.0, 1.0), rotation_deg, skew_deg, scale=2.0, max_side=2000
        )
    )
    raster_analysis = extract_raster_table_cells(bgr)
    return _pick_spec_table_grid(raster_analysis)
