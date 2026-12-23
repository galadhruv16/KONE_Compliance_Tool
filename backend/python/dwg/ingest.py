import os
import re
import shutil
import sys
import tempfile
import zipfile
import zlib
from collections import Counter
from concurrent.futures import ProcessPoolExecutor, as_completed
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

PACKAGE_DIR = Path(__file__).resolve().parent
PYTHON_DIR = PACKAGE_DIR.parent
if str(PYTHON_DIR) not in sys.path:
    sys.path.insert(0, str(PYTHON_DIR))

from pdf_utils import emit_progress  # noqa: E402
from dwg.converter import convert_dwg_dir_to_dxf, detect_cad_magic  # noqa: E402
from dwg.flattener import flatten_dxf_sheet  # noqa: E402
from dwg.renderer import render_flattened_sheet_png  # noqa: E402


MAX_ZIP_ENTRIES = 500
MAX_UNZIPPED_BYTES = 512 * 1024 * 1024
IGNORED_EXTENSIONS = {
    ".bak",
    ".dwl",
    ".dwl2",
    ".log",
    ".tmp",
    ".pdf",
    ".png",
    ".jpg",
    ".jpeg",
    ".bmp",
    ".gif",
    ".txt",
    ".md",
    ".xlsx",
    ".xls",
    ".xlsm",
    ".csv",
    ".doc",
    ".docx",
    ".ppt",
    ".pptx",
    ".err",
    ".sv$",
}
IGNORED_BASENAMES = {".ds_store", "thumbs.db", "desktop.ini"}
SHEET_CATEGORY_ORDER = {"G": 0, "I": 1, "A": 2, "B": 3, "M": 4, "S": 5, "L": 6}
VALID_CAD_EXTENSIONS = {".dwg", ".dxf"}
COPY_MARKER_PATTERN = re.compile(r"-\s*copy\b|copy\s+of|\(\d+\)\s*$", re.IGNORECASE)
DEDUPE_SUFFIX_PATTERN = re.compile(
    r"(?:\s*-\s*copy(?:\s*\(\d+\))?|\s+copy\s+of|\s*\(\d+\))\s*$"
)
SHEET_CODE_PATTERN = re.compile(
    r"(?:^|[-_\s])([GIABMSL])[-_\s]?(\d{1,3})(?=$|[-_.\s(])",
    re.IGNORECASE,
)


class IngestError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def extract_sheet_code_key(filename: str) -> Optional[str]:
    match = SHEET_CODE_PATTERN.search(filename)
    if not match:
        return None
    return f"{match.group(1).upper()}-{match.group(2)}"


def canonical_dedupe_stem(filename: str) -> str:
    base = filename.replace("\\", "/").split("/")[-1]
    stem = os.path.splitext(base)[0].lower()
    stem = re.sub(r"^copy\s+of\s+", "", stem, flags=re.IGNORECASE)
    while True:
        updated = DEDUPE_SUFFIX_PATTERN.sub("", stem)
        if updated == stem:
            break
        stem = updated
    return re.sub(r"\s+", " ", stem).strip()


def _sanitize_disk_basename(entry_name: str) -> str:
    base = entry_name.replace("\\", "/").split("/")[-1]
    base = re.sub(r'[<>:"|?*\x00-\x1f]', "_", base)
    base = base.rstrip(" .")
    return base or "file"


