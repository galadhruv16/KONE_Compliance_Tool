import json
import os
import sys
from pathlib import Path

SCRIPT_DIR = str(Path(__file__).resolve().parent)
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from discovery.classifiers import (  # noqa: E402, F401
    classify_sheet_category,
    classify_sub_views,
    extract_drawing_and_sheet_code,
    extract_revision_and_page_label,
)
from discovery.equipment import (  # noqa: E402, F401
    _extract_scoped_lift_candidates,
    extract_equipment_and_towers,
    extract_similar_to_and_exceptions,
)
from discovery.ocr_regions import (  # noqa: E402, F401
    MAX_TB_OCR_WIDTH,
    crop_norm_box,
    ocr_crop,
    render_normalized_page_bgr,
    run_rapidocr_regions,
)
from discovery.pipeline import discover_pages, scan_gsheets_only  # noqa: E402, F401


def main() -> int:
    if len(sys.argv) < 2:
        print(json.dumps({"ok": False, "code": "INVALID_ARGS", "message": "Expected <spec_json_path>."}))
        return 0
    spec_path = Path(os.path.abspath(sys.argv[1]))
    try:
        spec = json.loads(spec_path.read_text(encoding="utf-8"))
        if spec.get("mode") == "G_SHEETS_ONLY":
            print(json.dumps(scan_gsheets_only(spec_path)))
        else:
            print(json.dumps(discover_pages(spec_path)))
    except Exception as exc:
        print(json.dumps({"ok": False, "code": "SHEET_DISCOVERY_FAILED", "message": f"Sheet discovery worker error: {exc}"}))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
