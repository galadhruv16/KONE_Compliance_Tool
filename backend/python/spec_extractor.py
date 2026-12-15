import json
import sys
from pathlib import Path

SCRIPT_DIR = str(Path(__file__).resolve().parent)
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from extractors.callouts_and_msl import (  # noqa: E402, F401
    DESC_ITEM_MATCHERS,
    DIM_BOUNDS,
    DIM_COMPONENT_META,
    DIM_KEY_MAP,
    detect_drawing_view_clusters,
    extract_b_sheet_equipment_counts,
    extract_b_sheet_shaft_specs,
    extract_dimension_and_hardware_callouts,
    extract_m_and_s_layout_features,
    match_desc_item_row,
    parse_description_of_items_table,
    verify_and_recover_page_dimensions,
)
from extractors.floor_chart import (  # noqa: E402, F401
    _find_floor_no_headers,
    detect_table_grid_boxes,
    expand_floor_range_tokens,
    locate_floor_chart_strip_boxes,
    parse_single_floor_chart_strip,
    verify_floor_chart_outliers,
)
from extractors.pipeline import (  # noqa: E402, F401
    extract_page_structured,
    extract_project_specs,
)
from extractors.spec_tables import (  # noqa: E402, F401
    SPEC_ROW_RULES,
    match_spec_canonical_key,
    parse_spec_table_from_tokens,
)
from extractors.table_grid import (  # noqa: E402, F401
    extract_raster_table_cells,
    extract_vector_table_cells,
    find_spec_table_grid,
)
from extractors.tokens import (  # noqa: E402, F401
    REV_MARKUP_SUBTYPES,
    SpatialToken,
    cluster_1d_centers,
    collect_native_and_annot_tokens,
    is_boilerplate_token,
    ocr_bgr_dual_orientation,
    ocr_bgr_tiled_dual_orientation,
    ocr_bgr_to_tokens,
    parse_numeric_and_unit,
    recrop_verify_token,
    render_crop_bgr,
    transform_norm_point,
    transform_norm_rect,
)


def main() -> int:
    if len(sys.argv) < 3 or sys.argv[1] != "--input":
        sys.stdout.write(
            json.dumps(
                {
                    "ok": False,
                    "code": "INVALID_ARGS",
                    "message": "Usage: spec_extractor.py --input <payload.json>",
                }
            )
        )
        return 0

    input_path = Path(sys.argv[2])
    try:
        payload = json.loads(input_path.read_text(encoding="utf-8"))
        output = extract_project_specs(payload)
        sys.stdout.write(json.dumps(output))
        return 0
    except Exception as exc:
        sys.stdout.write(
            json.dumps(
                {
                    "ok": False,
                    "code": "SPEC_EXTRACTION_FAILED",
                    "message": f"Drawing spec extraction failed: {exc}",
                }
            )
        )
        return 0


if __name__ == "__main__":
    sys.exit(main())
