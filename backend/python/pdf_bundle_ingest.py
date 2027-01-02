import json
import os
import re
import shutil
import sys
import tempfile
import zipfile
import zlib
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import fitz  # PyMuPDF

SCRIPT_DIR = str(Path(__file__).resolve().parent)
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

from pdf_inventory import MAX_PDF_PAGES, inspect_and_render  # noqa: E402
from pdf_utils import emit_progress  # noqa: E402


MAX_ZIP_ENTRIES = 1000
MAX_UNZIPPED_BYTES = 1024 * 1024 * 1024  # 1 GB PDF payload ceiling
SHEET_CATEGORY_ORDER = {"G": 0, "I": 1, "A": 2, "B": 3, "M": 4, "S": 5, "L": 6}
CAD_EXTENSIONS = {".dwg", ".dxf"}
IGNORED_BASENAMES = {".ds_store", "thumbs.db", "desktop.ini"}
SHEET_CODE_PATTERN = re.compile(
    r"(?:^|[-_\s])([GIABMSL])[-_\s]?(\d{1,3})(?=$|[-_.\s(])",
    re.IGNORECASE,
)


class BundleIngestError(RuntimeError):
    def __init__(self, code: str, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def _natural_key(text: str) -> List[Any]:
    return [int(part) if part.isdigit() else part.lower() for part in re.split(r"(\d+)", text)]


def _parse_sheet_sort_key(filename: str) -> Tuple[int, int]:
    match = SHEET_CODE_PATTERN.search(filename)
    if not match:
        return (99, 9999)
    cat = match.group(1).upper()
    num = int(match.group(2))
    return (SHEET_CATEGORY_ORDER.get(cat, 99), num)


def _parent_dir_lower(rel_path: str) -> str:
    norm = rel_path.replace("\\", "/").strip("/")
    if "/" in norm:
        return norm.rsplit("/", 1)[0].lower()
    return ""


def _has_pdf_magic(file_path: Path) -> bool:
    try:
        with open(file_path, "rb") as fh:
            head = fh.read(1024)
        return b"%PDF-" in head
    except OSError:
        return False


def _is_ignored_junk(norm_path: str) -> bool:
    lower = norm_path.lower()
    if lower.startswith("__macosx/") or "/__macosx/" in lower:
        return True
    base = norm_path.split("/")[-1].lower()
    return base in IGNORED_BASENAMES


def _safe_extract_pdf_zip(
    zip_path: Path,
    dest_dir: Path,
    ignored_files: List[Dict[str, str]],
    budget: Optional[Dict[str, int]] = None,
) -> List[Tuple[Path, str]]:
    if budget is None:
        budget = {"entries": 0, "bytes": 0}
    dest_root = dest_dir.resolve()
    dest_dir.mkdir(parents=True, exist_ok=True)

    try:
        archive = zipfile.ZipFile(zip_path, "r")
    except (zipfile.BadZipFile, OSError, RuntimeError, NotImplementedError, zlib.error, EOFError):
        raise BundleIngestError(
            "INVALID_ZIP_ARCHIVE",
            "Uploaded ZIP archive is corrupt, encrypted, or uses an unsupported compression method.",
        )

    with archive:
        try:
            infos = archive.infolist()
        except (zipfile.BadZipFile, RuntimeError, NotImplementedError, zlib.error, EOFError):
            raise BundleIngestError(
                "INVALID_ZIP_ARCHIVE",
                "Uploaded ZIP archive is corrupt, encrypted, or uses an unsupported compression method.",
            )

        # Check for mixed CAD entries inside the archive first
        for info in infos:
            if info.is_dir() or info.filename.endswith(("/", "\\")):
                continue
            normalized = info.filename.replace("\\", "/")
            if _is_ignored_junk(normalized):
                continue
            ext = os.path.splitext(normalized.split("/")[-1])[1].lower()
            if ext in CAD_EXTENSIONS:
                raise BundleIngestError(
                    "MIXED_SLOT_FORMAT_NOT_ALLOWED",
                    "Cannot mix CAD (.dwg/.dxf) and PDF files in the same slot.",
                )

        pdf_infos = [
            info
            for info in infos
            if not info.is_dir()
            and not info.filename.endswith(("/", "\\"))
            and not _is_ignored_junk(info.filename.replace("\\", "/"))
            and os.path.splitext(info.filename.replace("\\", "/").split("/")[-1])[1].lower() == ".pdf"
        ]
        if budget["entries"] + len(pdf_infos) > MAX_ZIP_ENTRIES:
            raise BundleIngestError(
                "ZIP_LIMIT_EXCEEDED",
                f"Uploaded ZIP archive(s) contain {budget['entries'] + len(pdf_infos)} PDF entries, exceeding the cumulative limit of {MAX_ZIP_ENTRIES}.",
            )

        declared_bytes = sum(max(0, int(info.file_size or 0)) for info in pdf_infos)
        if budget["bytes"] + declared_bytes > MAX_UNZIPPED_BYTES:
            raise BundleIngestError(
                "ZIP_SIZE_EXCEEDED",
                "Uploaded ZIP archive(s) exceed the cumulative maximum uncompressed size limit (1 GB).",
            )

        extracted: List[Tuple[Path, str]] = []
        entry_idx = 0
        written_total = budget["bytes"]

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

            if _is_ignored_junk(normalized):
                ignored_files.append(
                    {"originalName": raw_name, "reason": "Ignored OS metadata file"}
                )
                continue

            base_name = normalized.split("/")[-1]
            ext = os.path.splitext(base_name)[1].lower()
            if ext != ".pdf":
                ignored_files.append(
                    {"originalName": raw_name, "reason": "Ignored non-PDF file"}
                )
                continue

            disk_name = f"entry_{entry_idx:04d}.pdf"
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
                            raise BundleIngestError(
                                "ZIP_SIZE_EXCEEDED",
                                "ZIP archive exceeds the maximum uncompressed size limit while extracting.",
                            )
                        target.write(chunk)
            except (zipfile.BadZipFile, RuntimeError, NotImplementedError, zlib.error, EOFError):
                try:
                    out_path.unlink()
                except OSError:
                    pass
                raise BundleIngestError(
                    "INVALID_ZIP_ARCHIVE",
                    "Uploaded ZIP archive is corrupt, encrypted, or uses an unsupported compression method.",
                )
            except Exception:
                try:
                    out_path.unlink()
                except OSError:
                    pass
                raise

            extracted.append((out_path, normalized))

        budget["entries"] += len(extracted)
        budget["bytes"] = written_total
        return extracted


def _validate_pdf_page_count(pdf_path: Path, display_name: str) -> int:
    if not _has_pdf_magic(pdf_path):
        raise BundleIngestError(
            "CORRUPT_PDF_FILE",
            f"The file '{display_name}' does not have valid PDF header magic bytes.",
        )
    try:
        doc = fitz.open(str(pdf_path))
    except Exception:
        raise BundleIngestError(
            "CORRUPT_PDF_FILE",
            f"The file '{display_name}' is not a valid readable PDF.",
        )
    try:
        if doc.needs_pass or doc.is_encrypted:
            raise BundleIngestError(
                "ENCRYPTED_PDF_NOT_SUPPORTED",
                f"Password-protected or encrypted PDF '{display_name}' is not supported.",
            )
        count = int(doc.page_count)
        if count <= 0:
            raise BundleIngestError(
                "EMPTY_PDF_FILE",
                f"The PDF '{display_name}' contains zero pages.",
            )
        return count
    finally:
        doc.close()


def ingest_pdf_bundle(config: Dict[str, Any]) -> Dict[str, Any]:
    uploaded_files = list(config.get("uploadedFiles") or [])
    out_pdf_path = Path(os.path.abspath(str(config["outPdfPath"])))
    out_thumbs_dir = Path(os.path.abspath(str(config["outThumbsDir"])))
    out_pdf_path.parent.mkdir(parents=True, exist_ok=True)

    staging_root = Path(tempfile.mkdtemp(prefix=".pdf_bundle_", dir=str(out_pdf_path.parent)))
    ignored_files: List[Dict[str, str]] = []
    candidates: List[Dict[str, Any]] = []
    saw_zip = False
    zip_budget: Dict[str, int] = {"entries": 0, "bytes": 0}
    total_files_received = len(uploaded_files)

    try:
        emit_progress("BUNDLE_INGEST", 0, max(1, total_files_received), "Validating uploaded PDF files...")

        for idx, item in enumerate(uploaded_files):
            temp_path = Path(os.path.abspath(str(item["tempPath"])))
            orig_name = str(item.get("originalName") or temp_path.name)
            rel_path = str(item.get("relativePath") or orig_name).replace("\\", "/")

            if _is_ignored_junk(rel_path):
                ignored_files.append({"originalName": rel_path, "reason": "Ignored OS metadata file"})
                continue

            ext = os.path.splitext(orig_name)[1].lower()
            if ext in CAD_EXTENSIONS:
                raise BundleIngestError(
                    "MIXED_SLOT_FORMAT_NOT_ALLOWED",
                    "Cannot mix CAD (.dwg/.dxf) and PDF files in the same slot.",
                )

            if ext == ".zip":
                saw_zip = True
                zip_dir = staging_root / f"zip_{idx:03d}"
                extracted = _safe_extract_pdf_zip(
                    temp_path, zip_dir, ignored_files, budget=zip_budget
                )
                for ex_path, ex_rel in extracted:
                    base = ex_rel.split("/")[-1]
                    candidates.append(
                        {
                            "path": ex_path,
                            "originalFilename": base,
                            "relativePath": ex_rel,
                        }
                    )
            elif ext == ".pdf":
                candidates.append(
                    {
                        "path": temp_path,
                        "originalFilename": orig_name.replace("\\", "/").split("/")[-1],
                        "relativePath": rel_path,
                    }
                )
            else:
                ignored_files.append({"originalName": rel_path, "reason": "Ignored non-PDF file"})

        if not candidates:
            raise BundleIngestError(
                "NO_VALID_PDF_FILES",
                "No valid PDF (.pdf) files were found in the upload.",
            )

        # Deterministic sort: parent folder -> sheet category (G->I->A->B->M->S->L) -> sheet number -> natural filename
        def sort_key(entry: Dict[str, Any]) -> Tuple[str, int, int, List[Any]]:
            parent = _parent_dir_lower(entry["relativePath"])
            cat_rank, sheet_num = _parse_sheet_sort_key(entry["originalFilename"])
            return (parent, cat_rank, sheet_num, _natural_key(entry["originalFilename"]))

        candidates.sort(key=sort_key)

        total_pages = 0
        for idx, entry in enumerate(candidates):
            emit_progress(
                "BUNDLE_VALIDATE",
                idx + 1,
                len(candidates),
                f"Validating {entry['originalFilename']} ({idx + 1}/{len(candidates)})...",
            )
            page_count = _validate_pdf_page_count(entry["path"], entry["originalFilename"])
            entry["pageCount"] = page_count
            entry["sizeBytes"] = int(entry["path"].stat().st_size)
            total_pages += page_count
            if total_pages > MAX_PDF_PAGES:
                raise BundleIngestError(
                    "PDF_PAGE_LIMIT_EXCEEDED",
                    f"Combined PDF bundle has {total_pages} pages, exceeding the maximum limit of {MAX_PDF_PAGES} pages.",
                )

        source_files: List[Dict[str, Any]] = []
        if len(candidates) == 1:
            single = candidates[0]
            upload_kind = "ZIP" if saw_zip else "SINGLE_PDF"
            shutil.copy2(str(single["path"]), str(out_pdf_path))
            source_files.append(
                {
                    "fileIndex": 0,
                    "originalFilename": single["originalFilename"],
                    "relativePath": single["relativePath"],
                    "startPage": 1,
                    "endPage": single["pageCount"],
                    "pageCount": single["pageCount"],
                    "sizeBytes": single["sizeBytes"],
                }
            )
        else:
            upload_kind = "ZIP" if saw_zip else "MULTI_PDF"
            merged = fitz.open()
            cursor = 1
            try:
                for file_idx, entry in enumerate(candidates):
                    emit_progress(
                        "BUNDLE_MERGE",
                        file_idx + 1,
                        len(candidates),
                        f"Merging {entry['originalFilename']} ({file_idx + 1}/{len(candidates)})...",
                    )
                    src_doc = fitz.open(str(entry["path"]))
                    try:
                        merged.insert_pdf(src_doc)
                    finally:
                        src_doc.close()
                    pc = int(entry["pageCount"])
                    source_files.append(
                        {
                            "fileIndex": file_idx,
                            "originalFilename": entry["originalFilename"],
                            "relativePath": entry["relativePath"],
                            "startPage": cursor,
                            "endPage": cursor + pc - 1,
                            "pageCount": pc,
                            "sizeBytes": entry["sizeBytes"],
                        }
                    )
                    cursor += pc
                merged.save(str(out_pdf_path))
            finally:
                merged.close()

        inventory = inspect_and_render(out_pdf_path, out_thumbs_dir)
        if not inventory.get("ok"):
            return inventory

        return {
            **inventory,
            "ok": True,
            "uploadKind": upload_kind,
            "totalFilesReceived": total_files_received,
            "ignoredFiles": ignored_files,
            "sourceFiles": source_files,
            "sizeBytes": int(out_pdf_path.stat().st_size),
        }
    finally:
        shutil.rmtree(staging_root, ignore_errors=True)


def main() -> int:
    if len(sys.argv) < 3 or sys.argv[1] != "--input":
        sys.stdout.write(
            json.dumps(
                {
                    "ok": False,
                    "code": "INVALID_WORKER_ARGS",
                    "message": "Usage: pdf_bundle_ingest.py --input <config.json>",
                }
            )
        )
        return 1

    config_path = Path(os.path.abspath(sys.argv[2]))
    try:
        config = json.loads(config_path.read_text(encoding="utf-8"))
        result = ingest_pdf_bundle(config)
        sys.stdout.write(json.dumps(result))
        return 0 if result.get("ok") else 1
    except BundleIngestError as exc:
        sys.stdout.write(json.dumps({"ok": False, "code": exc.code, "message": exc.message}))
        return 1
    except Exception as exc:
        sys.stdout.write(
            json.dumps(
                {
                    "ok": False,
                    "code": "PDF_BUNDLE_INGEST_FAILED",
                    "message": f"PDF bundle ingest failed: {exc}",
                }
            )
        )
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
