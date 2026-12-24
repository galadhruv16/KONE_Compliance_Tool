from __future__ import annotations

import logging
from pathlib import Path
from typing import Any, Dict

import cv2
import numpy as np

from dwg.flattener import flatten_dxf_sheet
from dwg.renderer import compute_canvas_size, render_binary_ink_mask

logging.getLogger("ezdxf").setLevel(logging.CRITICAL)

_BG_BGR = (255, 255, 255)
_SAME_BGR = (175, 175, 175)
_ONLY_SL_BGR = (40, 40, 225)
_ONLY_AP_BGR = (225, 85, 20)
_INK_THRESHOLD = 80


def _write_png(out_path: Path, img: np.ndarray) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    if cv2.imwrite(str(out_path), img):
        return
    # Fallback handles non-ASCII Windows paths where cv2.imwrite returns False.
    ok, encoded = cv2.imencode(".png", img)
    if not ok:
        raise RuntimeError("Failed to encode overlay PNG output.")
    out_path.write_bytes(encoded.tobytes())


def generate_vector_overlay_png(
    sl_dxf_path: Path,
    approved_dxf_path: Path,
    out_png: Path,
    max_width: int = 2200,
    *,
    sl_layout_name: str | None = None,
    approved_layout_name: str | None = None,
) -> Dict[str, Any]:
    """Generate a frame-aligned Red (SL) / Blue (Approved) / Gray (Unchanged) vector diff PNG."""
    sl_path = Path(sl_dxf_path)
    ap_path = Path(approved_dxf_path)
    target_png = Path(out_png)

    if not sl_path.is_file():
        raise FileNotFoundError("Supply-Line DXF file not found.")
    if not ap_path.is_file():
        raise FileNotFoundError("Approved DXF file not found.")

    sl_sheet = flatten_dxf_sheet(sl_path, layout_name=sl_layout_name or None)
    approved_sheet = flatten_dxf_sheet(ap_path, layout_name=approved_layout_name or None)

    w, h = compute_canvas_size(approved_sheet.frame_bbox, max_width=max_width)
    m_sl = render_binary_ink_mask(sl_sheet, w, h)
    m_ap = render_binary_ink_mask(approved_sheet, w, h)

    k3 = np.ones((3, 3), np.uint8)
    sl_hit = m_sl > _INK_THRESHOLD
    ap_hit = m_ap > _INK_THRESHOLD
    sl_near_ap = sl_hit & (cv2.dilate(m_ap, k3) > _INK_THRESHOLD)
    ap_near_sl = ap_hit & (cv2.dilate(m_sl, k3) > _INK_THRESHOLD)
    same = sl_near_ap | ap_near_sl
    only_sl = sl_hit & (~sl_near_ap)
    only_ap = ap_hit & (~ap_near_sl)

    overlay = np.full((h, w, 3), _BG_BGR, dtype=np.uint8)
    overlay[same] = _SAME_BGR
    overlay[only_sl] = _ONLY_SL_BGR
    overlay[only_ap] = _ONLY_AP_BGR

    _write_png(target_png, overlay)

    same_px = int(same.sum())
    only_sl_px = int(only_sl.sum())
    only_ap_px = int(only_ap.sum())
    diff_px = int((only_sl | only_ap).sum())
    total_px = int((same | only_sl | only_ap).sum())

    return {
        "width": w,
        "height": h,
        "samePixels": same_px,
        "onlySlPixels": only_sl_px,
        "onlyApprovedPixels": only_ap_px,
        "diffRatio": round(float(diff_px) / float(max(1, total_px)), 4),
    }
