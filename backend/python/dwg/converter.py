import glob
import os
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Dict, List, Optional, Tuple


ODA_UNAVAILABLE_MESSAGE = (
    "ODA File Converter is not installed. Install ODA File Converter to process .dwg files, "
    "or upload .dxf files directly."
)


class OdaConverterError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def find_oda_converter() -> Optional[str]:
    env_path = os.environ.get("DWG_ODA_CONVERTER_PATH")
    if env_path:
        try:
            if Path(env_path).is_file():
                return env_path
        except OSError:
            pass

    patterns = [
        r"C:\Program Files\ODA\ODAFileConverter*\ODAFileConverter.exe",
        r"C:\Program Files (x86)\ODA\ODAFileConverter*\ODAFileConverter.exe",
    ]
    matches: List[str] = []
    for pattern in patterns:
        matches.extend(glob.glob(pattern))
    for match in sorted(matches, reverse=True):
        if os.path.isfile(match):
            return match

    return shutil.which("ODAFileConverter")


def detect_cad_magic(path: Path) -> Tuple[Optional[str], Optional[str]]:
    try:
        with open(path, "rb") as handle:
            head = handle.read(4096)
    except OSError:
        return (None, None)

    if head.startswith(b"AC10"):
        return ("DWG", head[:6].decode("ascii", errors="ignore"))
    if head.startswith(b"AutoCAD Binary DXF"):
        return ("DXF", "BINARY")

    try:
        text = head.decode("utf-8")
    except UnicodeDecodeError:
        text = head.decode("latin-1", errors="ignore")

    lines = {line.strip().upper() for line in text.splitlines() if line.strip()}
    if "SECTION" in lines and any(
        token in lines for token in ("HEADER", "ENTITIES", "TABLES", "BLOCKS")
    ):
        return ("DXF", "ASCII")
    return (None, None)


def _produced_dxf_by_stem(out_dir: Path) -> Dict[str, Path]:
    produced: Dict[str, Path] = {}
    if not out_dir.is_dir():
        return produced
    for candidate in sorted(out_dir.iterdir(), key=lambda item: item.name.lower()):
        if candidate.is_file() and candidate.suffix.lower() == ".dxf":
            try:
                if candidate.stat().st_size > 0:
                    produced.setdefault(candidate.stem.lower(), candidate)
            except OSError:
                continue
    return produced


ODA_BATCH_SIZE = 20


def convert_dwg_dir_to_dxf(
    in_dir: Path,
    out_dir: Path,
    audit: bool = False,
    timeout_sec: int = 150,
    on_batch_progress=None,
) -> Dict[str, Path]:
    input_dir = Path(in_dir)
    output_dir = Path(out_dir)

    oda_exe = find_oda_converter()
    if oda_exe is None:
        raise OdaConverterError("ODA_CONVERTER_UNAVAILABLE", ODA_UNAVAILABLE_MESSAGE)

    output_dir.mkdir(parents=True, exist_ok=True)

    input_files = (
        sorted(
            [
                item
                for item in input_dir.iterdir()
                if item.is_file() and item.suffix.lower() == ".dwg"
            ],
            key=lambda item: item.name.lower(),
        )
        if input_dir.is_dir()
        else []
    )
    if not input_files:
        return {}

    # Chunk large DWG uploads into manageable batches to avoid fixed-timeout failures.
    if len(input_files) > ODA_BATCH_SIZE:
        combined: Dict[str, Path] = {}
        total_batches = (len(input_files) + ODA_BATCH_SIZE - 1) // ODA_BATCH_SIZE
        for b_idx in range(total_batches):
            chunk = input_files[b_idx * ODA_BATCH_SIZE : (b_idx + 1) * ODA_BATCH_SIZE]
            batch_in = Path(tempfile.mkdtemp(prefix=f"dwg_oda_b{b_idx}_", dir=str(output_dir.parent)))
            try:
                for dwg in chunk:
                    shutil.copy2(dwg, batch_in / dwg.name)
                if callable(on_batch_progress):
                    try:
                        on_batch_progress(b_idx + 1, total_batches, len(chunk))
                    except Exception:
                        pass
                batch_timeout = max(timeout_sec, 15 * len(chunk))
                batch_res = convert_dwg_dir_to_dxf(
                    batch_in,
                    output_dir,
                    audit=audit,
                    timeout_sec=batch_timeout,
                )
                combined.update(batch_res)
            finally:
                shutil.rmtree(batch_in, ignore_errors=True)
        return {item.name: combined[item.name] for item in input_files if item.name in combined}

    effective_timeout = max(timeout_sec, 15 * len(input_files)) if not audit else max(90, 12 * len(input_files))
    command = [
        oda_exe,
        str(input_dir),
        str(output_dir),
        "ACAD2018",
        "DXF",
        "0",
        "1" if audit else "0",
        "*.dwg",
    ]
    creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    try:
        subprocess.run(
            command,
            timeout=effective_timeout,
            capture_output=True,
            text=True,
            creationflags=creationflags,
        )
    except subprocess.TimeoutExpired:
        raise OdaConverterError(
            "ODA_CONVERSION_TIMEOUT",
            f"ODA File Converter timed out after {effective_timeout}s.",
        )
    except OSError as exc:
        raise OdaConverterError(
            "ODA_CONVERSION_FAILED",
            f"Failed to launch ODA File Converter ({type(exc).__name__}).",
        )

    produced = _produced_dxf_by_stem(output_dir)
    results: Dict[str, Path] = {}
    missing: List[Path] = []
    for dwg in input_files:
        dxf_path = produced.get(dwg.stem.lower())
        if dxf_path is not None:
            results[dwg.name] = dxf_path
        else:
            missing.append(dwg)

    if missing and not audit:
        retry_dir = Path(
            tempfile.mkdtemp(prefix="dwg_oda_retry_", dir=str(output_dir.parent))
        )
        try:
            for dwg in missing:
                shutil.copy2(dwg, retry_dir / dwg.name)
            try:
                retry_results = convert_dwg_dir_to_dxf(
                    retry_dir,
                    output_dir,
                    audit=True,
                    timeout_sec=90,
                )
                results.update(retry_results)
            except OdaConverterError:
                pass
        finally:
            shutil.rmtree(retry_dir, ignore_errors=True)

    ordered_input_names = [item.name for item in input_files]
    return {
        name: results[name] for name in ordered_input_names if name in results
    }
