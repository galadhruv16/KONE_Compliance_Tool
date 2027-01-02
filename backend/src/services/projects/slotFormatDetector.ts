import fs from 'node:fs/promises';
import path from 'node:path';
import type { UnifiedSlotFormat } from '../../types/project.js';
import { PdfValidationError } from '../gads/pdfInventory.service.js';

const CAD_EXTENSIONS = new Set(['.dwg', '.dxf']);
const PDF_EXTENSIONS = new Set(['.pdf']);
const IGNORED_BASENAMES = new Set(['.ds_store', 'thumbs.db', 'desktop.ini']);

const EOCD_SIG = 0x06054b50;
const CD_HEADER_SIG = 0x02014b50;
const MAX_EOCD_SCAN_BYTES = 65_557; // 22-byte EOCD + max 65535-byte comment

function isIgnoredEntry(rawName: string): boolean {
  const norm = rawName.replace(/\\/g, '/').toLowerCase();
  if (norm.startsWith('__macosx/') || norm.includes('/__macosx/')) return true;
  if (norm.endsWith('/')) return true;
  const base = norm.split('/').pop() ?? '';
  return IGNORED_BASENAMES.has(base);
}

/**
 * Zero-dependency reader for ZIP / ZIP64 Central Directory filenames.
 * Returns null if the file is unreadable or not a valid ZIP archive so
 * callers can surface the canonical INVALID_ZIP_ARCHIVE error.
 */
const ZIP64_EOCD_LOCATOR_SIG = 0x07064b50;
const ZIP64_EOCD_SIG = 0x06064b50;

