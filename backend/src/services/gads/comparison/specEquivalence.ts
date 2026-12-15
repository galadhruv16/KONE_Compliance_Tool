import { GadSpecParamEntry } from '../../../types/gad.js';

export function normalizeText(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toUpperCase();
}

export function normalizeScanProse(value: string): string {
  return value
    .toUpperCase()
    .replace(/[;,.]+/g, ' ')
    .replace(/\bCLB2\b/g, 'CL82')
    .replace(/\bPP1OFT\b/g, 'PP10FT')
    .replace(/\b(SISI|SISL|STSI|STSL)\b/g, 'STST')
    .replace(/\b(WHLLE|WHILE)\b/g, 'WHITE')
    .replace(/\bSIVER\b/g, 'SILVER')
    .replace(/\b(BRUSHIED|BRUSHED\.?)\b/g, 'BRUSHED')
    .replace(/\b(FINIAF|FIMISH|FLNISH)\b/g, 'FINISH')
    .replace(/\bTEXLURED\b/g, 'TEXTURED')
    .replace(/\bPAINLED\b/g, 'PAINTED')
    .replace(/\bSTEAL\b/g, 'STEEL')
    .replace(/\bFNE\b/g, 'FINE')
    .replace(/\b(GOID|GOLID)\b/g, 'GOLD')
    .replace(/\b(RELER|REIER)\b/g, 'REFER')
    .replace(/\bNOLE\b/g, 'NOTE')
    .replace(/\bDOCAMENT\b/g, 'DOCUMENT')
    .replace(/([A-Z])[-–]([A-Z0-9])/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();
}

export function levenshteinSimilarity(a: string, b: string): number {
  const la = a.length;
  const lb = b.length;
  if (la === 0 && lb === 0) return 1;
  if (la === 0 || lb === 0) return 0;
  let prev = Array.from({ length: lb + 1 }, (_, i) => i);
  for (let i = 1; i <= la; i++) {
    const curr = [i];
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= lb; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    prev = curr;
  }
  return 1 - prev[lb] / Math.max(la, lb);
}

export function extractCriticalTokenSignature(normalizedProse: string): string {
  const codeMatches =
    normalizedProse.match(
      /\b(ST\d+(?:AFP)?|CL\d+|HR\d+|PP\d+FT|FB-\d+[A-Z0-9]*|KM\d+|FRD\s*AE|ATS\s*C|OCL\s*AF|OCV\s*AF|ROSE\s*GOLD|SILVER|BRONZE|PURE\s*WHITE|BLACK|BRUSHED|MIRROR|HAIRLINE|TEXTURED|PAINTED|STAINLESS|GLASS|NOT\s*ORDERED|BY\s*CUSTOMER|INCLUDED|FOLLOW\s*PO|DOT\s*MATRIX|LCD|ROUND|SURFACE|FLUSH|BRAILLE|TRAP\s*DOOR)\b/g
    ) ?? [];
  const numMatches = normalizedProse.match(/\b\d+(?:\.\d+)?\b/g) ?? [];
  const uniqCodes = Array.from(new Set(codeMatches.map((m) => m.replace(/\s+/g, '_')))).sort();
  const uniqNums = Array.from(new Set(numMatches)).sort();
  return `${uniqCodes.join(',')}|${uniqNums.join(',')}`;
}

export function areUnitsCompatible(u1: string | null, u2: string | null): boolean {
  if (!u1 || !u2) return true;
  const norm = (u: string) =>
    u.trim().toLowerCase().replace(/²/g, '2').replace(/³/g, '3').replace(/\s+/g, '');
  return norm(u1) === norm(u2);
}

export function hasUnverifiedSide(
  a?: GadSpecParamEntry,
  b?: GadSpecParamEntry
): boolean {
  return (
    a?.verificationStatus === 'NEEDS_VERIFICATION' ||
    b?.verificationStatus === 'NEEDS_VERIFICATION'
  );
}

const SLASH_PAIR_RE = /(\d+)\s*\/\s*(\d+)/;

export function parseSlashPair(value: string): [number, number] | null {
  const m = SLASH_PAIR_RE.exec(value);
  return m ? [Number(m[1]), Number(m[2])] : null;
}

/** Compare SL vs Approved values strictly for codes/numbers while tolerating benign scan typos in prose. */
export function areSpecValuesEquivalent(
  canonKey: string,
  slParam: GadSpecParamEntry,
  appParam: GadSpecParamEntry
): boolean {
  const isPureSlashPair = (v: string) => /^\d+\s*\/\s*\d+$/.test(v.trim());
  if (
    canonKey === 'floors_stops' ||
    (isPureSlashPair(slParam.rawValue) && isPureSlashPair(appParam.rawValue))
  ) {
    const a = parseSlashPair(slParam.rawValue);
    const b = parseSlashPair(appParam.rawValue);
    if (a && b) {
      return a[0] === b[0] && a[1] === b[1];
    }
    const normSlash = (v: string) => normalizeText(v).replace(/\s*\/\s*/g, '/');
    return normSlash(slParam.rawValue) === normSlash(appParam.rawValue);
  }
  if (
    slParam.numericValue !== null &&
    appParam.numericValue !== null &&
    areUnitsCompatible(slParam.unit, appParam.unit)
  ) {
    return Math.abs(slParam.numericValue - appParam.numericValue) <= 1e-6;
  }
  const n1 = normalizeText(slParam.rawValue);
  const n2 = normalizeText(appParam.rawValue);
  if (n1 === n2) return true;

  if (canonKey.startsWith('item_') || canonKey === 'customer_table_note') {
    const p1 = normalizeScanProse(slParam.rawValue);
    const p2 = normalizeScanProse(appParam.rawValue);
    if (p1 === p2) return true;
    const compact1 = p1.replace(/\s+/g, '');
    const compact2 = p2.replace(/\s+/g, '');
    if (compact1 === compact2) return true;
    const sig1 = extractCriticalTokenSignature(p1);
    const sig2 = extractCriticalTokenSignature(p2);
    if (sig1 !== sig2 || sig1 === '|') return false;
    return levenshteinSimilarity(compact1, compact2) >= 0.86;
  }
  return false;
}
