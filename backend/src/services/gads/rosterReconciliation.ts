import {
  GadConfirmedElevatorEntry,
  GadDeclaredElevatorRoster,
  GadGSheetScanSlotResult,
  GadRosterDecisionInput,
  GadRosterMatchStatus,
  GadRosterReconciliationItem,
  GadRosterVerificationState,
} from '../../types/gad.js';

export interface LiftCanonicalParts {
  display: string;
  compactKey: string;
  coreKey: string;
  prefix: string;
  coreType: string;
  numberInt: number | null;
}

export class RosterReconciliationError extends Error {
  readonly code: 'ROSTER_CONFLICT_UNRESOLVED' | 'INVALID_ROSTER_DECISION';
  readonly httpStatus = 400;

  constructor(
    code: 'ROSTER_CONFLICT_UNRESOLVED' | 'INVALID_ROSTER_DECISION',
    message: string
  ) {
    super(message);
    this.name = 'RosterReconciliationError';
    this.code = code;
  }
}

const KNOWN_LIFT_CODES = [
  'PE',
  'PL',
  'FL',
  'FE',
  'SL',
  'SE',
  'GL',
  'TE',
  'HL',
  'CL',
  'RL',
  'BL',
  'EL',
  'AL',
] as const;

const KNOWN_CODE_ALT = KNOWN_LIFT_CODES.join('|');
const OCR_SLIP_PE_BRACKET_RE = /([A-Z]\d-)P\[(?=\d)/gi;
const OCR_SLIP_PE_ZERO_RE = /([A-Z]\d-PE)[OD](?=\d)/gi;
const OCR_SLIP_GENERAL_ZERO_RE = new RegExp(
  `(\\b(?:[A-Z]{1,3}\\d{0,2}-)?(?:${KNOWN_CODE_ALT}))[OD](\\d\\b)`,
  'gi'
);
const OCR_SLIP_ZERO_I_RE = new RegExp(
  `(\\b(?:[A-Z]{1,3}\\d{0,2}-)?(?:${KNOWN_CODE_ALT})0)[Il](\\b)`,
  'gi'
);
const HYPHEN_SPACE_RE = /\b([A-Z]{1,4}\d{0,2})\s*-\s*([A-Z]{0,4}\s*0?\d{1,2})\b/gi;
const CODE_DIGIT_SPACE_RE = new RegExp(
  `(^|[^A-Za-z])(${KNOWN_CODE_ALT})\\s+(0?\\d{1,2})(?![A-Za-z0-9])`,
  'gi'
);
const TOWER_CODE_SPACE_RE = new RegExp(
  `^([A-Z]{1,3}\\d{0,2})\\s+(${KNOWN_CODE_ALT})(0?\\d{1,2})$`,
  'i'
);
const NON_TOWER_SPACE_WORDS = new Set([
  'OF',
  'IN',
  'ON',
  'TO',
  'AT',
  'BY',
  'AS',
  'IS',
  'OR',
  'NO',
  'AN',
  'IF',
  'FOR',
  'AND',
  'THE',
  'SEE',
  'PER',
  'REF',
  'VIA',
  'ALL',
  'HAS',
  'ARE',
  'NOT',
  'UP',
  'DO',
  'GO',
  'SO',
  'MY',
  'ME',
  'WE',
  'US',
  'IT',
  'BE',
  'HE',
]);

const UNHYPH_BARE_THREE_LETTER = new Set(['SHL']);
const CANON_FULL_RE = /^([A-Z0-9]{1,8}(?:-[A-Z0-9]{1,4})?)-([A-Z]{0,4}?)0*(\d+)$/;
const CANON_FULL_ALPHA_RE = /^([A-Z0-9]{1,8}(?:-[A-Z0-9]{1,4})?)-([A-Z]{2,5})$/;
const CANON_UNHYPH_RE = new RegExp(`^([A-Z])(${KNOWN_CODE_ALT})0*(\\d+)$`);
const CANON_BARE_RE = /^([A-Z]{1,4}?)0*(\d+)$/;
const CANON_BARE_ALPHA_RE = /^([A-Z]{2,5})$/;

export function canonicalizeLiftDisplay(raw: string): string {
  if (!raw) return '';
  let s = raw.trim().toUpperCase().replace(/[–—−]/g, '-').replace(/\s+/g, ' ');
  s = s.replace(OCR_SLIP_PE_BRACKET_RE, '$1PE');
  s = s.replace(OCR_SLIP_PE_ZERO_RE, '$10');
  s = s.replace(OCR_SLIP_GENERAL_ZERO_RE, '$10$2');
  s = s.replace(OCR_SLIP_ZERO_I_RE, '$11$2');
  s = s.replace(HYPHEN_SPACE_RE, '$1-$2');
  s = s.replace(CODE_DIGIT_SPACE_RE, '$1$2$3');
  const tc = TOWER_CODE_SPACE_RE.exec(s);
  if (tc && !NON_TOWER_SPACE_WORDS.has(tc[1]!)) {
    s = `${tc[1]}-${tc[2]}${tc[3]}`;
  }
  return s;
}

export function parseLiftCanonicalParts(raw: string): LiftCanonicalParts {
  const display = canonicalizeLiftDisplay(raw);
  const noSep = display.replace(/[\s-]+/g, '');
  const compactKey = noSep.replace(/(\D)0+(\d+)$/, '$1$2');

  let prefix = '';
  let coreType = '';
  let numberInt: number | null = null;
  let coreKey = compactKey;

  const fullMatch = CANON_FULL_RE.exec(display);
  if (fullMatch) {
    const left = fullMatch[1]!;
    const rightAlpha = fullMatch[2]!;
    const numStr = fullMatch[3]!;
    if (left === 'LIFT' || left === 'ELEV') {
      prefix = '';
      coreType = left;
      numberInt = Number.parseInt(numStr, 10);
      coreKey = `${coreType}${numberInt}`;
    } else {
      prefix = left;
      coreType = rightAlpha;
      numberInt = Number.parseInt(numStr, 10);
      coreKey = coreType ? `${coreType}${numberInt}` : `${numberInt}`;
    }
  } else {
    const unhyphMatch = CANON_UNHYPH_RE.exec(noSep);
    if (unhyphMatch && !UNHYPH_BARE_THREE_LETTER.has(`${unhyphMatch[1]}${unhyphMatch[2]}`)) {
      prefix = unhyphMatch[1]!;
      coreType = unhyphMatch[2]!;
      numberInt = Number.parseInt(unhyphMatch[3]!, 10);
      coreKey = `${coreType}${numberInt}`;
    } else {
      const fullAlphaMatch = CANON_FULL_ALPHA_RE.exec(display);
      if (fullAlphaMatch) {
        const left = fullAlphaMatch[1]!;
        const rightAlpha = fullAlphaMatch[2]!;
        if (left === 'LIFT' || left === 'ELEV') {
          prefix = '';
          coreType = rightAlpha;
          coreKey = rightAlpha;
        } else {
          prefix = left;
          coreType = rightAlpha;
          coreKey = rightAlpha;
        }
      } else {
        const bareMatch = CANON_BARE_RE.exec(noSep);
        if (bareMatch) {
          coreType = bareMatch[1]!;
          numberInt = Number.parseInt(bareMatch[2]!, 10);
          coreKey = `${coreType}${numberInt}`;
        } else {
          const bareAlphaMatch = CANON_BARE_ALPHA_RE.exec(noSep);
          if (bareAlphaMatch) {
            coreType = bareAlphaMatch[1]!;
            coreKey = coreType;
          }
        }
      }
    }
  }

  return { display, compactKey, coreKey, prefix, coreType, numberInt };
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j += 1) prev[j] = j;
  for (let i = 1; i <= a.length; i += 1) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j]! + 1, curr[j - 1]! + 1, prev[j - 1]! + cost);
    }
    for (let j = 0; j <= b.length; j += 1) prev[j] = curr[j]!;
  }
  return prev[b.length]!;
}

