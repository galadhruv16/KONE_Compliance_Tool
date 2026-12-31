import glob
import os
import re
import shutil
import subprocess
import tempfile
from pathlib import Path
from typing import Dict, List, Optional, Tuple


ODA_UNAVAILABLE_MESSAGE = (
    "No DWG converter found (AutoCAD accoreconsole.exe, progeCAD OdCopyEx.exe, or ODA File Converter). "
    "Install full AutoCAD, progeCAD, or ODA File Converter to process .dwg files, or upload .dxf files directly."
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


def _extract_year_sort_key(exe_path: str) -> Tuple[int, str]:
    match = re.search(r"(?:AutoCAD|progeCAD)\s+(\d{4})", exe_path, re.IGNORECASE)
    year = int(match.group(1)) if match else 0
    return (year, exe_path.lower())


def find_autocad_console() -> Optional[str]:
    env_path = os.environ.get("DWG_AUTOCAD_CONSOLE_PATH")
    if env_path:
        try:
            if Path(env_path).is_file():
                return env_path
        except OSError:
            pass

    patterns = [
        r"C:\Program Files\Autodesk\AutoCAD*\accoreconsole.exe",
        r"C:\Program Files (x86)\Autodesk\AutoCAD*\accoreconsole.exe",
    ]
    matches: List[str] = []
    for pattern in patterns:
        matches.extend(glob.glob(pattern))
    for match in sorted(matches, key=_extract_year_sort_key, reverse=True):
        if os.path.isfile(match):
            return match

    return shutil.which("accoreconsole.exe") or shutil.which("accoreconsole")


def find_progecad_converter() -> Optional[str]:
    env_path = os.environ.get("DWG_PROGECAD_CONVERTER_PATH")
    if env_path:
        try:
            if Path(env_path).is_file():
                return env_path
        except OSError:
            pass

    patterns = [
        r"C:\Program Files\PSOFT\progeCAD*\BimConverter\OdCopyEx.exe",
        r"C:\Program Files\PSOFT\progeCAD*\OdCopyEx.exe",
        r"C:\Program Files\progeSOFT\progeCAD*\BimConverter\OdCopyEx.exe",
        r"C:\Program Files\progeSOFT\progeCAD*\OdCopyEx.exe",
        r"C:\Program Files\ProgeCAD\progeCAD*\BimConverter\OdCopyEx.exe",
        r"C:\Program Files\ProgeCAD\progeCAD*\OdCopyEx.exe",
        r"C:\Program Files (x86)\PSOFT\progeCAD*\BimConverter\OdCopyEx.exe",
        r"C:\Program Files (x86)\PSOFT\progeCAD*\OdCopyEx.exe",
        r"C:\Program Files (x86)\progeSOFT\progeCAD*\BimConverter\OdCopyEx.exe",
        r"C:\Program Files (x86)\progeSOFT\progeCAD*\OdCopyEx.exe",
        r"C:\Program Files (x86)\ProgeCAD\progeCAD*\BimConverter\OdCopyEx.exe",
        r"C:\Program Files (x86)\ProgeCAD\progeCAD*\OdCopyEx.exe",
    ]
    matches: List[str] = []
    for pattern in patterns:
        matches.extend(glob.glob(pattern))
    for match in sorted(matches, key=_extract_year_sort_key, reverse=True):
        if os.path.isfile(match):
            return match

    return shutil.which("OdCopyEx.exe") or shutil.which("OdCopyEx")


def resolve_dwg_converter() -> Tuple[Optional[str], Optional[str]]:
    pref = os.environ.get("DWG_CONVERTER_BACKEND", "auto").strip().lower()
    if pref == "progecad":
        pcad = find_progecad_converter()
        return ("progecad", pcad) if pcad else (None, None)
    if pref == "autocad":
        acad = find_autocad_console()
        return ("autocad", acad) if acad else (None, None)
    if pref == "oda":
        oda = find_oda_converter()
        return ("oda", oda) if oda else (None, None)

    explicit_oda = os.environ.get("DWG_ODA_CONVERTER_PATH", "").strip()
    explicit_acad = os.environ.get("DWG_AUTOCAD_CONSOLE_PATH", "").strip()
    explicit_pcad = os.environ.get("DWG_PROGECAD_CONVERTER_PATH", "").strip()
    if explicit_oda and not explicit_acad and not explicit_pcad:
        oda = find_oda_converter()
        if oda:
            return ("oda", oda)
    if explicit_acad and not explicit_oda and not explicit_pcad:
        acad = find_autocad_console()
        if acad:
            return ("autocad", acad)
    if explicit_pcad and not explicit_oda and not explicit_acad:
        pcad = find_progecad_converter()
        if pcad:
            return ("progecad", pcad)

    oda = find_oda_converter()
    if oda:
        return ("oda", oda)

    acad = find_autocad_console()
    if acad:
        return ("autocad", acad)

    pcad = find_progecad_converter()
    if pcad:
        return ("progecad", pcad)

    return (None, None)


def _convert_dwg_dir_via_progecad(
    odcopy_exe: str,
    input_files: List[Path],
    output_dir: Path,
    audit: bool = False,
    timeout_sec: int = 90,
    on_batch_progress=None,
) -> Dict[str, Path]:
    results: Dict[str, Path] = {}
    timed_out_count = 0
    os_error: Optional[OSError] = None
    per_file_timeout = max(45, int(timeout_sec))
    creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    total = len(input_files)
    exe_parent = Path(odcopy_exe).parent
    run_cwd = str(exe_parent) if exe_parent.is_dir() else None

    for idx, dwg in enumerate(input_files):
        if callable(on_batch_progress):
            try:
                on_batch_progress(idx + 1, total, 1)
            except Exception:
                pass

        target_dxf = output_dir / f"{dwg.stem}.dxf"
        try:
            subprocess.run(
                [
                    odcopy_exe,
                    str(dwg.resolve()),
                    str(target_dxf.resolve()),
                    "ACAD2018",
                    "DXF",
                ],
                input="\r\n",
                capture_output=True,
                text=True,
                timeout=per_file_timeout,
                cwd=run_cwd,
                creationflags=creationflags,
            )
        except subprocess.TimeoutExpired:
            timed_out_count += 1
        except OSError as exc:
            os_error = exc

        produced_ok = False
        try:
            produced_ok = target_dxf.is_file() and target_dxf.stat().st_size > 0
        except OSError:
            produced_ok = False

        if produced_ok:
            results[dwg.name] = target_dxf
            continue

        if not audit:
            try:
                if target_dxf.is_file() and target_dxf.stat().st_size == 0:
                    target_dxf.unlink()
            except OSError:
                pass

            retry_timeout = max(90, per_file_timeout)
            try:
                subprocess.run(
                    [
                        odcopy_exe,
                        str(dwg.resolve()),
                        str(target_dxf.resolve()),
                        "ACAD2013",
                        "DXF",
                    ],
                    input="\r\n",
                    capture_output=True,
                    text=True,
                    timeout=retry_timeout,
                    cwd=run_cwd,
                    creationflags=creationflags,
                )
            except subprocess.TimeoutExpired:
                timed_out_count += 1
            except OSError as exc:
                os_error = exc

            try:
                if target_dxf.is_file() and target_dxf.stat().st_size > 0:
                    results[dwg.name] = target_dxf
            except OSError:
                pass

    if len(results) == 0 and timed_out_count > 0:
        raise OdaConverterError(
            "ODA_CONVERSION_TIMEOUT",
            f"progeCAD OdCopyEx timed out after {per_file_timeout}s per drawing.",
        )
    if len(results) == 0 and os_error is not None:
        raise OdaConverterError(
            "ODA_CONVERSION_FAILED",
            f"Failed to launch progeCAD OdCopyEx ({type(os_error).__name__}).",
        )

    ordered_input_names = [item.name for item in input_files]
    return {
        name: results[name] for name in ordered_input_names if name in results
    }


def _build_autocad_dxfout_script(out_dxf_path: Path, audit: bool = False) -> str:
    out_posix = out_dxf_path.resolve().as_posix()
    lines = [
        "FILEDIA 0",
        "CMDDIA 0",
        "EXPERT 5",
    ]
    if audit:
        lines.extend(["_.AUDIT", "Y"])
    lines.extend([
        "_.DXFOUT",
        f'"{out_posix}"',
        "16",
        "_.QUIT",
        "Y",
        "",
    ])
    return "\r\n".join(lines) + "\r\n"


def _convert_dwg_dir_via_autocad(
    acad_exe: str,
    input_files: List[Path],
    output_dir: Path,
    audit: bool = False,
    timeout_sec: int = 90,
    on_batch_progress=None,
) -> Dict[str, Path]:
    results: Dict[str, Path] = {}
    timed_out_count = 0
    os_error: Optional[OSError] = None
    per_file_timeout = max(45, int(timeout_sec))
    creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    total = len(input_files)

    scr_dir = Path(
        tempfile.mkdtemp(prefix="dwg_acad_scr_", dir=str(output_dir.parent))
    )
    try:
        for idx, dwg in enumerate(input_files):
            if callable(on_batch_progress):
                try:
                    on_batch_progress(idx + 1, total, 1)
                except Exception:
                    pass

            target_dxf = output_dir / f"{dwg.stem}.dxf"
            scr_path = scr_dir / f"conv_{idx}.scr"
            scr_path.write_text(
                _build_autocad_dxfout_script(target_dxf, audit=audit),
                encoding="utf-8",
            )

            try:
                subprocess.run(
                    [
                        acad_exe,
                        "/i",
                        str(dwg.resolve()),
                        "/s",
                        str(scr_path.resolve()),
                    ],
                    stdin=subprocess.DEVNULL,
                    capture_output=True,
                    text=True,
                    timeout=per_file_timeout,
                    creationflags=creationflags,
                )
            except subprocess.TimeoutExpired:
                timed_out_count += 1
            except OSError as exc:
                os_error = exc

            produced_ok = False
            try:
                produced_ok = target_dxf.is_file() and target_dxf.stat().st_size > 0
            except OSError:
                produced_ok = False

            if produced_ok:
                results[dwg.name] = target_dxf
                continue

            if not audit:
                retry_scr_path = scr_dir / f"conv_{idx}_audit.scr"
                retry_scr_path.write_text(
                    _build_autocad_dxfout_script(target_dxf, audit=True),
                    encoding="utf-8",
                )
                retry_timeout = max(90, per_file_timeout)
                try:
                    subprocess.run(
                        [
                            acad_exe,
                            "/i",
                            str(dwg.resolve()),
                            "/s",
                            str(retry_scr_path.resolve()),
                        ],
                        stdin=subprocess.DEVNULL,
                        capture_output=True,
                        text=True,
                        timeout=retry_timeout,
                        creationflags=creationflags,
                    )
                except subprocess.TimeoutExpired:
                    timed_out_count += 1
                except OSError as exc:
                    os_error = exc

                try:
                    if target_dxf.is_file() and target_dxf.stat().st_size > 0:
                        results[dwg.name] = target_dxf
                except OSError:
                    pass
    finally:
        shutil.rmtree(scr_dir, ignore_errors=True)

    if len(results) == 0 and timed_out_count > 0:
        raise OdaConverterError(
            "ODA_CONVERSION_TIMEOUT",
            f"AutoCAD Core Console timed out after {per_file_timeout}s per drawing.",
        )
    if len(results) == 0 and os_error is not None:
        raise OdaConverterError(
            "ODA_CONVERSION_FAILED",
            f"Failed to launch AutoCAD Core Console ({type(os_error).__name__}).",
        )

    ordered_input_names = [item.name for item in input_files]
    return {
        name: results[name] for name in ordered_input_names if name in results
    }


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

    backend, converter_exe = resolve_dwg_converter()
    if backend is None or converter_exe is None:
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

    if backend == "autocad":
        return _convert_dwg_dir_via_autocad(
            converter_exe,
            input_files,
            output_dir,
            audit=audit,
            timeout_sec=timeout_sec if audit else min(timeout_sec, 90),
            on_batch_progress=on_batch_progress,
        )

    if backend == "progecad":
        return _convert_dwg_dir_via_progecad(
            converter_exe,
            input_files,
            output_dir,
            audit=audit,
            timeout_sec=timeout_sec if audit else min(timeout_sec, 90),
            on_batch_progress=on_batch_progress,
        )

    oda_exe = converter_exe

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
