import json
import sys
from pathlib import Path

PYTHON_DIR = str(Path(__file__).resolve().parent)
if PYTHON_DIR not in sys.path:
    sys.path.insert(0, PYTHON_DIR)

from dwg.converter import OdaConverterError  # noqa: E402
from dwg.ingest import IngestError, ingest_cad_slot  # noqa: E402


def _write_json(payload: dict) -> None:
    sys.stdout.write(json.dumps(payload))


def main() -> int:
    if len(sys.argv) < 3 or sys.argv[1] != "--input":
        _write_json(
            {
                "ok": False,
                "code": "INVALID_ARGS",
                "message": "Usage: dwg_ingest.py --input <payload.json>",
            }
        )
        return 1

    input_path = Path(sys.argv[2])
    try:
        config = json.loads(input_path.read_text(encoding="utf-8"))
    except Exception as exc:
        _write_json(
            {
                "ok": False,
                "code": "INVALID_INPUT_JSON",
                "message": f"Failed to read ingest payload ({type(exc).__name__}).",
            }
        )
        return 1

    try:
        result = ingest_cad_slot(config)
    except OdaConverterError as exc:
        _write_json({"ok": False, "code": exc.code, "message": exc.message})
        return 1
    except IngestError as exc:
        _write_json({"ok": False, "code": exc.code, "message": exc.message})
        return 1
    except Exception as exc:
        _write_json(
            {
                "ok": False,
                "code": "DWG_INGEST_FAILED",
                "message": f"CAD ingest failed ({type(exc).__name__}).",
            }
        )
        return 1

    _write_json(result)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