export interface MergedGSheetCandidate {
  canonicalId: string;
  parts: LiftCanonicalParts;
  slDetectedName: string | null;
  slPageNumbers: number[];
  slSapNumber: string | null;
  approvedDetectedName: string | null;
  approvedPageNumbers: number[];
  approvedSapNumber: string | null;
  sapNumbers: string[];
  aliases: string[];
}

interface SlotLiftEntry {
  name: string;
  parts: LiftCanonicalParts;
  pageNumbers: number[];
  sapNumber: string | null;
}

function collectSlotLiftEntries(scan: GadGSheetScanSlotResult): SlotLiftEntry[] {
  const byKey = new Map<string, SlotLiftEntry>();
  const addEntry = (rawName: string, pageNumber: number | null, sap: string | null) => {
    const trimmed = rawName.trim();
    if (!trimmed) return;
    const parts = parseLiftCanonicalParts(trimmed);
    const displayName = parts.display || trimmed.toUpperCase();
    const mapKey = parts.compactKey || displayName;
    const existing = byKey.get(mapKey);
    if (!existing) {
      byKey.set(mapKey, {
        name: displayName,
        parts,
        pageNumbers: pageNumber !== null ? [pageNumber] : [],
        sapNumber: sap,
      });
      return;
    }
    // Prefer hyphenated canonical display when duplicate compactKeys appear
    if (
      (displayName.includes('-') && !existing.name.includes('-')) ||
      (displayName.includes('-') === existing.name.includes('-') && displayName.length > existing.name.length)
    ) {
      existing.name = displayName;
      existing.parts = parts;
    }
    if (pageNumber !== null && !existing.pageNumbers.includes(pageNumber)) {
      existing.pageNumbers.push(pageNumber);
      existing.pageNumbers.sort((a, b) => a - b);
    }
    if (!existing.sapNumber && sap) {
      existing.sapNumber = sap;
    }
  };

  for (const pg of scan.gSheetPages) {
    for (const lift of pg.detectedElevators) {
      const sap = pg.sapByElevator[lift] || scan.sapByElevator[lift] || null;
      addEntry(lift, pg.pageNumber, sap);
    }
  }
  for (const lift of scan.detectedElevators) {
    const sap = scan.sapByElevator[lift] || null;
    addEntry(lift, null, sap);
  }
  return Array.from(byKey.values());
}

