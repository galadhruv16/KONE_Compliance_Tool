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
  const polarityTokens = new Set<string>();
  const phraseRules: Array<[RegExp, string]> = [
    [/\bNOT\s+INCLUDED\b/g, 'POL_NOT_INCLUDED'],
    [/\bNOT\s+ORDERED\b/g, 'POL_NOT_ORDERED'],
    [/\bNOT\s+REQUIRED\b/g, 'POL_NOT_REQUIRED'],
    [/\bNOT\s+APPLICABLE\b/g, 'POL_NOT_APPLICABLE'],
    [/\bNOT\s+PROVIDED\b/g, 'POL_NOT_PROVIDED'],
  ];
  let polarityScrubbed = normalizedProse;
  for (const [re, token] of phraseRules) {
    if (re.test(polarityScrubbed)) {
      polarityTokens.add(token);
      polarityScrubbed = polarityScrubbed.replace(re, ' ');
    }
  }
  const singlePolarityRules: Array<[RegExp, string]> = [
    [/\bEXCLUDED\b/g, 'POL_EXCLUDED'],
    [/\bWITHOUT\b/g, 'POL_WITHOUT'],
    [/\bWITH\b/g, 'POL_WITH'],
    [/\bINCLUDED\b/g, 'POL_INCLUDED'],
    [/\bREQUIRED\b/g, 'POL_REQUIRED'],
    [/\bOPTIONAL\b/g, 'POL_OPTIONAL'],
    [/\bNO\b/g, 'POL_NO'],
    [/\bYES\b/g, 'POL_YES'],
    [/\bNONE\b/g, 'POL_NONE'],
    [/\bABSENT\b/g, 'POL_ABSENT'],
    [/\bPRESENT\b/g, 'POL_PRESENT'],
    [/\bLEFT\b/g, 'DIR_LEFT'],
    [/\bRIGHT\b/g, 'DIR_RIGHT'],
    [/\bCENT(?:ER|RE)\b/g, 'DIR_CENTER'],
    [/\bFRONT\b/g, 'DIR_FRONT'],
    [/\bREAR\b/g, 'DIR_REAR'],
    [/\bSIDE\b/g, 'DIR_SIDE'],
    [/\bMANUAL\b/g, 'MODE_MANUAL'],
    [/\bAUTO(?:MATIC)?\b/g, 'MODE_AUTO'],
    [/\bMATT?E?\b/g, 'FIN_MATTE'],
    [/\bGLOSS(?:Y)?\b/g, 'FIN_GLOSS'],
    [/\bSINGLE\b/g, 'CFG_SINGLE'],
    [/\bDOUBLE\b/g, 'CFG_DOUBLE'],
    [/\bTHROUGH\b/g, 'CFG_THROUGH'],
    [/\bPUSH\b/g, 'SW_PUSH'],
    [/\bTOUCH\b/g, 'SW_TOUCH'],
    [/\bSPOT\b/g, 'LT_SPOT'],
    [/\bSTRIP\b/g, 'LT_STRIP'],
  ];
  for (const [re, token] of singlePolarityRules) {
    if (re.test(polarityScrubbed)) {
      polarityTokens.add(token);
    }
  }

  const codeMatches =
    normalizedProse.match(
      /\b(ST\d+(?:AFP)?|CL\d+|HR\d+|PP\d+FT|FB-\d+[A-Z0-9]*|KM\d+|FRD\s*AE|ATS\s*C|OCL\s*AF|OCV\s*AF|ROSE\s*GOLD|SILVER|BRONZE|PURE\s*WHITE|BLACK|BRUSHED|MIRROR|HAIRLINE|TEXTURED|PAINTED|STAINLESS|GLASS|NOT\s*ORDERED|BY\s*CUSTOMER|INCLUDED|FOLLOW\s*PO|DOT\s*MATRIX|LCD|ROUND|SURFACE|FLUSH|BRAILLE|TRAP\s*DOOR)\b/g
    ) ?? [];
  const numMatches = normalizedProse.match(/\b\d+(?:\.\d+)?\b/g) ?? [];
  const uniqCodes = Array.from(new Set(codeMatches.map((m) => m.replace(/\s+/g, '_')))).sort();
  const uniqNums = Array.from(new Set(numMatches)).sort();
  const uniqPol = Array.from(polarityTokens).sort();
  return `${uniqCodes.join(',')}|${uniqNums.join(',')}|${uniqPol.join(',')}`;
}

