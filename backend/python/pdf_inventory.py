import json
import os
import sys
from pathlib import Path
from typing import Any, Dict, List

import fitz  # PyMuPDF

SCRIPT_DIR = str(Path(__file__).resolve().parent)
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from pdf_utils import emit_progress  # noqa: E402


MAX_THUMB_DIMENSION_PX = 340
try:
    MAX_PDF_PAGES = max(1, int(os.environ.get("GAD_MAX_PDF_PAGES", "250")))
except ValueError:
    MAX_PDF_PAGES = 250


def _sanitize_utf8_text(val: Any) -> str:
    return str(val or "").encode("utf-8", "replace").decode("utf-8", "replace").strip()


def classify_page_encoding(
    producer: str,
    text_chars: int,
    vector_paths: int,
    image_count: int,
    has_shx: bool,
    has_adobe_markups: bool,
) -> str:
    producer_lower = producer.lower()
    if has_shx:
        return "AUTOCAD_SHX"
    if (
        ("acme cad" in producer_lower or "varipdm" in producer_lower)
        and text_chars < 400
        and vector_paths >= 500
    ):
        return "VARIPDM_VECTOR_STROKES"
    if text_chars < 40 and image_count == 0 and (
        vector_paths >= 100
        or ("oda pdf export" in producer_lower and vector_paths >= 80)
    ):
        return "VARIPDM_VECTOR_STROKES"
    if has_adobe_markups and text_chars > 0:
        return "ADOBE_ANNOTATED_TEXT"
    if (
        "acme cad" in producer_lower
        or "varipdm" in producer_lower
        or (vector_paths >= 500 and text_chars < 400 and image_count == 0)
    ):
        return "VARIPDM_VECTOR_STROKES"
    if "pdfplot" in producer_lower and vector_paths >= 100:
        return "AUTOCAD_SHX"
    if text_chars == 0 and image_count >= 1:
        return "PURE_SCAN_NO_TEXT"
    return "MIXED_OR_VECTOR_TEXT"


def dominant_encoding(pages: List[Dict[str, Any]]) -> str:
    counts: Dict[str, int] = {}
    for page in pages:
        kind = str(page.get("encodingKind") or "MIXED_OR_VECTOR_TEXT")
        counts[kind] = counts.get(kind, 0) + 1
    if not counts:
        return "UNKNOWN"
    return max(counts.items(), key=lambda item: item[1])[0]


def inspect_and_render(pdf_path: Path, thumbs_dir: Path) -> Dict[str, Any]:
    if not pdf_path.is_file():
        return {
            "ok": False,
            "code": "PDF_FILE_MISSING",
            "message": "Uploaded PDF file could not be located for inspection.",
        }

    try:
        doc = fitz.open(str(pdf_path))
    except Exception:
        return {
            "ok": False,
            "code": "CORRUPT_PDF_FILE",
            "message": "The uploaded file is not a valid readable PDF.",
        }

    try:
        if doc.needs_pass or doc.is_encrypted:
            return {
                "ok": False,
                "code": "ENCRYPTED_PDF_NOT_SUPPORTED",
                "message": "Password-protected or encrypted PDFs are not supported. Please upload an unlocked PDF.",
            }

        if doc.page_count <= 0:
            return {
                "ok": False,
                "code": "EMPTY_PDF_FILE",
                "message": "Uploaded PDF contains zero pages.",
            }

        if doc.page_count > MAX_PDF_PAGES:
            return {
                "ok": False,
                "code": "PDF_PAGE_LIMIT_EXCEEDED",
                "message": (
                    f"Uploaded PDF has {doc.page_count} pages, exceeding the maximum "
                    f"limit of {MAX_PDF_PAGES} pages."
                ),
            }

        metadata = doc.metadata or {}
        producer = _sanitize_utf8_text(metadata.get("producer"))
        creator = _sanitize_utf8_text(metadata.get("creator"))

        thumbs_dir.mkdir(parents=True, exist_ok=True)
        pages_meta: List[Dict[str, Any]] = []

        for page_index in range(doc.page_count):
            emit_progress(
                "INSPECT_PAGE",
                page_index + 1,
                doc.page_count,
                f"Rendering page {page_index + 1} of {doc.page_count}...",
                page_number=page_index + 1,
            )
            page = doc.load_page(page_index)
            rect = page.rect
            width_pt = round(float(rect.width), 1)
            height_pt = round(float(rect.height), 1)
            orientation = "LANDSCAPE" if width_pt >= height_pt else "PORTRAIT"
            pdf_rotation = int(page.rotation or 0)

            extracted_text = (page.get_text("text") or "").strip()
            text_char_count = len(extracted_text)

            annots = list(page.annots() or [])
            annot_count = len(annots)
            has_shx = False
            has_adobe_markups = False
            for annot in annots:
                info = annot.info or {}
                annot_type = (annot.type[1] if annot.type and len(annot.type) > 1 else "").lower()
                title = str(info.get("title") or "")
                subject = str(info.get("subject") or "")
                if "autocad shx text" in title.lower() or "autocad shx text" in subject.lower():
                    has_shx = True
                if annot_type in {"freetext", "ink", "highlight", "strikeout", "caret"}:
                    has_adobe_markups = True

            # Bounding memory: count paths and images per page without holding rendered bitmaps
            vector_path_count = len(page.get_drawings())
            image_count = len(page.get_images(full=False))

            max_pt = max(width_pt, height_pt, 1.0)
            scale = min(1.5, MAX_THUMB_DIMENSION_PX / max_pt)
            matrix = fitz.Matrix(scale, scale)
            pix = page.get_pixmap(matrix=matrix, alpha=False)
            thumb_filename = f"page_{page_index + 1:04d}.png"
            thumb_path = thumbs_dir / thumb_filename
            pix.save(str(thumb_path))
            pix = None

            encoding_kind = classify_page_encoding(
                producer=producer,
                text_chars=text_char_count,
                vector_paths=vector_path_count,
                image_count=image_count,
                has_shx=has_shx,
                has_adobe_markups=has_adobe_markups,
            )

            pages_meta.append(
                {
                    "pageNumber": page_index + 1,
                    "widthPt": width_pt,
                    "heightPt": height_pt,
                    "orientation": orientation,
                    "pdfRotationDeg": pdf_rotation,
                    "textCharCount": text_char_count,
                    "vectorPathCount": vector_path_count,
                    "imageCount": image_count,
                    "annotCount": annot_count,
                    "hasShxAnnotations": has_shx,
                    "hasAdobeMarkups": has_adobe_markups,
                    "encodingKind": encoding_kind,
                    "thumbFilename": thumb_filename,
                }
            )

        return {
            "ok": True,
            "pageCount": doc.page_count,
            "producer": producer,
            "creator": creator,
            "documentEncodingSummary": dominant_encoding(pages_meta),
            "pages": pages_meta,
        }
    finally:
        doc.close()


def main() -> int:
    if len(sys.argv) < 3:
        print(
            json.dumps(
                {
                    "ok": False,
                    "code": "INVALID_WORKER_ARGS",
                    "message": "Expected <pdf_path> <thumbs_output_dir>.",
                }
            )
        )
        return 0

    pdf_path = Path(os.path.abspath(sys.argv[1]))
    thumbs_dir = Path(os.path.abspath(sys.argv[2]))
    try:
        result = inspect_and_render(pdf_path, thumbs_dir)
    except Exception as exc:
        result = {
            "ok": False,
            "code": "PDF_INVENTORY_FAILED",
            "message": f"PDF inventory inspection failed: {exc}",
        }
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