def safe_extract_zip(
    zip_path: Path,
    dest_dir: Path,
    ignored_files: List[Dict[str, str]],
) -> List[Tuple[Path, str]]:
    dest_root = dest_dir.resolve()
    dest_dir.mkdir(parents=True, exist_ok=True)

    try:
        archive = zipfile.ZipFile(zip_path, "r")
    except (zipfile.BadZipFile, OSError, RuntimeError, NotImplementedError, zlib.error, EOFError):
        raise IngestError(
            "INVALID_ZIP_ARCHIVE",
            "Uploaded ZIP archive is corrupt, encrypted, or uses an unsupported compression method.",
        )

    with archive:
        try:
            infos = archive.infolist()
        except (zipfile.BadZipFile, RuntimeError, NotImplementedError, zlib.error, EOFError):
            raise IngestError(
                "INVALID_ZIP_ARCHIVE",
                "Uploaded ZIP archive is corrupt, encrypted, or uses an unsupported compression method.",
            )
        if len(infos) > MAX_ZIP_ENTRIES:
            raise IngestError(
                "ZIP_LIMIT_EXCEEDED",
                f"ZIP archive contains {len(infos)} entries, exceeding the limit of {MAX_ZIP_ENTRIES}.",
            )

        declared_bytes = sum(max(0, int(info.file_size or 0)) for info in infos)
        if declared_bytes > MAX_UNZIPPED_BYTES:
            raise IngestError(
                "ZIP_SIZE_EXCEEDED",
                "ZIP archive exceeds the maximum uncompressed size limit.",
            )

        extracted: List[Tuple[Path, str]] = []
        entry_idx = 0
        written_total = 0

        for info in infos:
            raw_name = info.filename
            normalized = raw_name.replace("\\", "/")

            if ((info.external_attr >> 16) & 0o170000) == 0o120000:
                ignored_files.append(
                    {"originalName": raw_name, "reason": "Blocked unsafe archive symlink"}
                )
                continue

            unsafe_path = (
                normalized.startswith("/")
                or normalized.startswith("\\")
                or bool(re.match(r"^[A-Za-z]:", normalized))
                or ".." in normalized.split("/")
                or "\x00" in normalized
            )
            if unsafe_path:
                ignored_files.append(
                    {"originalName": raw_name, "reason": "Blocked unsafe archive path"}
                )
                continue

            if info.is_dir() or raw_name.endswith(("/", "\\")):
                continue

            lower_normalized = normalized.lower()
            if lower_normalized.startswith("__macosx/") or "/__macosx/" in lower_normalized:
                ignored_files.append(
                    {"originalName": raw_name, "reason": "Ignored non-CAD file"}
                )
                continue

            base_name = normalized.split("/")[-1]
            ext = os.path.splitext(base_name)[1].lower()
            if (
                base_name.lower() in IGNORED_BASENAMES
                or ext in IGNORED_EXTENSIONS
                or ext not in VALID_CAD_EXTENSIONS
            ):
                ignored_files.append(
                    {"originalName": raw_name, "reason": "Ignored non-CAD file"}
                )
                continue

            disk_name = f"entry_{entry_idx:04d}{ext}"
            entry_idx += 1

            out_path = (dest_root / disk_name).resolve()
            if not out_path.is_relative_to(dest_root):
                ignored_files.append(
                    {"originalName": raw_name, "reason": "Blocked unsafe archive path"}
                )
                continue

            try:
                with archive.open(info, "r") as source, open(out_path, "wb") as target:
                    while True:
                        chunk = source.read(64 * 1024)
                        if not chunk:
                            break
                        written_total += len(chunk)
                        if written_total > MAX_UNZIPPED_BYTES:
                            raise IngestError(
                                "ZIP_SIZE_EXCEEDED",
                                "ZIP archive exceeds the maximum uncompressed size limit while extracting.",
                            )
                        target.write(chunk)
            except (zipfile.BadZipFile, RuntimeError, NotImplementedError, zlib.error, EOFError):
                try:
                    out_path.unlink()
                except OSError:
                    pass
                raise IngestError(
                    "INVALID_ZIP_ARCHIVE",
                    "Uploaded ZIP archive is corrupt, encrypted, or uses an unsupported compression method.",
                )
            except Exception:
                try:
                    out_path.unlink()
                except OSError:
                    pass
                raise

            extracted.append((out_path, raw_name))

        return extracted