export const UNITLESS_SPEC_KEYS = new Set<string>([
  'num_persons',
  'car_entrances',
  'floors_stops',
  'safety_code',
  'kone_product_type',
  'equipment_number',
]);

const STRUCTURAL_MM_DIMENSION_KEYS = new Set<string>([
  'shaft_headroom_sh',
  'pit_depth_ph',
  'car_height_ch',
  'top_floor_datum_e',
  'top_height_ht',
  'door_clear_height_hh',
  'door_raw_height_hr',
  'shaft_width_ww',
  'total_shaft_width_ww',
  'shaft_depth_wd',
  'car_dbg',
  'cwt_dbg',
  'guide_rail_dbg',
  'car_width_bb',
  'car_depth_dd',
  'door_clear_width_ll',
  'door_raw_width_lr',
  'car_internal_width',
  'car_internal_depth',
  'car_internal_height',
  'door_width',
  'door_height',
  'b_sheet_shaft_height',
  'cop_main_width_mm',
  'cop_ext_width_mm',
  'cop_lower_plate_width_mm',
  'cop_ext_display_width_mm',
  'travel',
  'b_sheet_travel',
  'travel_height',
]);

const TRAVEL_KEYS = new Set<string>(['travel', 'b_sheet_travel', 'travel_height']);

const LENGTH_CONVERSION_KEYS = new Set<string>([
  ...STRUCTURAL_MM_DIMENSION_KEYS,
]);

const PURE_UNIT_CODES = new Set<string>([
  'MM',
  'CM',
  'M2',
  'M3',
  'KG',
  'HZ',
  'KW',
  'AMP',
  'VAC',
  'VDC',
]);

export function normalizeUnitString(u: string | null | undefined): string | null {
  if (!u) return null;
  const cleaned = u
    .trim()
    .toLowerCase()
    .replace(/²/g, '2')
    .replace(/³/g, '3')
    .replace(/\s+/g, '');
  if (!cleaned) return null;
  if (cleaned === 'mps' || cleaned === 'm/sec') return 'm/s';
  if (cleaned === 'mps2' || cleaned === 'm/s^2') return 'm/s2';
  if (cleaned === 'sq.m' || cleaned === 'sqm' || cleaned === 'm^2') return 'm2';
  return cleaned;
}

export function extractStrictAlphanumericCodes(normalizedProse: string): string[] {
  const matches =
    normalizedProse.match(/\b(?:[A-Z]{1,5}-?\d+[A-Z0-9-]*|\d+[A-Z]{1,4}\d*)\b/g) ?? [];
  const codes = new Set<string>();
  for (const m of matches) {
    const compact = m.replace(/[\s-]+/g, '').toUpperCase();
    if (!compact || PURE_UNIT_CODES.has(compact)) continue;
    codes.add(compact);
  }
  return Array.from(codes).sort();
}

const COP_WIDTH_MM_RE = /^cop_.*_width_mm$/;

function getBareMmBounds(canonKey: string): [number, number] {
  if (COP_WIDTH_MM_RE.test(canonKey)) return [50, 1000];
  if (canonKey === 'b_sheet_shaft_height') return [3000, 650000];
  if (TRAVEL_KEYS.has(canonKey)) return [1500, 650000];
  return [400, 15000];
}

