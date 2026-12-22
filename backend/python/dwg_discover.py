from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path

SCRIPT_DIR = str(Path(__file__).resolve().parent)
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from dwg.discovery import run_dwg_discovery  # noqa: E402


def main() -> int:
    parser = argparse.ArgumentParser(description="Native DWG/DXF sheet discovery worker.")
    parser.add_argument("--input", required=True, help="Path to JSON input config file.")
    args = parser.parse_args()

    try:
        config_path = Path(args.input)
        config = json.loads(config_path.read_text(encoding="utf-8"))
        result = run_dwg_discovery(config)
        sys.stdout.write(json.dumps(result) + "\n")
        sys.stdout.flush()
        return 0
    except Exception as exc:
        sys.stdout.write(
            json.dumps(
                {
                    "ok": False,
                    "code": "DWG_DISCOVERY_FAILED",
                    "message": str(exc),
                }
            )
            + "\n"
        )
        sys.stdout.flush()
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
