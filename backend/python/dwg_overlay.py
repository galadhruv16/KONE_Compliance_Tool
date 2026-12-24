from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

PYTHON_DIR = str(Path(__file__).resolve().parent)
if PYTHON_DIR not in sys.path:
    sys.path.insert(0, PYTHON_DIR)

from dwg.overlay import generate_vector_overlay_png  # noqa: E402


def _write_json(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload) + "\n")
    sys.stdout.flush()


class _JsonArgumentParser(argparse.ArgumentParser):
    def error(self, message: str) -> None:
        raise ValueError(message)


def main() -> int:
    parser = _JsonArgumentParser(
        description="Generate an aligned Red/Blue/Gray vector diff overlay PNG between two DXF sheets."
    )
    parser.add_argument("--sl-dxf", required=True, help="Path to Supply-Line DXF file.")
    parser.add_argument("--approved-dxf", required=True, help="Path to Approved DXF file.")
    parser.add_argument("--out", required=True, help="Path to output overlay PNG file.")
    parser.add_argument(
        "--sl-layout",
        default=None,
        help="Optional Paper Space layout name for Supply-Line DXF.",
    )
    parser.add_argument(
        "--approved-layout",
        default=None,
        help="Optional Paper Space layout name for Approved DXF.",
    )
    parser.add_argument(
        "--max-width",
        type=int,
        default=2200,
        help="Maximum output dimension in pixels (default: 2200).",
    )
    try:
        args = parser.parse_args()
        stats = generate_vector_overlay_png(
            Path(args.sl_dxf),
            Path(args.approved_dxf),
            Path(args.out),
            max_width=int(args.max_width),
            sl_layout_name=args.sl_layout or None,
            approved_layout_name=args.approved_layout or None,
        )
    except Exception as exc:
        _write_json(
            {
                "ok": False,
                "code": "DWG_OVERLAY_FAILED",
                "message": f"CAD overlay generation failed ({type(exc).__name__}).",
            }
        )
        return 1

    _write_json({"ok": True, **stats})
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
