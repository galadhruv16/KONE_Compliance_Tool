from __future__ import annotations

import logging
import math
from pathlib import Path
from typing import Tuple

import cv2
import fitz
import numpy as np

from dwg.flattener import FlattenedDwgSheet

logging.getLogger("ezdxf").setLevel(logging.CRITICAL)

_MIN_CANVAS_DIM = 64
_INK_BGR = (28, 32, 40)


def compute_canvas_size(
    frame_bbox: Tuple[float, float, float, float],
    max_width: int = 2200,
) -> Tuple[int, int]:
    """Compute output (width, height) preserving frame aspect ratio with max(w, h) == max_width."""
    max_dim = max(_MIN_CANVAS_DIM, int(max_width))
    fw = max(float(frame_bbox[2]) - float(frame_bbox[0]), 1.0)
    fh = max(float(frame_bbox[3]) - float(frame_bbox[1]), 1.0)
    if not (math.isfinite(fw) and math.isfinite(fh)):
        return (max_dim, max_dim)

    if fw >= fh:
        w = max_dim
        h = max(_MIN_CANVAS_DIM, int(round(max_dim * fh / fw)))
    else:
        h = max_dim
        w = max(_MIN_CANVAS_DIM, int(round(max_dim * fw / fh)))
    return (w, h)


def render_binary_ink_mask(
    sheet: FlattenedDwgSheet,
    width: int,
    height: int,
    line_width: int = 1,
) -> np.ndarray:
    """Render flattened vector geometry and in-frame visible text into a uint8 ink mask (0..255)."""
    w = max(1, int(width))
    h = max(1, int(height))
    lw = max(1, int(line_width))
    mask = np.zeros((h, w), dtype=np.uint8)

    line_aa = cv2.LINE_AA
    cv_line = cv2.line
    for seg in sheet.lines:
        try:
            x0 = max(0, min(w - 1, int(round(seg.nx0 * (w - 1)))))
            y0 = max(0, min(h - 1, int(round(seg.ny0 * (h - 1)))))
            x1 = max(0, min(w - 1, int(round(seg.nx1 * (w - 1)))))
            y1 = max(0, min(h - 1, int(round(seg.ny1 * (h - 1)))))
            cv_line(mask, (x0, y0), (x1, y1), 255, lw, line_aa)
        except Exception:
            continue

    visible_texts = [
        atom
        for atom in sheet.text_atoms
        if atom.in_frame and not atom.occluded_by_wipeout and atom.text
    ]
    if not visible_texts:
        return mask

    min_fs = 4.5 if w >= 1200 else 3.0
    doc = fitz.open()
    try:
        page = doc.new_page(width=w, height=h)
        font = fitz.Font("helv")
        tw = fitz.TextWriter(page.rect)
        has_tw_text = False

        for atom in visible_texts:
            try:
                raw_lines = atom.text.splitlines()
                if not raw_lines:
                    continue
                fs = max(min_fs, min(42.0, float(atom.height_norm) * h * 0.92))
                x = float(atom.nx) * w
                y = float(atom.ny) * h
                if not (math.isfinite(x) and math.isfinite(y) and math.isfinite(fs)):
                    continue
                dy = fs * 1.2
                rot = float(atom.rotation_deg) % 360.0
                for idx, raw_line in enumerate(raw_lines[:16]):
                    line_text = raw_line[:100]
                    if not line_text.strip():
                        continue
                    if 45.0 <= rot <= 135.0:
                        pt = fitz.Point(x + idx * dy, y)
                        page.insert_text(
                            pt,
                            line_text,
                            fontname="helv",
                            fontsize=fs,
                            color=(0, 0, 0),
                            rotate=90,
                        )
                    elif 225.0 <= rot <= 315.0:
                        pt = fitz.Point(x - idx * dy, y)
                        page.insert_text(
                            pt,
                            line_text,
                            fontname="helv",
                            fontsize=fs,
                            color=(0, 0, 0),
                            rotate=270,
                        )
                    else:
                        pt = fitz.Point(x, y + idx * dy)
                        tw.append(pt, line_text, font=font, fontsize=fs)
                        has_tw_text = True
            except Exception:
                continue

        if has_tw_text:
            try:
                tw.write_text(page, color=(0, 0, 0))
            except Exception:
                pass

        pix = page.get_pixmap(colorspace=fitz.csGRAY, alpha=False)
        timg = np.frombuffer(pix.samples, dtype=np.uint8).reshape(
            pix.height, pix.width
        )
        if timg.shape != (h, w):
            timg = cv2.resize(timg, (w, h), interpolation=cv2.INTER_AREA)
        tmask = (timg < 220).astype(np.uint8) * 255
        return np.maximum(mask, tmask)
    finally:
        doc.close()


def _write_png(out_path: Path, img: np.ndarray) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    if cv2.imwrite(str(out_path), img):
        return
    # Fallback handles non-ASCII Windows paths where cv2.imwrite returns False.
    ok, encoded = cv2.imencode(".png", img)
    if not ok:
        raise RuntimeError("Failed to encode PNG output.")
    out_path.write_bytes(encoded.tobytes())


def render_flattened_sheet_png(
    sheet: FlattenedDwgSheet,
    out_png: Path,
    max_width: int = 2200,
    line_width: int = 1,
) -> Tuple[int, int]:
    """Render a FlattenedDwgSheet onto a white anti-aliased BGR PNG and return (width, height)."""
    w, h = compute_canvas_size(sheet.frame_bbox, max_width=max_width)
    mask = render_binary_ink_mask(sheet, w, h, line_width=line_width)

    if mask.any():
        alpha = mask.astype(np.float32) * (1.0 / 255.0)
        img = np.empty((h, w, 3), dtype=np.uint8)
        img[:, :, 0] = np.clip(
            np.round(255.0 - alpha * (255.0 - _INK_BGR[0])), 0, 255
        ).astype(np.uint8)
        img[:, :, 1] = np.clip(
            np.round(255.0 - alpha * (255.0 - _INK_BGR[1])), 0, 255
        ).astype(np.uint8)
        img[:, :, 2] = np.clip(
            np.round(255.0 - alpha * (255.0 - _INK_BGR[2])), 0, 255
        ).astype(np.uint8)
    else:
        img = np.full((h, w, 3), 255, dtype=np.uint8)

    _write_png(Path(out_png), img)
    return (w, h)