function choosePreferredCanonical(slName: string | null, appName: string | null): string {
  if (slName && !appName) return slName;
  if (appName && !slName) return appName;
  const s = slName!;
  const a = appName!;
  if (s.includes('-') && !a.includes('-')) return s;
  if (a.includes('-') && !s.includes('-')) return a;
  return s;
}

function uniqStrings(values: Array<string | null | undefined>): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of values) {
    if (!v) continue;
    const t = v.trim();
    if (!t) continue;
    const key = t.toUpperCase();
    if (!seen.has(key)) {
      seen.add(key);
      out.push(t);
    }
  }
  return out;
}

export function mergeSlAndApprovedGSheetCandidates(
  slScan: GadGSheetScanSlotResult,
  approvedScan: GadGSheetScanSlotResult
): MergedGSheetCandidate[] {
  const slEntries = collectSlotLiftEntries(slScan);
  const appEntries = collectSlotLiftEntries(approvedScan);
  const matchedAppIdx = new Set<number>();
  const paired: Array<{ sl: SlotLiftEntry | null; app: SlotLiftEntry | null }> = [];
  const slMatched = new Set<number>();

  const claimPair = (slIdx: number, appIdx: number) => {
    slMatched.add(slIdx);
    matchedAppIdx.add(appIdx);
    paired.push({ sl: slEntries[slIdx]!, app: appEntries[appIdx]! });
  };

  // Pass 1: exact uppercase match
  slEntries.forEach((sl, si) => {
    if (slMatched.has(si)) return;
    const ai = appEntries.findIndex(
      (ap, idx) => !matchedAppIdx.has(idx) && ap.name.toUpperCase() === sl.name.toUpperCase()
    );
    if (ai >= 0) claimPair(si, ai);
  });

  // Pass 2: shared 7-10 digit SAP equipment number
  slEntries.forEach((sl, si) => {
    if (slMatched.has(si) || !sl.sapNumber) return;
    const matches = appEntries
      .map((ap, idx) => ({ ap, idx }))
      .filter(({ ap, idx }) => !matchedAppIdx.has(idx) && ap.sapNumber === sl.sapNumber);
    if (matches.length === 1) claimPair(si, matches[0]!.idx);
  });

  // Pass 3: same compactKey (never merge entries with conflicting SAP equipment numbers)
  slEntries.forEach((sl, si) => {
    if (slMatched.has(si)) return;
    const matches = appEntries
      .map((ap, idx) => ({ ap, idx }))
      .filter(({ ap, idx }) => {
        if (matchedAppIdx.has(idx)) return false;
        if (ap.parts.compactKey !== sl.parts.compactKey) return false;
        const hasConflictingSap = Boolean(
          sl.sapNumber && ap.sapNumber && sl.sapNumber !== ap.sapNumber
        );
        return !hasConflictingSap;
      });
    if (matches.length === 1) claimPair(si, matches[0]!.idx);
  });

  // Pass 4: unambiguous same coreKey (only when unique on both unmatched sides)
  const unmatchedSlByCore = new Map<string, number[]>();
  slEntries.forEach((sl, si) => {
    if (slMatched.has(si) || !sl.parts.coreKey) return;
    const list = unmatchedSlByCore.get(sl.parts.coreKey) ?? [];
    list.push(si);
    unmatchedSlByCore.set(sl.parts.coreKey, list);
  });
  const unmatchedAppByCore = new Map<string, number[]>();
  appEntries.forEach((ap, ai) => {
    if (matchedAppIdx.has(ai) || !ap.parts.coreKey) return;
    const list = unmatchedAppByCore.get(ap.parts.coreKey) ?? [];
    list.push(ai);
    unmatchedAppByCore.set(ap.parts.coreKey, list);
  });
  for (const [coreKey, slIndices] of unmatchedSlByCore.entries()) {
    const appIndices = unmatchedAppByCore.get(coreKey) ?? [];
    if (slIndices.length === 1 && appIndices.length === 1) {
      const sl = slEntries[slIndices[0]!]!;
      const ap = appEntries[appIndices[0]!]!;
      const hasConflictingSap = Boolean(
        sl.sapNumber && ap.sapNumber && sl.sapNumber !== ap.sapNumber
      );
      const hasConflictingPrefix = Boolean(
        sl.parts.prefix && ap.parts.prefix && sl.parts.prefix !== ap.parts.prefix
      );
      if (!hasConflictingSap && !hasConflictingPrefix) {
        claimPair(slIndices[0]!, appIndices[0]!);
      }
    }
  }

  slEntries.forEach((sl, si) => {
    if (!slMatched.has(si)) paired.push({ sl, app: null });
  });
  appEntries.forEach((ap, ai) => {
    if (!matchedAppIdx.has(ai)) paired.push({ sl: null, app: ap });
  });

  return paired.map(({ sl, app }) => {
    const canonicalId = choosePreferredCanonical(sl?.name ?? null, app?.name ?? null);
    const sapNumbers = uniqStrings([sl?.sapNumber, app?.sapNumber]);
    return {
      canonicalId,
      parts: parseLiftCanonicalParts(canonicalId),
      slDetectedName: sl?.name ?? null,
      slPageNumbers: sl?.pageNumbers ?? [],
      slSapNumber: sl?.sapNumber ?? null,
      approvedDetectedName: app?.name ?? null,
      approvedPageNumbers: app?.pageNumbers ?? [],
      approvedSapNumber: app?.sapNumber ?? null,
      sapNumbers,
      aliases: uniqStrings([canonicalId, sl?.name, app?.name]),
    };
  });
}

