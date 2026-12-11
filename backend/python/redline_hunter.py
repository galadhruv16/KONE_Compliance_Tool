import json
import sys
from pathlib import Path

SCRIPT_DIR = str(Path(__file__).resolve().parent)
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from redline.alignment import (  # noqa: E402, F401
    _app_crop_clean_bin,
    evaluate_aligned_residual,
    find_aligned_sl_box,
    prepare_sl_match_surfaces,
    save_padded_crop_pair,
)
from redline.detectors import (  # noqa: E402, F401
    _filter_cc_boxes,
    align_sl_to_approved_gray,
    build_noise_mask_and_log,
    detect_black_crossout_diffs,
    detect_color_ink_regions,
    merge_nearby_boxes,
    render_upright_bgr,
)
from redline.filters import (  # noqa: E402, F401
    STAMP_OR_GRID_KEYWORDS,
    extract_sl_page_word_set,
    has_diagonal_crossout_strokes,
    is_approval_stamp_text,
    is_shifted_cad_noise,
    isolate_color_ink_for_ocr,
    run_ocr_on_crop,
)
from redline.pipeline import hunt_redlines_for_project  # noqa: E402, F401


def main() -> int:
    if len(sys.argv) < 3 or sys.argv[1] != "--input":
        sys.stdout.write(
            json.dumps(
                {
                    "ok": False,
                    "code": "INVALID_ARGS",
                    "message": "Usage: redline_hunter.py --input <payload.json>",
                }
            )
        )
        return 0

    input_path = Path(sys.argv[2])
    try:
        payload = json.loads(input_path.read_text(encoding="utf-8"))
        out = hunt_redlines_for_project(payload)
        sys.stdout.write(json.dumps(out))
        return 0
    except Exception as exc:
        sys.stdout.write(
            json.dumps(
                {
                    "ok": False,
                    "code": "REDLINE_HUNT_FAILED",
                    "message": f"Redline hunt failed: {exc}",
                }
            )
        )
        return 0


if __name__ == "__main__":
    sys.exit(main())