def _entry_filename(entry: Dict[str, Any]) -> str:
    for key in ("originalFilename", "originalName", "filename"):
        value = entry.get(key)
        if isinstance(value, str) and value:
            return value
    return ""


def flag_suspected_duplicates(entries: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
    filenames = [_entry_filename(entry) for entry in entries]
    canonical_counts = Counter(canonical_dedupe_stem(name) for name in filenames)
    code_counts = Counter(
        code
        for name in filenames
        for code in [extract_sheet_code_key(name)]
        if code is not None
    )

    for entry, filename in zip(entries, filenames):
        base = filename.replace("\\", "/").split("/")[-1]
        stem = os.path.splitext(base)[0]
        reasons: List[str] = []

        if COPY_MARKER_PATTERN.search(stem):
            reasons.append("Filename indicates a duplicate copy (- Copy / copy of / (n))")

        canonical = canonical_dedupe_stem(filename)
        if canonical_counts[canonical] > 1:
            reasons.append(
                f"Shares canonical filename stem '{canonical}' with another file in this slot"
            )

        sheet_code = extract_sheet_code_key(filename)
        if sheet_code is not None and code_counts[sheet_code] > 1:
            reasons.append(f"Duplicate sheet code {sheet_code} detected in multiple files")

        if reasons:
            entry["suspectedDuplicate"] = True
            entry["duplicateReason"] = "; ".join(reasons)
        else:
            entry["suspectedDuplicate"] = False
            entry["duplicateReason"] = None

    return entries


def _failed_inspection_payload(page_number: int) -> Dict[str, Any]:
    return {
        "pageNumber": page_number,
        "layoutNames": [],
        "insunits": None,
        "visibleTextCount": 0,
        "vectorLineCount": 0,
        "dimensionCount": 0,
        "rasterUnderlayCount": 0,
        "unresolvedXrefs": [],
        "offSheetEntityCount": 0,
        "frameSource": "BORDER_FALLBACK",
        "healthStatus": "EXPLODED_OR_RASTER_UNREADABLE",
        "healthWarnings": [
            "DXF structure could not be read by the DWG flattener."
        ],
        "thumbFilename": None,
    }


def _inspect_single_dxf(args: Dict[str, Any]) -> Dict[str, Any]:
    page_number = int(args["pageNumber"])
    dxf_path = Path(str(args["dxfPath"]))
    out_thumbs_dir = args.get("outThumbsDir")
    render_thumbnails = bool(args.get("renderThumbnails"))
    try:
        flattened = flatten_dxf_sheet(dxf_path)
    except Exception:
        return _failed_inspection_payload(page_number)

    health_warnings = list(flattened.health_warnings)
    thumb_filename: Optional[str] = None
    if render_thumbnails and out_thumbs_dir:
        candidate_name = f"page_{page_number:04d}.png"
        try:
            render_flattened_sheet_png(
                flattened,
                Path(str(out_thumbs_dir)) / candidate_name,
                max_width=720,
            )
            thumb_filename = candidate_name
        except Exception:
            health_warnings.append(
                "Thumbnail rendering failed for this DXF sheet."
            )

    visible_text_count = sum(
        1
        for atom in flattened.text_atoms
        if atom.in_frame and not atom.occluded_by_wipeout
    )
    return {
        "pageNumber": page_number,
        "layoutNames": list(flattened.layout_names),
        "insunits": flattened.insunits,
        "visibleTextCount": visible_text_count,
        "vectorLineCount": len(flattened.lines),
        "dimensionCount": len(flattened.dimensions),
        "rasterUnderlayCount": flattened.raster_underlay_count,
        "unresolvedXrefs": list(flattened.unresolved_xrefs),
        "offSheetEntityCount": flattened.off_sheet_entity_count,
        "frameSource": flattened.frame_source,
        "healthStatus": flattened.health_status,
        "healthWarnings": health_warnings,
        "thumbFilename": thumb_filename,
    }


def _apply_inspection(sheet: Dict[str, Any], inspection: Dict[str, Any]) -> None:
    sheet["layoutNames"] = list(inspection.get("layoutNames") or [])
    sheet["insunits"] = inspection.get("insunits")
    sheet["visibleTextCount"] = int(inspection.get("visibleTextCount") or 0)
    sheet["vectorLineCount"] = int(inspection.get("vectorLineCount") or 0)
    sheet["dimensionCount"] = int(inspection.get("dimensionCount") or 0)
    sheet["rasterUnderlayCount"] = int(inspection.get("rasterUnderlayCount") or 0)
    sheet["unresolvedXrefs"] = list(inspection.get("unresolvedXrefs") or [])
    sheet["offSheetEntityCount"] = int(
        inspection.get("offSheetEntityCount") or 0
    )
    sheet["frameSource"] = str(
        inspection.get("frameSource") or "BORDER_FALLBACK"
    )
    sheet["healthStatus"] = str(
        inspection.get("healthStatus") or "EXPLODED_OR_RASTER_UNREADABLE"
    )
    sheet["healthWarnings"] = list(inspection.get("healthWarnings") or [])
    if "thumbFilename" in inspection:
        sheet["thumbFilename"] = inspection.get("thumbFilename")


def _natural_lower_name(filename: str) -> str:
    return re.sub(r"\d+", lambda match: match.group(0).zfill(8), filename.lower())


def _sheet_sort_key(entry: Dict[str, Any]) -> Tuple[int, int, str, str]:
    filename = entry["originalFilename"]
    code = extract_sheet_code_key(filename)
    if code is not None:
        category, digits = code.split("-", 1)
        category_rank = SHEET_CATEGORY_ORDER.get(category, 9)
        numeric_part = int(digits)
    else:
        category_rank = 9
        numeric_part = 10**9
    return (
        category_rank,
        numeric_part,
        _natural_lower_name(filename),
        filename.lower(),
    )


def ingest_cad_slot(config: Dict[str, Any]) -> Dict[str, Any]:
    uploaded_files = config.get("uploadedFiles") or []
    out_files_dir = Path(config["outFilesDir"])
    out_dxf_dir = Path(config["outDxfDir"])
    out_thumbs_dir = Path(config["outThumbsDir"])

    for directory in (out_files_dir, out_dxf_dir, out_thumbs_dir):
        if directory.exists():
            shutil.rmtree(directory, ignore_errors=True)
        directory.mkdir(parents=True, exist_ok=True)

    ignored_files: List[Dict[str, str]] = []
    candidates: List[Dict[str, Any]] = []
    any_zip = False
    total_files_received = 0
    staging_dir = Path(tempfile.mkdtemp(prefix="dwg_ingest_stage_"))
    oda_in_dir = staging_dir / "oda_in"
    oda_out_dir = staging_dir / "oda_out"

    try:
        for upload_index, upload in enumerate(uploaded_files):
            temp_path = Path(str(upload.get("tempPath") or ""))
            original_name = str(upload.get("originalName") or temp_path.name)
            ext = os.path.splitext(original_name)[1].lower() or temp_path.suffix.lower()

            if ext == ".zip":
                any_zip = True
                ignored_before = len(ignored_files)
                extracted = safe_extract_zip(
                    temp_path,
                    staging_dir / f"zip_{upload_index:04d}",
                    ignored_files,
                )
                total_files_received += (len(ignored_files) - ignored_before) + len(extracted)
                emit_progress(
                    "UNPACK",
                    upload_index + 1,
                    max(1, len(uploaded_files)),
                    f"Unpacked {len(extracted)} CAD file(s) from archive.",
                )
                for extracted_path, archive_name in extracted:
                    normalized_archive_name = archive_name.replace("\\", "/")
                    candidates.append(
                        {
                            "stagedPath": extracted_path,
                            "originalFilename": normalized_archive_name.split("/")[-1],
                            "relativePath": normalized_archive_name,
                            "sizeBytes": extracted_path.stat().st_size,
                        }
                    )
                continue

            total_files_received += 1
            if ext not in VALID_CAD_EXTENSIONS:
                ignored_files.append(
                    {"originalName": original_name, "reason": "Ignored non-CAD file"}
                )
                continue

            staged_path = staging_dir / f"direct_{upload_index:04d}{ext}"
            shutil.copy2(temp_path, staged_path)
            normalized_name = original_name.replace("\\", "/")
            candidates.append(
                {
                    "stagedPath": staged_path,
                    "originalFilename": normalized_name.split("/")[-1],
                    "relativePath": normalized_name,
                    "sizeBytes": staged_path.stat().st_size,
                }
            )

        valid_records: List[Dict[str, Any]] = []
        for index, candidate in enumerate(candidates):
            magic_format, magic_version = detect_cad_magic(candidate["stagedPath"])
            emit_progress(
                "INSPECT",
                index + 1,
                max(1, len(candidates)),
                f"Validating CAD file {index + 1} of {len(candidates)}...",
            )
            if magic_format not in ("DWG", "DXF"):
                ignored_files.append(
                    {
                        "originalName": candidate["relativePath"],
                        "reason": "Unrecognized or corrupt CAD file header",
                    }
                )
                continue
            candidate["sourceFormat"] = magic_format
            candidate["dwgVersion"] = magic_version
            valid_records.append(candidate)

        if not valid_records:
            raise IngestError(
                "NO_VALID_CAD_FILES",
                "No valid .dwg or .dxf CAD drawings were found in the upload.",
            )

        valid_records.sort(key=_sheet_sort_key)

        dwg_records: List[Dict[str, Any]] = []
        for index, record in enumerate(valid_records):
            page_number = index + 1
            stored_base = f"sheet_{page_number:04d}"
            record["pageNumber"] = page_number
            if record["sourceFormat"] == "DWG":
                stored_dwg_name = f"{stored_base}.dwg"
                shutil.copy2(record["stagedPath"], out_files_dir / stored_dwg_name)
                record["storedDwgFilename"] = stored_dwg_name
                record["storedDxfFilename"] = None
                dwg_records.append(record)
            else:
                stored_dxf_name = f"{stored_base}.dxf"
                shutil.copy2(record["stagedPath"], out_dxf_dir / stored_dxf_name)
                record["storedDwgFilename"] = None
                record["storedDxfFilename"] = stored_dxf_name

        if dwg_records:
            oda_in_dir.mkdir(parents=True, exist_ok=True)
            oda_out_dir.mkdir(parents=True, exist_ok=True)
            for record in dwg_records:
                safe_name = f"sheet_{record['pageNumber']:04d}.dwg"
                shutil.copy2(record["stagedPath"], oda_in_dir / safe_name)

            emit_progress(
                "CONVERT",
                1,
                1,
                f"Converting {len(dwg_records)} DWG sheet(s) to DXF with ODA File Converter...",
            )
            converted = convert_dwg_dir_to_dxf(oda_in_dir, oda_out_dir)

            for record in dwg_records:
                safe_name = f"sheet_{record['pageNumber']:04d}.dwg"
                dxf_path = converted.get(safe_name)
                if dxf_path is not None and Path(dxf_path).is_file():
                    stored_dxf_name = f"sheet_{record['pageNumber']:04d}.dxf"
                    shutil.move(str(dxf_path), str(out_dxf_dir / stored_dxf_name))
                    record["storedDxfFilename"] = stored_dxf_name
                else:
                    record["conversionFailed"] = True

        sheets: List[Dict[str, Any]] = []
        for index, record in enumerate(valid_records):
            conversion_failed = bool(record.get("conversionFailed"))
            sheets.append(
                {
                    "sheetIndex": index,
                    "pageNumber": index + 1,
                    "originalFilename": record["originalFilename"],
                    "relativePath": record["relativePath"],
                    "storedDwgFilename": record["storedDwgFilename"],
                    "storedDxfFilename": record["storedDxfFilename"],
                    "sizeBytes": int(record["sizeBytes"]),
                    "sourceFormat": record["sourceFormat"],
                    "dwgVersion": record["dwgVersion"],
                    "layoutNames": [],
                    "insunits": None,
                    "visibleTextCount": 0,
                    "vectorLineCount": 0,
                    "dimensionCount": 0,
                    "rasterUnderlayCount": 0,
                    "unresolvedXrefs": [],
                    "offSheetEntityCount": 0,
                    "frameSource": "PENDING",
                    "healthStatus": "CONVERSION_FAILED" if conversion_failed else "HEALTHY",
                    "healthWarnings": (
                        ["ODA File Converter failed to convert this DWG to DXF."]
                        if conversion_failed
                        else []
                    ),
                    "suspectedDuplicate": False,
                    "duplicateReason": None,
                    "thumbFilename": None,
                    "effectiveSkipped": conversion_failed,
                    "manualOverride": None,
                }
            )

        render_thumbnails = bool(config.get("renderThumbnails"))
        inspect_tasks = [
            {
                "pageNumber": int(sheet["pageNumber"]),
                "dxfPath": str(out_dxf_dir / str(sheet["storedDxfFilename"])),
                "outThumbsDir": str(out_thumbs_dir) if render_thumbnails else None,
                "renderThumbnails": render_thumbnails,
            }
            for sheet in sheets
            if sheet["healthStatus"] != "CONVERSION_FAILED"
            and sheet["storedDxfFilename"]
        ]
        inspections_by_page: Dict[int, Dict[str, Any]] = {}
        if inspect_tasks:
            total_tasks = len(inspect_tasks)
            if total_tasks <= 1:
                for index, task in enumerate(inspect_tasks):
                    page_number = int(task["pageNumber"])
                    inspections_by_page[page_number] = _inspect_single_dxf(task)
                    emit_progress(
                        "INSPECT",
                        index + 1,
                        total_tasks,
                        f"Flattened DXF sheet {index + 1} of {total_tasks}.",
                        page_number=page_number,
                    )
            else:
                max_workers = min(4, os.cpu_count() or 2)
                with ProcessPoolExecutor(max_workers=max_workers) as executor:
                    futures = {
                        executor.submit(_inspect_single_dxf, task): task
                        for task in inspect_tasks
                    }
                    completed = 0
                    for future in as_completed(futures):
                        task = futures[future]
                        page_number = int(task["pageNumber"])
                        try:
                            result = future.result()
                        except Exception:
                            result = _failed_inspection_payload(page_number)
                        inspections_by_page[page_number] = result
                        completed += 1
                        emit_progress(
                            "INSPECT",
                            completed,
                            total_tasks,
                            f"Flattened DXF sheet {completed} of {total_tasks}.",
                            page_number=page_number,
                        )
            for sheet in sheets:
                inspection = inspections_by_page.get(int(sheet["pageNumber"]))
                if inspection is not None:
                    _apply_inspection(sheet, inspection)

        flag_suspected_duplicates(sheets)

        emit_progress(
            "FINALIZE",
            len(sheets),
            max(1, len(sheets)),
            f"CAD ingest ready: {len(sheets)} sheet(s), {len(ignored_files)} ignored file(s).",
        )

        return {
            "ok": True,
            "uploadKind": "ZIP" if any_zip else "MULTI_FILE",
            "totalFilesReceived": total_files_received,
            "activeSheetCount": sum(1 for sheet in sheets if not sheet["effectiveSkipped"]),
            "ignoredFiles": ignored_files,
            "sheets": sheets,
        }
    finally:
        shutil.rmtree(staging_dir, ignore_errors=True)