function buildMissingSideLabel(cand: MergedGSheetCandidate): string {
  if (cand.slDetectedName && !cand.approvedDetectedName) {
    return `Found in SL G-Sheet (${cand.slDetectedName}${cand.slPageNumbers.length ? `, p.${cand.slPageNumbers.join('/')}` : ''}), missing from Customer-Approved G-Sheet.`;
  }
  if (!cand.slDetectedName && cand.approvedDetectedName) {
    return `Found in Customer-Approved G-Sheet (${cand.approvedDetectedName}${cand.approvedPageNumbers.length ? `, p.${cand.approvedPageNumbers.join('/')}` : ''}), missing from Supply-Line G-Sheet.`;
  }
  return 'Matched cleanly on both Supply-Line and Customer-Approved G-Sheets.';
}

export function reconcileDeclaredRoster(
  declaredRoster: GadDeclaredElevatorRoster | null | undefined,
  slScan: GadGSheetScanSlotResult,
  approvedScan: GadGSheetScanSlotResult,
  nowIso = new Date().toISOString()
): GadRosterVerificationState {
  const candidates = mergeSlAndApprovedGSheetCandidates(slScan, approvedScan);
  const declaredNames = (declaredRoster?.declaredNames ?? [])
    .map((n) => n.trim())
    .filter((n) => n.length > 0);
  const expectedCount = declaredRoster ? declaredRoster.expectedCount : candidates.length;

  const matchedCandIndices = new Set<number>();
  const items: GadRosterReconciliationItem[] = [];

  // Track which declared entries have exact matches first so they reserve their candidate cleanly
  const declaredMatchMap = new Map<
    number,
    {
      candIdx: number | null;
      status: GadRosterMatchStatus;
      reason: string;
      options: string[];
    }
  >();

  // First pass: EXACT_MATCH, cross-side disagreement check, or exact-name PARTIAL_PDF_MATCH
  declaredNames.forEach((decl, di) => {
    const declUpper = decl.toUpperCase();
    const ci = candidates.findIndex(
      (c, idx) => !matchedCandIndices.has(idx) && c.canonicalId.toUpperCase() === declUpper
    );
    if (ci >= 0) {
      const cand = candidates[ci]!;
      const inBoth = Boolean(cand.slDetectedName && cand.approvedDetectedName);
      const slExact = cand.slDetectedName?.toUpperCase() === declUpper;
      const appExact = cand.approvedDetectedName?.toUpperCase() === declUpper;
      const sapConflict = Boolean(
        cand.slSapNumber &&
          cand.approvedSapNumber &&
          cand.slSapNumber !== cand.approvedSapNumber
      );
      if (inBoth && slExact && appExact && !sapConflict) {
        matchedCandIndices.add(ci);
        declaredMatchMap.set(di, {
          candIdx: ci,
          status: 'EXACT_MATCH',
          reason: buildMissingSideLabel(cand),
          options: [],
        });
      } else if (inBoth && sapConflict) {
        declaredMatchMap.set(di, {
          candIdx: null,
          status: 'AMBIGUOUS_CONFLICT',
          reason: `Conflicting SAP IDs for "${decl}": SL has ${cand.slDetectedName} (${cand.slSapNumber}) vs. Approved ${cand.approvedDetectedName} (${cand.approvedSapNumber}). Verify explicitly.`,
          options: [cand.canonicalId],
        });
      } else if (inBoth) {
        matchedCandIndices.add(ci);
        declaredMatchMap.set(di, {
          candIdx: ci,
          status: 'MINOR_DIFF_MATCH',
          reason: `Supply-Line (${cand.slDetectedName}) and Approved (${cand.approvedDetectedName}) names differ for "${decl}". Approve canonical ID?`,
          options: [],
        });
      } else {
        matchedCandIndices.add(ci);
        declaredMatchMap.set(di, {
          candIdx: ci,
          status: 'PARTIAL_PDF_MATCH',
          reason: buildMissingSideLabel(cand),
          options: [],
        });
      }
    }
  });

  // Second pass (tier-isolated & order-independent): resolve compact -> core -> fuzzy separately
  // so a weak fuzzy/core hit never blocks an unambiguous compactKey match in a stronger tier.
  const runPass2Tier = (tier: 'compact' | 'core' | 'fuzzy') => {
    const remaining = candidates
      .map((c, idx) => ({ c, idx }))
      .filter(({ idx }) => !matchedCandIndices.has(idx));

    const tierEvals: Array<{
      di: number;
      decl: string;
      hits: Array<{ c: MergedGSheetCandidate; idx: number }>;
    }> = [];
    const candClaimers = new Map<number, number[]>();

    declaredNames.forEach((decl, di) => {
      if (declaredMatchMap.has(di)) return;
      const declParts = parseLiftCanonicalParts(decl);

      let hits: Array<{ c: MergedGSheetCandidate; idx: number }> = [];
      if (tier === 'compact') {
        hits = remaining.filter(({ c }) => c.parts.compactKey === declParts.compactKey);
      } else if (tier === 'core') {
        hits = declParts.coreKey
          ? remaining.filter(({ c }) => c.parts.coreKey === declParts.coreKey)
          : [];
      } else {
        hits =
          declParts.numberInt !== null
            ? remaining.filter(
                ({ c }) =>
                  c.parts.numberInt === declParts.numberInt &&
                  levenshtein(c.parts.compactKey, declParts.compactKey) <= 1 &&
                  // Never fuzzy-match across distinct non-empty tower/group prefixes (e.g. T1-PE01 vs T2-PE01).
                  (!c.parts.prefix || !declParts.prefix || c.parts.prefix === declParts.prefix)
              )
            : [];
      }

      if (hits.length > 0) {
        tierEvals.push({ di, decl, hits });
        for (const h of hits) {
          const list = candClaimers.get(h.idx) ?? [];
          list.push(di);
          candClaimers.set(h.idx, list);
        }
      }
    });

    for (const ev of tierEvals) {
      if (ev.hits.length > 1) {
        const reason =
          tier === 'compact'
            ? `Multiple G-Sheet elevators match "${ev.decl}": ${ev.hits.map((h) => h.c.canonicalId).join(', ')}. Please choose explicitly.`
            : tier === 'core'
              ? `User entered "${ev.decl}", which ambiguously matches multiple G-Sheet elevators (${ev.hits.map((h) => h.c.canonicalId).join(', ')}). Select the correct lift explicitly.`
              : `Multiple G-Sheet elevators closely resemble "${ev.decl}": ${ev.hits.map((h) => h.c.canonicalId).join(', ')}. Please choose explicitly.`;
        declaredMatchMap.set(ev.di, {
          candIdx: null,
          status: 'AMBIGUOUS_CONFLICT',
          reason,
          options: ev.hits.map((h) => h.c.canonicalId),
        });
        continue;
      }

      const hit = ev.hits[0]!;
      const claimers = candClaimers.get(hit.idx) ?? [];
      if (claimers.length > 1) {
        const otherLabels = claimers
          .filter((d) => d !== ev.di)
          .map((d) => `"${declaredNames[d]}"`)
          .join(', ');
        declaredMatchMap.set(ev.di, {
          candIdx: null,
          status: 'AMBIGUOUS_CONFLICT',
          reason: `Declared elevator "${ev.decl}" competes with ${otherLabels} for scanned G-Sheet elevator ${hit.c.canonicalId}. Please choose explicitly.`,
          options: [hit.c.canonicalId],
        });
        continue;
      }

      const inBoth = Boolean(hit.c.slDetectedName && hit.c.approvedDetectedName);
      const sapConflict = Boolean(
        hit.c.slSapNumber &&
          hit.c.approvedSapNumber &&
          hit.c.slSapNumber !== hit.c.approvedSapNumber
      );
      if (inBoth && sapConflict) {
        declaredMatchMap.set(ev.di, {
          candIdx: null,
          status: 'AMBIGUOUS_CONFLICT',
          reason: `Conflicting SAP IDs for "${ev.decl}": SL has ${hit.c.slDetectedName} (${hit.c.slSapNumber}) vs. Approved ${hit.c.approvedDetectedName} (${hit.c.approvedSapNumber}). Verify explicitly.`,
          options: [hit.c.canonicalId],
        });
        continue;
      }

      matchedCandIndices.add(hit.idx);
      const reason =
        tier === 'compact'
          ? inBoth
            ? `User entered "${ev.decl}"; G-Sheet scanned "${hit.c.canonicalId}" (formatting/prefix difference). Approve scanned elevator?`
            : `User entered "${ev.decl}"; scanned "${hit.c.canonicalId}" on only one PDF. ${buildMissingSideLabel(hit.c)}`
          : tier === 'core'
            ? inBoth
              ? `User entered "${ev.decl}"; G-Sheet scanned "${hit.c.canonicalId}" (prefix/formatting difference). Approve scanned elevator?`
              : `User entered "${ev.decl}"; scanned "${hit.c.canonicalId}" on only one PDF. ${buildMissingSideLabel(hit.c)}`
            : inBoth
              ? `User entered "${ev.decl}"; G-Sheet scanned "${hit.c.canonicalId}" (minor 1-character naming difference). Approve scanned elevator?`
              : `User entered "${ev.decl}"; scanned "${hit.c.canonicalId}" on only one PDF. ${buildMissingSideLabel(hit.c)}`;
      declaredMatchMap.set(ev.di, {
        candIdx: hit.idx,
        status: inBoth ? 'MINOR_DIFF_MATCH' : 'PARTIAL_PDF_MATCH',
        reason,
        options: [],
      });
    }
  };

  runPass2Tier('compact');
  runPass2Tier('core');
  runPass2Tier('fuzzy');

  // Remaining unmatched candidates (used as options for MISSING_IN_GSHEET and emitted as EXTRA_IN_GSHEET)
  const unmatchedCandidateIds = candidates
    .filter((_, idx) => !matchedCandIndices.has(idx))
    .map((c) => c.canonicalId);

  // Build declared rows
  declaredNames.forEach((decl, di) => {
    const itemId = `roster-${items.length + 1}`;
    const info = declaredMatchMap.get(di);
    if (!info) {
      items.push({
        itemId,
        declaredName: decl,
        slDetectedName: null,
        slPageNumbers: [],
        slSapNumber: null,
        approvedDetectedName: null,
        approvedPageNumbers: [],
        approvedSapNumber: null,
        matchStatus: 'MISSING_IN_GSHEET',
        diffReason: `Declared elevator "${decl}" was not detected on either G-Sheet.`,
        candidateOptions: [...unmatchedCandidateIds],
        suggestedCanonicalId: null,
        userDecision: 'PENDING',
        resolvedCanonicalId: null,
      });
      return;
    }

    if (info.candIdx === null) {
      items.push({
        itemId,
        declaredName: decl,
        slDetectedName: null,
        slPageNumbers: [],
        slSapNumber: null,
        approvedDetectedName: null,
        approvedPageNumbers: [],
        approvedSapNumber: null,
        matchStatus: info.status,
        diffReason: info.reason,
        candidateOptions: info.options,
        suggestedCanonicalId: null,
        userDecision: 'PENDING',
        resolvedCanonicalId: null,
      });
      return;
    }

    const cand = candidates[info.candIdx]!;
    const isExact = info.status === 'EXACT_MATCH';
    items.push({
      itemId,
      declaredName: decl,
      slDetectedName: cand.slDetectedName,
      slPageNumbers: cand.slPageNumbers,
      slSapNumber: cand.slSapNumber,
      approvedDetectedName: cand.approvedDetectedName,
      approvedPageNumbers: cand.approvedPageNumbers,
      approvedSapNumber: cand.approvedSapNumber,
      matchStatus: info.status,
      diffReason: info.reason,
      candidateOptions: [],
      suggestedCanonicalId: cand.canonicalId,
      userDecision: isExact ? 'APPROVED_SCANNED' : 'PENDING',
      resolvedCanonicalId: isExact ? cand.canonicalId : null,
    });
  });

  // Build EXTRA_IN_GSHEET rows (also handles legacy scans where declaredNames is empty)
  candidates.forEach((cand, idx) => {
    if (matchedCandIndices.has(idx)) return;
    const itemId = `roster-${items.length + 1}`;
    const inBoth = Boolean(cand.slDetectedName && cand.approvedDetectedName);
    const matchStatus: GadRosterMatchStatus =
      declaredNames.length === 0 && !inBoth ? 'PARTIAL_PDF_MATCH' : 'EXTRA_IN_GSHEET';
    const diffReason =
      declaredNames.length === 0
        ? inBoth
          ? `Detected "${cand.canonicalId}" on both G-Sheets. Confirm to anchor discovery.`
          : buildMissingSideLabel(cand)
        : `Additional elevator "${cand.canonicalId}" detected on G-Sheet (not in declared list). Include or exclude?`;
    items.push({
      itemId,
      declaredName: null,
      slDetectedName: cand.slDetectedName,
      slPageNumbers: cand.slPageNumbers,
      slSapNumber: cand.slSapNumber,
      approvedDetectedName: cand.approvedDetectedName,
      approvedPageNumbers: cand.approvedPageNumbers,
      approvedSapNumber: cand.approvedSapNumber,
      matchStatus,
      diffReason,
      candidateOptions: [],
      suggestedCanonicalId: cand.canonicalId,
      userDecision: 'PENDING',
      resolvedCanonicalId: null,
    });
  });

  const detectedUniqueCount = candidates.length;
  const countMismatch = declaredRoster ? declaredRoster.expectedCount !== detectedUniqueCount : false;
  const hasConflicts = items.some((i) => i.matchStatus !== 'EXACT_MATCH') || countMismatch;

  return {
    status: 'NEEDS_CONFIRMATION',
    scannedAt: nowIso,
    confirmedAt: null,
    slScan,
    approvedScan,
    expectedCount,
    detectedUniqueCount,
    hasConflicts,
    countMismatch,
    items,
    confirmedRoster: [],
  };
}

