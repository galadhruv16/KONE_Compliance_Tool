from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

SCRIPT_DIR = str(Path(__file__).resolve().parent)
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from dwg.discovery import run_dwg_discovery  # noqa: E402


def _write_json(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload) + "\n")
    sys.stdout.flush()


class _JsonArgumentParser(argparse.ArgumentParser):
    def error(self, message: str) -> None:
        raise ValueError(message)


def main() -> int:
    parser = _JsonArgumentParser(description="Native DWG/DXF sheet discovery worker.")
    parser.add_argument("--input", required=True, help="Path to JSON input config file.")
    try:
        args = parser.parse_args()
    except Exception as exc:
        _write_json(
            {
                "ok": False,
                "code": "INVALID_ARGUMENTS",
                "message": f"Invalid arguments ({type(exc).__name__}).",
            }
        )
        return 1

    try:
        config_path = Path(args.input)
        config = json.loads(config_path.read_text(encoding="utf-8"))
        result = run_dwg_discovery(config)
        _write_json(result)
        return 0
    except Exception as exc:
        _write_json(
            {
                "ok": False,
                "code": "DWG_DISCOVERY_FAILED",
                "message": f"CAD discovery failed ({type(exc).__name__}).",
            }
        )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
