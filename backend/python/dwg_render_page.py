import argparse
import json
import sys
from pathlib import Path

PYTHON_DIR = str(Path(__file__).resolve().parent)
if PYTHON_DIR not in sys.path:
    sys.path.insert(0, PYTHON_DIR)

from dwg.flattener import flatten_dxf_sheet  # noqa: E402
from dwg.renderer import render_flattened_sheet_png  # noqa: E402


def _write_json(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload) + "\n")
    sys.stdout.flush()


class _JsonArgumentParser(argparse.ArgumentParser):
    def error(self, message: str) -> None:
        raise ValueError(message)


def main() -> int:
    parser = _JsonArgumentParser(description="Render a flattened DXF sheet to PNG.")
    parser.add_argument("--dxf", required=True, help="Path to source DXF file.")
    parser.add_argument("--out", required=True, help="Path to output PNG file.")
    parser.add_argument(
        "--layout",
        default=None,
        help="Optional Paper Space layout name for multi-layout DXF files.",
    )
    parser.add_argument(
        "--max-width",
        type=int,
        default=2200,
        help="Maximum output dimension in pixels (default: 2200).",
    )
    try:
        args = parser.parse_args()
        dxf_path = Path(args.dxf)
        out_png = Path(args.out)
        if not dxf_path.is_file():
            raise FileNotFoundError("Source DXF file not found.")
        sheet = flatten_dxf_sheet(dxf_path, layout_name=args.layout or None)
        width, height = render_flattened_sheet_png(
            sheet, out_png, max_width=int(args.max_width)
        )
    except Exception as exc:
        _write_json(
            {
                "ok": False,
                "code": "DWG_RENDER_FAILED",
                "message": f"CAD render failed ({type(exc).__name__}).",
            }
        )
        return 1

    _write_json(
        {
            "ok": True,
            "width": width,
            "height": height,
            "outputPath": str(out_png),
        }
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
