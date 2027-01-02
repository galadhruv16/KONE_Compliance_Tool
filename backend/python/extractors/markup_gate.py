from typing import Any, Dict, List, Optional, Tuple

import fitz  # PyMuPDF

from redline.detectors import (
    build_noise_mask_and_log,
    detect_color_ink_regions,
    detect_digital_annotations,
    is_circular_seal_crop,
    merge_nearby_boxes,
    render_upright_bgr,
)
from redline.filters import compute_location_label


_OVERLAP_MARGIN_NORM = 0.035
_ADOBE_VISUAL_SUBTYPES = {"Ink", "Circle", "Polygon", "PolyLine", "StrikeOut", "Highlight"}


def _rects_intersect(
    a: Tuple[float, float, float, float],
    b: Tuple[float, float, float, float],
    margin: float = 0.0,
) -> bool:
    return (
        (a[0] - margin) <= b[2]
        and (a[2] + margin) >= b[0]
        and (a[1] - margin) <= b[3]
        and (a[3] + margin) >= b[1]
    )


def _norm_box(
    box: Tuple[int, int, int, int], img_w: int, img_h: int
) -> List[float]:
    w = max(float(img_w), 1.0)
    h = max(float(img_h), 1.0)
    return [
        round(max(0.0, min(1.0, box[0] / w)), 4),
        round(max(0.0, min(1.0, box[1] / h)), 4),
        round(max(0.0, min(1.0, box[2] / w)), 4),
        round(max(0.0, min(1.0, box[3] / h)), 4),
    ]


def _append_note(entry: Dict[str, Any], note: str) -> None:
    existing = str(entry.get("verificationNote") or "").strip()
    if note in existing:
        return
    entry["verificationNote"] = f"{existing}; {note}" if existing else note


def scan_page_visual_markups(
    page: fitz.Page,
    rotation_deg: int,
    skew_deg: float,
    page_number: int,
    spec_params: List[Dict[str, Any]],
    dimension_callouts: List[Dict[str, Any]],
    slot: str = "approvedPdf",
    max_side: int = 1800,
) -> List[Dict[str, Any]]:
    """
    Detect non-seal multi-color pen ink (RED/BLUE/PURPLE/GREEN/HIGHLIGHTER) and
    clustered Adobe visual annotations (Ink/Circle/Polygon/PolyLine/StrikeOut/Highlight)
    on Approved PDF pages.

    Hard safety lock (DEC-011): any extracted spec/dimension whose rectNorm overlaps
    a detected markup bbox (expanded by 0.035) is forced to NEEDS_VERIFICATION so
    it can never silently clear as MATCH.
    """
    if slot != "approvedPdf":
        return []

    img_bgr = render_upright_bgr(page, rotation_deg, skew_deg, max_side=max_side)
    img_h, img_w = img_bgr.shape[:2]
    if img_h <= 0 or img_w <= 0:
        return []

    markups: List[Dict[str, Any]] = []
    seq = 0

    # 1. Clustered Adobe visual markups (especially empty-content Ink / Circle / Polygon strokes).
    raw_digital = detect_digital_annotations(page, rotation_deg, img_w, img_h)
    adobe_boxes: List[Tuple[int, int, int, int, str]] = []
    for rec in raw_digital:
        subtype = str(rec.get("subtype") or "")
        if subtype not in _ADOBE_VISUAL_SUBTYPES:
            continue
        bx0, by0, bx1, by1, _ = rec["box"]
        tag = "ADOBE_INK_CLUSTER" if subtype == "Ink" else "ADOBE_SHAPE"
        adobe_boxes.append((int(bx0), int(by0), int(bx1), int(by1), tag))

    merged_adobe = merge_nearby_boxes(adobe_boxes, pad_px=36)
    for bx0, by0, bx1, by1, tag in merged_adobe:
        rect_norm = _norm_box((bx0, by0, bx1, by1), img_w, img_h)
        seq += 1
        markups.append(
            {
                "markupId": f"vm-p{page_number}-adobe-{seq}",
                "pageNumber": page_number,
                "kind": tag,
                "inkColor": "DIGITAL",
                "rectNorm": rect_norm,
                "locationLabel": compute_location_label(tuple(rect_norm)),  # type: ignore[arg-type]
                "overlappingParamKeys": [],
                "visionTranscription": None,
                "markupAction": None,
                "printedText": None,
                "revisedText": None,
                "affectedElevators": [],
                "confidence": 0.0,
                "source": "OPENCV_GATE",
            }
        )

    # 2. Multi-color pen ink detection (RED/BLUE/PURPLE/GREEN/HIGHLIGHTER), circular seals excluded.
    noise_mask, _ = build_noise_mask_and_log(img_bgr, page_number)
    color_boxes = detect_color_ink_regions(img_bgr, noise_mask)
    for bx0, by0, bx1, by1, ink_color in color_boxes:
        if is_circular_seal_crop(img_bgr, (bx0, by0, bx1, by1)):
            continue
        rect_norm = _norm_box((bx0, by0, bx1, by1), img_w, img_h)
        # Skip duplicate color-ink detection when already captured as an Adobe Ink/Shape cluster.
        if any(
            m["kind"] in ("ADOBE_INK_CLUSTER", "ADOBE_SHAPE")
            and _rects_intersect(tuple(m["rectNorm"]), tuple(rect_norm), margin=0.01)  # type: ignore[arg-type]
            for m in markups
        ):
            continue
        seq += 1
        markups.append(
            {
                "markupId": f"vm-p{page_number}-ink-{seq}",
                "pageNumber": page_number,
                "kind": "COLOR_INK",
                "inkColor": ink_color,
                "rectNorm": rect_norm,
                "locationLabel": compute_location_label(tuple(rect_norm)),  # type: ignore[arg-type]
                "overlappingParamKeys": [],
                "visionTranscription": None,
                "markupAction": None,
                "printedText": None,
                "revisedText": None,
                "affectedElevators": [],
                "confidence": 0.0,
                "source": "OPENCV_GATE",
            }
        )

    # 3. Hard Safety Lock: flag any overlapping spec/dimension entry as NEEDS_VERIFICATION.
    all_entries = list(spec_params) + list(dimension_callouts)
    for mk in markups:
        m_rect = tuple(mk["rectNorm"])
        overlaps: List[str] = []
        ink_label = (
            "Adobe Ink/shape"
            if mk["inkColor"] == "DIGITAL"
            else str(mk["inkColor"]).capitalize()
        )
        lock_note = f"{ink_label} pen/ink markup detected overlapping value — verify override (DEC-011)"
        for entry in all_entries:
            e_rect = entry.get("rectNorm")
            if not e_rect or len(e_rect) != 4:
                continue
            if _rects_intersect(m_rect, tuple(e_rect), margin=_OVERLAP_MARGIN_NORM):  # type: ignore[arg-type]
                ck = str(entry.get("canonicalKey") or "").strip()
                if ck and ck not in overlaps:
                    overlaps.append(ck)
                entry["verificationStatus"] = "NEEDS_VERIFICATION"
                entry["markupLocked"] = True
                _append_note(entry, lock_note)
        mk["overlappingParamKeys"] = overlaps

    return markups