export function areUnitsCompatible(
  u1: string | null,
  u2: string | null,
  canonKey?: string,
  bareNumericVal?: number | null
): boolean {
  const nu1 = normalizeUnitString(u1);
  const nu2 = normalizeUnitString(u2);
  if (!nu1 && !nu2) return true;
  if ((nu1 && !nu2) || (!nu1 && nu2)) {
    if (!canonKey) return true;
    if (UNITLESS_SPEC_KEYS.has(canonKey)) return true;
    if (STRUCTURAL_MM_DIMENSION_KEYS.has(canonKey)) {
      const unitPresent = nu1 ?? nu2;
      if (unitPresent === 'm' && TRAVEL_KEYS.has(canonKey)) {
        if (bareNumericVal === undefined || bareNumericVal === null) return true;
        return bareNumericVal > 0 && bareNumericVal < 500;
      }
      if (unitPresent !== 'mm') return false;
      if (bareNumericVal === undefined || bareNumericVal === null) return true;
      if (TRAVEL_KEYS.has(canonKey) && bareNumericVal > 0 && bareNumericVal < 500) {
        return true;
      }
      const [minMm, maxMm] = getBareMmBounds(canonKey);
      return Number.isInteger(bareNumericVal) && bareNumericVal >= minMm && bareNumericVal <= maxMm;
    }
    return false;
  }
  if (nu1 === nu2) return true;
  if ((nu1 === 'mm' && nu2 === 'm') || (nu1 === 'm' && nu2 === 'mm')) {
    return !canonKey || LENGTH_CONVERSION_KEYS.has(canonKey);
  }
  if ((nu1 === 'm/s' && nu2 === 'm/min') || (nu1 === 'm/min' && nu2 === 'm/s')) {
    return !canonKey || canonKey === 'rated_speed';
  }
  return false;
}

export function toCanonicalMetricValue(
  val: number,
  unit: string | null,
  canonKey: string
): { value: number; unit: string | null } {
  const nu = normalizeUnitString(unit);
  if (nu === 'm' && LENGTH_CONVERSION_KEYS.has(canonKey)) {
    return { value: val * 1000, unit: 'mm' };
  }
  if (nu === 'm/min' && canonKey === 'rated_speed') {
    return { value: val / 60, unit: 'm/s' };
  }
  return { value: val, unit: nu };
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
  if (slParam.numericValue !== null && appParam.numericValue !== null) {
    const bareVal = !normalizeUnitString(slParam.unit)
      ? slParam.numericValue
      : !normalizeUnitString(appParam.unit)
        ? appParam.numericValue
        : null;
    if (!areUnitsCompatible(slParam.unit, appParam.unit, canonKey, bareVal)) {
      return false;
    }
    const nu1 = normalizeUnitString(slParam.unit);
    const nu2 = normalizeUnitString(appParam.unit);
    // For bare travel numbers < 500 compared against mm values >= 1500, treat bare number as meters.
    let effSlUnit = slParam.unit;
    let effAppUnit = appParam.unit;
    if (TRAVEL_KEYS.has(canonKey)) {
      if (!nu1 && nu2 === 'mm' && slParam.numericValue > 0 && slParam.numericValue < 500 && appParam.numericValue >= 1500) {
        effSlUnit = 'm';
      } else if (!nu2 && nu1 === 'mm' && appParam.numericValue > 0 && appParam.numericValue < 500 && slParam.numericValue >= 1500) {
        effAppUnit = 'm';
      } else if (!nu1 && nu2 === 'm' && slParam.numericValue > 0 && slParam.numericValue < 500) {
        effSlUnit = 'm';
      } else if (!nu2 && nu1 === 'm' && appParam.numericValue > 0 && appParam.numericValue < 500) {
        effAppUnit = 'm';
      }
    }
    const c1 = toCanonicalMetricValue(slParam.numericValue, effSlUnit, canonKey);
    const c2 = toCanonicalMetricValue(appParam.numericValue, effAppUnit, canonKey);
    const tol =
      nu1 === 'm/min' || nu2 === 'm/min'
        ? 0.005
        : nu1 === 'm' || nu2 === 'm' || effSlUnit === 'm' || effAppUnit === 'm'
          ? 1
          : 1e-6;
    return Math.abs(c1.value - c2.value) <= tol;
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
    const codes1 = extractStrictAlphanumericCodes(p1);
    const codes2 = extractStrictAlphanumericCodes(p2);
    if (
      sig1 !== sig2 ||
      sig1 === '||' ||
      JSON.stringify(codes1) !== JSON.stringify(codes2)
    ) {
      return false;
    }
    return levenshteinSimilarity(compact1, compact2) >= 0.86;
  }
  return false;
}