export async function inspectZipEntryNames(zipPath: string): Promise<string[] | null> {
  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(zipPath, 'r');
    const st = await handle.stat();
    if (st.size < 22) return null;

    const tailLen = Math.min(st.size, MAX_EOCD_SCAN_BYTES);
    const tailBuf = Buffer.alloc(tailLen);
    const tailRead = await handle.read(tailBuf, 0, tailLen, st.size - tailLen);
    if (tailRead.bytesRead < tailLen) return null;

    let eocdOffset = -1;
    for (let i = tailLen - 22; i >= 0; i -= 1) {
      if (tailBuf.readUInt32LE(i) === EOCD_SIG) {
        eocdOffset = i;
        break;
      }
    }
    if (eocdOffset < 0) return null;

    let cdSizeNum = tailBuf.readUInt32LE(eocdOffset + 12);
    let cdOffsetNum = tailBuf.readUInt32LE(eocdOffset + 16);

    if (cdOffsetNum === 0xffffffff || cdSizeNum === 0xffffffff) {
      // ZIP64 EOCD Locator sits 20 bytes immediately before the standard EOCD record.
      const locOffset = eocdOffset - 20;
      if (locOffset < 0 || tailBuf.readUInt32LE(locOffset) !== ZIP64_EOCD_LOCATOR_SIG) {
        return null;
      }
      const zip64EocdAbs = tailBuf.readBigUInt64LE(locOffset + 8);
      if (zip64EocdAbs > BigInt(Number.MAX_SAFE_INTEGER)) return null;
      const eocd64Pos = Number(zip64EocdAbs);
      if (eocd64Pos + 56 > st.size) return null;
      const eocd64Buf = Buffer.alloc(56);
      const eocd64Read = await handle.read(eocd64Buf, 0, 56, eocd64Pos);
      if (eocd64Read.bytesRead < 56 || eocd64Buf.readUInt32LE(0) !== ZIP64_EOCD_SIG) {
        return null;
      }
      const cdSizeBig = eocd64Buf.readBigUInt64LE(40);
      const cdOffsetBig = eocd64Buf.readBigUInt64LE(48);
      if (
        cdSizeBig > BigInt(64 * 1024 * 1024) ||
        cdOffsetBig > BigInt(Number.MAX_SAFE_INTEGER)
      ) {
        return null;
      }
      cdSizeNum = Number(cdSizeBig);
      cdOffsetNum = Number(cdOffsetBig);
    }

    if (cdSizeNum === 0) return [];
    if (cdOffsetNum + cdSizeNum > st.size || cdSizeNum > 64 * 1024 * 1024) {
      return null;
    }

    const cdBuf = Buffer.alloc(cdSizeNum);
    const cdRead = await handle.read(cdBuf, 0, cdSizeNum, cdOffsetNum);
    if (cdRead.bytesRead < cdSizeNum) return null;

    const names: string[] = [];
    let pos = 0;
    while (pos + 46 <= cdBuf.length) {
      if (cdBuf.readUInt32LE(pos) !== CD_HEADER_SIG) break;
      const nameLen = cdBuf.readUInt16LE(pos + 28);
      const extraLen = cdBuf.readUInt16LE(pos + 30);
      const commentLen = cdBuf.readUInt16LE(pos + 32);
      const nameStart = pos + 46;
      const nameEnd = nameStart + nameLen;
      if (nameEnd > cdBuf.length) break;
      const entryName = cdBuf.toString('utf8', nameStart, nameEnd);
      names.push(entryName);
      pos = nameEnd + extraLen + commentLen;
    }
    return names;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

export async function detectSlotUploadFormat(
  files: Array<{ tempPath: string; originalName: string }>,
  requestedFormat: 'CAD' | 'PDF' | 'AUTO' = 'AUTO'
): Promise<UnifiedSlotFormat> {
  let hasCad = false;
  let hasPdf = false;

  for (const file of files) {
    if (isIgnoredEntry(file.originalName)) continue;
    const ext = path.extname(file.originalName).toLowerCase();
    if (CAD_EXTENSIONS.has(ext)) {
      hasCad = true;
    } else if (PDF_EXTENSIONS.has(ext)) {
      hasPdf = true;
    } else if (ext === '.zip') {
      const zipEntries = await inspectZipEntryNames(file.tempPath);
      if (zipEntries === null) {
        throw new PdfValidationError(
          'INVALID_ZIP_ARCHIVE',
          `Uploaded ZIP archive "${path.basename(file.originalName)}" is corrupt or unreadable.`,
          400
        );
      }
      for (const entryName of zipEntries) {
        if (isIgnoredEntry(entryName)) continue;
        const entryExt = path.extname(entryName).toLowerCase();
        if (CAD_EXTENSIONS.has(entryExt)) hasCad = true;
        else if (PDF_EXTENSIONS.has(entryExt)) hasPdf = true;
      }
    }
  }

  if (hasCad && hasPdf) {
    throw new PdfValidationError(
      'MIXED_SLOT_FORMAT_NOT_ALLOWED',
      'Cannot mix CAD (.dwg/.dxf) and PDF files in the same slot. Upload either CAD or PDF.',
      400
    );
  }

  if (requestedFormat === 'CAD' && hasPdf) {
    throw new PdfValidationError(
      'MIXED_SLOT_FORMAT_NOT_ALLOWED',
      'This slot is set to CAD (.dwg/.dxf), but PDF files were uploaded.',
      400
    );
  }
  if (requestedFormat === 'PDF' && hasCad) {
    throw new PdfValidationError(
      'MIXED_SLOT_FORMAT_NOT_ALLOWED',
      'This slot is set to PDF (.pdf), but CAD (.dwg/.dxf) files were uploaded.',
      400
    );
  }

  if (hasCad) return 'CAD';
  if (hasPdf) return 'PDF';

  if (requestedFormat === 'PDF') return 'PDF';
  if (requestedFormat === 'CAD') return 'CAD';

  throw new PdfValidationError(
    'NO_SUPPORTED_DRAWING_FILES',
    'No supported CAD (.dwg, .dxf) or PDF (.pdf) files were found in the upload.',
    400
  );
}