function buildAliasesForEntry(
  canonicalId: string,
  extras: Array<string | null | undefined>
): string[] {
  const rawList: string[] = [];
  const seen = new Set<string>();
  const add = (val: string | null | undefined) => {
    if (!val) return;
    const trimmed = val.trim();
    if (!trimmed) return;
    const up = trimmed.toUpperCase();
    if (!seen.has(up)) {
      seen.add(up);
      rawList.push(up);
    }
    const canonDisp = canonicalizeLiftDisplay(trimmed);
    if (canonDisp && !seen.has(canonDisp)) {
      seen.add(canonDisp);
      rawList.push(canonDisp);
    }
    const noSep = canonDisp.replace(/[\s-]+/g, '');
    if (noSep && !seen.has(noSep)) {
      seen.add(noSep);
      rawList.push(noSep);
    }
    const spaced = canonDisp.replace(/-/g, ' - ');
    if (canonDisp.includes('-') && !seen.has(spaced)) {
      seen.add(spaced);
      rawList.push(spaced);
    }
  };
  add(canonicalId);
  for (const e of extras) add(e);
  return rawList;
}

export function buildConfirmedRosterFromDecisions(
  state: GadRosterVerificationState,
  decisions: GadRosterDecisionInput[]
): {
  confirmedRoster: GadConfirmedElevatorEntry[];
  resolvedItems: GadRosterReconciliationItem[];
} {
  const decisionByItemId = new Map<string, GadRosterDecisionInput>();
  for (const dec of decisions) {
    if (decisionByItemId.has(dec.itemId)) {
      throw new RosterReconciliationError(
        'INVALID_ROSTER_DECISION',
        `Duplicate decision submitted for item "${dec.itemId}".`
      );
    }
    decisionByItemId.set(dec.itemId, dec);
  }

  const knownItemIds = new Set(state.items.map((i) => i.itemId));
  for (const itemId of decisionByItemId.keys()) {
    if (!knownItemIds.has(itemId)) {
      throw new RosterReconciliationError(
        'INVALID_ROSTER_DECISION',
        `Unknown roster reconciliation item "${itemId}".`
      );
    }
  }

  // Index merged candidates so MANUAL_LINK pulls SAP numbers & PDF presence
  const mergedCandidates =
    state.slScan && state.approvedScan
      ? mergeSlAndApprovedGSheetCandidates(state.slScan, state.approvedScan)
      : [];
  const candByUpper = new Map(mergedCandidates.map((c) => [c.canonicalId.toUpperCase(), c]));
  const aliasBuckets = new Map<string, MergedGSheetCandidate[]>();
  const compactBuckets = new Map<string, MergedGSheetCandidate[]>();
  for (const c of mergedCandidates) {
    for (const al of c.aliases) {
      const k = al.trim().toUpperCase();
      if (!k) continue;
      const list = aliasBuckets.get(k) ?? [];
      if (!list.includes(c)) list.push(c);
      aliasBuckets.set(k, list);
    }
    const ck = c.parts.compactKey;
    if (ck) {
      const list = compactBuckets.get(ck) ?? [];
      list.push(c);
      compactBuckets.set(ck, list);
    }
  }
  const candByAliasUpper = new Map<string, MergedGSheetCandidate>();
  for (const [k, list] of aliasBuckets.entries()) {
    if (list.length === 1) candByAliasUpper.set(k, list[0]!);
  }
  const candByCompact = new Map<string, MergedGSheetCandidate>();
  for (const [k, list] of compactBuckets.entries()) {
    if (list.length === 1) candByCompact.set(k, list[0]!);
  }

  const resolvedItems: GadRosterReconciliationItem[] = state.items.map((item) => {
    const incoming = decisionByItemId.get(item.itemId);
    if (!incoming) {
      return { ...item };
    }

    if (incoming.decision === 'EXCLUDED') {
      return {
        ...item,
        userDecision: 'EXCLUDED',
        resolvedCanonicalId: null,
      };
    }

    if (incoming.decision === 'APPROVED_SCANNED') {
      const target =
        item.suggestedCanonicalId || item.slDetectedName || item.approvedDetectedName;
      if (!target) {
        throw new RosterReconciliationError(
          'INVALID_ROSTER_DECISION',
          `Item "${item.itemId}" has no scanned G-Sheet elevator to approve.`
        );
      }
      const canonical = canonicalizeLiftDisplay(target);
      return {
        ...item,
        userDecision: 'APPROVED_SCANNED',
        resolvedCanonicalId: canonical,
      };
    }

    if (incoming.decision === 'KEEP_DECLARED') {
      if (!item.declaredName) {
        throw new RosterReconciliationError(
          'INVALID_ROSTER_DECISION',
          `Item "${item.itemId}" has no declared elevator name to keep.`
        );
      }
      const canonical = canonicalizeLiftDisplay(item.declaredName);
      return {
        ...item,
        userDecision: 'KEEP_DECLARED',
        resolvedCanonicalId: canonical,
      };
    }

    if (incoming.decision === 'CUSTOM_NAME') {
      const custom = incoming.customName?.trim();
      if (!custom) {
        throw new RosterReconciliationError(
          'INVALID_ROSTER_DECISION',
          `Item "${item.itemId}" requires a non-empty customName for CUSTOM_NAME.`
        );
      }
      return {
        ...item,
        userDecision: 'CUSTOM_NAME',
        resolvedCanonicalId: canonicalizeLiftDisplay(custom),
      };
    }

    // MANUAL_LINK
    const linked = incoming.linkedScannedName?.trim();
    if (!linked) {
      throw new RosterReconciliationError(
        'INVALID_ROSTER_DECISION',
        `Item "${item.itemId}" requires linkedScannedName for MANUAL_LINK.`
      );
    }
    const linkedUpper = linked.toUpperCase();
    const linkedCanon = canonicalizeLiftDisplay(linked).toUpperCase();
    const linkedCompact = parseLiftCanonicalParts(linked).compactKey;
    const cand =
      candByUpper.get(linkedUpper) ??
      candByUpper.get(linkedCanon) ??
      candByAliasUpper.get(linkedUpper) ??
      candByAliasUpper.get(linkedCanon) ??
      candByCompact.get(linkedCompact);
    if (!cand) {
      throw new RosterReconciliationError(
        'INVALID_ROSTER_DECISION',
        `Linked elevator "${linked}" is not present in the scanned G-Sheet candidates.`
      );
    }
    return {
      ...item,
      slDetectedName: cand.slDetectedName,
      slPageNumbers: cand.slPageNumbers,
      slSapNumber: cand.slSapNumber,
      approvedDetectedName: cand.approvedDetectedName,
      approvedPageNumbers: cand.approvedPageNumbers,
      approvedSapNumber: cand.approvedSapNumber,
      userDecision: 'MANUAL_LINK',
      resolvedCanonicalId: cand.canonicalId,
    };
  });

  const pendingItems = resolvedItems.filter((i) => i.userDecision === 'PENDING');
  if (pendingItems.length > 0) {
    throw new RosterReconciliationError(
      'ROSTER_CONFLICT_UNRESOLVED',
      `${pendingItems.length} elevator reconciliation item(s) still require an explicit decision before proceeding.`
    );
  }

  const confirmedRoster: GadConfirmedElevatorEntry[] = [];
  const seenCanonKeys = new Set<string>();

  for (const item of resolvedItems) {
    if (item.userDecision === 'EXCLUDED') continue;
    const canonicalId = item.resolvedCanonicalId?.trim();
    if (!canonicalId) {
      throw new RosterReconciliationError(
        'ROSTER_CONFLICT_UNRESOLVED',
        `Resolved item "${item.itemId}" is missing a canonical elevator ID.`
      );
    }
    const dedupeKey = parseLiftCanonicalParts(canonicalId).compactKey || canonicalId.toUpperCase();
    if (seenCanonKeys.has(dedupeKey)) {
      throw new RosterReconciliationError(
        'INVALID_ROSTER_DECISION',
        `Duplicate confirmed elevator "${canonicalId}" after applying decisions. Exclude or rename duplicate entries.`
      );
    }
    seenCanonKeys.add(dedupeKey);

    confirmedRoster.push({
      canonicalId,
      declaredName: item.declaredName,
      aliases: buildAliasesForEntry(canonicalId, [
        item.declaredName,
        item.slDetectedName,
        item.approvedDetectedName,
      ]),
      slAliases: buildAliasesForEntry(canonicalId, [
        item.declaredName,
        item.slDetectedName,
      ]),
      approvedAliases: buildAliasesForEntry(canonicalId, [
        item.declaredName,
        item.approvedDetectedName,
      ]),
      sapNumbers: uniqStrings([item.slSapNumber, item.approvedSapNumber]),
      inSlGSheet: Boolean(item.slDetectedName),
      inApprovedGSheet: Boolean(item.approvedDetectedName),
    });
  }

  if (confirmedRoster.length === 0) {
    throw new RosterReconciliationError(
      'INVALID_ROSTER_DECISION',
      'At least one elevator must remain confirmed (cannot exclude all elevators).'
    );
  }

  return { confirmedRoster, resolvedItems };
}

/**
 * Scope a confirmed roster's alias list to a single upload slot so swapped
 * SL vs. Approved aliases sharing a SAP equipment ID cannot hijack each other
 * during full discovery or extraction.
 */
export function scopeConfirmedRosterForSlot(
  confirmedRoster: GadConfirmedElevatorEntry[] | undefined,
  slot: 'sl' | 'approved'
): GadConfirmedElevatorEntry[] | undefined {
  if (!confirmedRoster || confirmedRoster.length === 0) return confirmedRoster;
  return confirmedRoster.map((entry) => {
    const slotAliases = slot === 'sl' ? entry.slAliases : entry.approvedAliases;
    if (!slotAliases || slotAliases.length === 0) return entry;
    return {
      ...entry,
      aliases: [...slotAliases],
    };
  });
}
