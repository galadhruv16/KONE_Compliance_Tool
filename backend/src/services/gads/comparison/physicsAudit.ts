import {
  GadComparisonFinding,
  GadElevatorComparisonRow,
  GadElevatorComparisonTable,
  GadProjectExtractionData,
  GadSheetCategory,
} from '../../../types/gad.js';

function parseNumericWithUnit(
  raw: string | null | undefined
): { value: number; unit: string } | null {
  if (!raw) return null;
  const cleaned = raw
    .replace(/(\d)[\s\u00a0]+(?=\d{3}(?:\b|[.,]))/g, '$1')
    .replace(/(\d),(?=\d{3}(?:\b|\.))/g, '$1')
    .replace(/(\d),(\d{1,2})(?!\d)/g, '$1.$2')
    .trim();
  const m = cleaned.match(/([+-]?\d+(?:\.\d+)?)\s*(mm²|mm2|m²|m2|mm|cm|m|kg|t)?(?![a-zA-Z0-9])/i);
  if (!m) return null;
  const n = Number.parseFloat(m[1]!);
  if (!Number.isFinite(n)) return null;
  return { value: n, unit: (m[2] ?? '').toLowerCase() };
}

function parseLengthMm(raw: string | null | undefined): number | null {
  const parsed = parseNumericWithUnit(raw);
  if (!parsed || parsed.value <= 0) return null;
  if (parsed.unit === 'm') return parsed.value * 1000;
  if (parsed.unit === 'cm') return parsed.value * 10;
  return parsed.value;
}

function parseLoadKg(raw: string | null | undefined): number | null {
  const parsed = parseNumericWithUnit(raw);
  if (!parsed || parsed.value <= 0) return null;
  if (parsed.unit === 't') return parsed.value * 1000;
  return parsed.value;
}

function parseAreaM2(raw: string | null | undefined): number | null {
  const parsed = parseNumericWithUnit(raw);
  if (!parsed || parsed.value <= 0) return null;
  if (parsed.unit === 'mm²' || parsed.unit === 'mm2') return parsed.value / 1_000_000;
  return parsed.value;
}

function findRow(
  table: GadElevatorComparisonTable,
  keys: string[]
): GadElevatorComparisonRow | undefined {
  for (const key of keys) {
    const hit = table.rows.find((r) => r.parameterKey === key);
    if (hit) return hit;
  }
  return undefined;
}

function findRows(
  table: GadElevatorComparisonTable,
  keys: string[]
): GadElevatorComparisonRow[] {
  const out: GadElevatorComparisonRow[] = [];
  for (const key of keys) {
    for (const r of table.rows) {
      if (r.parameterKey === key) out.push(r);
    }
  }
  return out;
}

function resolveFindingSheetMeta(
  rows: Array<GadElevatorComparisonRow | undefined>,
  sideKey: 'sl' | 'approved'
): { sheetCategory: GadSheetCategory; sheetCode: string | null } {
  const populated = rows.find((r): r is GadElevatorComparisonRow =>
    Boolean(r && (sideKey === 'sl' ? r.slPageNumber || r.slSheetCode : r.approvedPageNumber || r.approvedSheetCode))
  );
  if (!populated) {
    return { sheetCategory: 'UNKNOWN_NEEDS_REVIEW', sheetCode: null };
  }
  const sheetCategory: GadSheetCategory =
    populated.section === 'G_SHEET_CORE'
      ? 'G_SHEET'
      : populated.section === 'MSL_ITEMS'
        ? 'CAR_INTERIOR_DRAWING'
        : 'I_SHEET';
  const sheetCode =
    sideKey === 'sl'
      ? (populated.slSheetCode ?? populated.approvedSheetCode ?? null)
      : (populated.approvedSheetCode ?? populated.slSheetCode ?? null);
  return { sheetCategory, sheetCode };
}

export interface PhysicsAuditResult {
  findings: GadComparisonFinding[];
  flaggedRowIds: Map<string, string>;
  flaggedRowFindings: Map<string, string[]>;
}

/**
 * Deterministic engineering physics & cross-parameter self-audit (DEC-028 Channel C).
 * Checks both Supply-Line and Customer-Approved extracted values per elevator so
 * OCR digit flips (e.g., 1500 vs 1600, 1020 kg vs 8 persons, WW <= BB, SH <= CH)
 * cannot pass silently even if OCR confidence was high.
 */
export function runPhysicsInvariantAudit(params: {
  extraction: GadProjectExtractionData;
  elevatorTables: GadElevatorComparisonTable[];
  hydratedElevators: string[];
  inheritanceMap: Map<string, string>;
}): PhysicsAuditResult {
  const findings: GadComparisonFinding[] = [];
  const seenFindingIds = new Set<string>();
  const flaggedRowIds = new Map<string, string>();
  const flaggedRowFindings = new Map<string, string[]>();

  const flagRow = (row: GadElevatorComparisonRow | undefined, note: string, findingId: string) => {
    if (!row) return;
    const prev = flaggedRowIds.get(row.rowId);
    if (!prev || !prev.includes(note)) {
      flaggedRowIds.set(row.rowId, prev ? `${prev}; ${note}` : note);
    }
    const prevIds = flaggedRowFindings.get(row.rowId) ?? [];
    if (!prevIds.includes(findingId)) {
      prevIds.push(findingId);
      flaggedRowFindings.set(row.rowId, prevIds);
    }
  };

  for (const tbl of params.elevatorTables) {
    const liftId = tbl.elevatorId;
    const bbRows = findRows(tbl, ['car_internal_width', 'car_width_bb']);
    const ddRows = findRows(tbl, ['car_internal_depth', 'car_depth_dd']);
    const bbRow = bbRows[0];
    const ddRow = ddRows[0];
    const areaRow = findRow(tbl, ['car_area']);
    const loadRow = findRow(tbl, ['rated_load']);
    const personsRow = findRow(tbl, ['num_persons']);
    const wwRow = findRow(tbl, ['shaft_width_ww']);
    const wdRow = findRow(tbl, ['shaft_depth_wd']);
    const shRow = findRow(tbl, ['shaft_headroom_sh']);
    const chRows = findRows(tbl, ['car_height_ch', 'car_internal_height']);
    const chRow = chRows[0];
    const hrRow = findRow(tbl, ['door_raw_height_hr']);
    const hhRows = findRows(tbl, ['door_clear_height_hh', 'door_height']);
    const hhRow = hhRows[0];
    const lrRow = findRow(tbl, ['door_raw_width_lr']);
    const llRows = findRows(tbl, ['door_clear_width_ll', 'door_width']);
    const llRow = llRows[0];
    const carDbgRow = findRow(tbl, ['car_dbg']);
    const cwtDbgRow = findRow(tbl, ['cwt_dbg']);

    const sides: Array<{
      label: 'Supply-Line' | 'Approved';
      key: 'sl' | 'approved';
      pick: (row: GadElevatorComparisonRow | undefined) => string | null;
    }> = [
      { label: 'Supply-Line', key: 'sl', pick: (r) => r?.slValue ?? null },
      { label: 'Approved', key: 'approved', pick: (r) => r?.approvedValue ?? null },
    ];

    const emitViolation = (opts: {
      side: 'Supply-Line' | 'Approved';
      sideKey: 'sl' | 'approved';
      ruleId: string;
      title: string;
      detail: string;
      rows: Array<GadElevatorComparisonRow | undefined>;
    }) => {
      const findingId = `phys-${opts.sideKey}-${liftId}-${opts.ruleId}`.replace(
        /[^a-zA-Z0-9_-]/g,
        '_'
      );
      if (!seenFindingIds.has(findingId)) {
        seenFindingIds.add(findingId);
        const { sheetCategory, sheetCode } = resolveFindingSheetMeta(opts.rows, opts.sideKey);
        findings.push({
          findingId,
          layer: 'SPEC_DIMENSION_DIFF',
          classification: 'REQUIRES_ENGINEERING_REVIEW',
          elevatorIds: [liftId],
          sheetCategory,
          sheetCode,
          slPageNumber:
            opts.sideKey === 'sl'
              ? (opts.rows.find((r) => r?.slPageNumber)?.slPageNumber ?? null)
              : null,
          approvedPageNumber:
            opts.sideKey === 'approved'
              ? (opts.rows.find((r) => r?.approvedPageNumber)?.approvedPageNumber ?? null)
              : null,
          parameterKey: 'physics_invariant_audit',
          title: opts.title,
          slValue: opts.sideKey === 'sl' ? opts.detail : null,
          approvedValue: opts.sideKey === 'approved' ? opts.detail : null,
          rationale: `${opts.side} physical invariant check failed: ${opts.detail}. Verify extracted values against the source sheet (DEC-011 / DEC-028).`,
          slCropFilename: null,
          approvedCropFilename: null,
          similarToExpanded: false,
          signOff: null,
        });
      }
      for (const r of opts.rows) {
        flagRow(r, `${opts.side}: ${opts.detail}`, findingId);
      }
    };

    const pickDistinctTwin = (
      rows: GadElevatorComparisonRow[],
      sidePick: (r: GadElevatorComparisonRow | undefined) => string | null
    ): GadElevatorComparisonRow | undefined => {
      if (rows.length < 2) return undefined;
      const firstVal = parseLengthMm(sidePick(rows[0]));
      for (let i = 1; i < rows.length; i += 1) {
        const val = parseLengthMm(sidePick(rows[i]));
        if (val !== null && (firstVal === null || Math.abs(val - firstVal) > 1e-3)) {
          return rows[i];
        }
      }
      return undefined;
    };

    for (const side of sides) {
      // 1. Car Area ~= (BB * DD) / 1,000,000
      const bb = parseLengthMm(side.pick(bbRow));
      const dd = parseLengthMm(side.pick(ddRow));
      const area = parseAreaM2(side.pick(areaRow));
      if (bb !== null && dd !== null && area !== null) {
        const expectedArea = (bb * dd) / 1_000_000;
        const absDiff = Math.abs(expectedArea - area);
        const tol = Math.max(0.25, expectedArea * 0.15);
        if (absDiff > tol) {
          emitViolation({
            side: side.label,
            sideKey: side.key,
            ruleId: 'car_area_mismatch',
            title: `Car Area vs BB×DD Mismatch (${liftId}, ${side.label})`,
            detail: `Car Area ${area.toFixed(2)} m² != (${Math.round(bb)}×${Math.round(dd)}) / 1e6 = ${expectedArea.toFixed(2)} m²`,
            rows: [areaRow, bbRow, ddRow],
          });
        }
      }

      // 2. Rated Load / Persons ratio (IS 14665 ~68 kg/p, EN 81-20 ~75 kg/p; valid band [55, 95])
      const loadKg = parseLoadKg(side.pick(loadRow));
      const personsParsed = parseNumericWithUnit(side.pick(personsRow));
      if (loadKg !== null && personsParsed !== null && personsParsed.value > 0) {
        const ratio = loadKg / personsParsed.value;
        if (ratio < 55 || ratio > 95) {
          emitViolation({
            side: side.label,
            sideKey: side.key,
            ruleId: 'load_persons_ratio',
            title: `Rated Load / Persons Ratio Out of Bounds (${liftId}, ${side.label})`,
            detail: `${Math.round(loadKg)} kg / ${personsParsed.value} persons = ${ratio.toFixed(1)} kg/person (expected 55–95)`,
            rows: [loadRow, personsRow],
          });
        }
      }

      // 3. Geometric inequalities
      const ww = parseLengthMm(side.pick(wwRow));
      const wd = parseLengthMm(side.pick(wdRow));
      const sh = parseLengthMm(side.pick(shRow));
      const ch = parseLengthMm(side.pick(chRow));
      const hr = parseLengthMm(side.pick(hrRow));
      const hh = parseLengthMm(side.pick(hhRow));
      const lr = parseLengthMm(side.pick(lrRow));
      const ll = parseLengthMm(side.pick(llRow));
      const carDbg = parseLengthMm(side.pick(carDbgRow));
      const cwtDbg = parseLengthMm(side.pick(cwtDbgRow));

      if (ww !== null && bb !== null && ww <= bb) {
        emitViolation({
          side: side.label,
          sideKey: side.key,
          ruleId: 'ww_le_bb',
          title: `Shaft Width WW ≤ Car Width BB (${liftId}, ${side.label})`,
          detail: `WW ${Math.round(ww)} mm <= BB ${Math.round(bb)} mm`,
          rows: [wwRow, bbRow],
        });
      }
      const bbAltRow = pickDistinctTwin(bbRows, side.pick);
      if (ww !== null && bbAltRow) {
        const bbAlt = parseLengthMm(side.pick(bbAltRow));
        if (bbAlt !== null && ww <= bbAlt) {
          emitViolation({
            side: side.label,
            sideKey: side.key,
            ruleId: 'ww_le_bb_alt',
            title: `Shaft Width WW ≤ Car Width BB (${liftId}, ${side.label})`,
            detail: `WW ${Math.round(ww)} mm <= BB ${Math.round(bbAlt)} mm`,
            rows: [wwRow, bbAltRow],
          });
        }
      }

      if (wd !== null && dd !== null && wd <= dd) {
        emitViolation({
          side: side.label,
          sideKey: side.key,
          ruleId: 'wd_le_dd',
          title: `Shaft Depth WD ≤ Car Depth DD (${liftId}, ${side.label})`,
          detail: `WD ${Math.round(wd)} mm <= DD ${Math.round(dd)} mm`,
          rows: [wdRow, ddRow],
        });
      }
      const ddAltRow = pickDistinctTwin(ddRows, side.pick);
      if (wd !== null && ddAltRow) {
        const ddAlt = parseLengthMm(side.pick(ddAltRow));
        if (ddAlt !== null && wd <= ddAlt) {
          emitViolation({
            side: side.label,
            sideKey: side.key,
            ruleId: 'wd_le_dd_alt',
            title: `Shaft Depth WD ≤ Car Depth DD (${liftId}, ${side.label})`,
            detail: `WD ${Math.round(wd)} mm <= DD ${Math.round(ddAlt)} mm`,
            rows: [wdRow, ddAltRow],
          });
        }
      }

      if (sh !== null && ch !== null && sh <= ch) {
        emitViolation({
          side: side.label,
          sideKey: side.key,
          ruleId: 'sh_le_ch',
          title: `Headroom SH ≤ Car Height CH (${liftId}, ${side.label})`,
          detail: `SH ${Math.round(sh)} mm <= CH ${Math.round(ch)} mm`,
          rows: [shRow, chRow],
        });
      }
      const chAltRow = pickDistinctTwin(chRows, side.pick);
      if (sh !== null && chAltRow) {
        const chAlt = parseLengthMm(side.pick(chAltRow));
        if (chAlt !== null && sh <= chAlt) {
          emitViolation({
            side: side.label,
            sideKey: side.key,
            ruleId: 'sh_le_ch_alt',
            title: `Headroom SH ≤ Car Height CH (${liftId}, ${side.label})`,
            detail: `SH ${Math.round(sh)} mm <= CH ${Math.round(chAlt)} mm`,
            rows: [shRow, chAltRow],
          });
        }
      }

      if (hr !== null && hh !== null && hr < hh - 50) {
        emitViolation({
          side: side.label,
          sideKey: side.key,
          ruleId: 'hr_lt_hh',
          title: `Rough Opening Height HR < Clear Height HH (${liftId}, ${side.label})`,
          detail: `HR ${Math.round(hr)} mm < HH ${Math.round(hh)} mm`,
          rows: [hrRow, hhRow],
        });
      }
      const hhAltRow = pickDistinctTwin(hhRows, side.pick);
      if (hr !== null && hhAltRow) {
        const hhAlt = parseLengthMm(side.pick(hhAltRow));
        if (hhAlt !== null && hr < hhAlt - 50) {
          emitViolation({
            side: side.label,
            sideKey: side.key,
            ruleId: 'hr_lt_hh_alt',
            title: `Rough Opening Height HR < Clear Height HH (${liftId}, ${side.label})`,
            detail: `HR ${Math.round(hr)} mm < HH ${Math.round(hhAlt)} mm`,
            rows: [hrRow, hhAltRow],
          });
        }
      }

      if (lr !== null && ll !== null && lr < ll - 50) {
        emitViolation({
          side: side.label,
          sideKey: side.key,
          ruleId: 'lr_lt_ll',
          title: `Rough Opening Width LR < Clear Width LL (${liftId}, ${side.label})`,
          detail: `LR ${Math.round(lr)} mm < LL ${Math.round(ll)} mm`,
          rows: [lrRow, llRow],
        });
      }
      const llAltRow = pickDistinctTwin(llRows, side.pick);
      if (lr !== null && llAltRow) {
        const llAlt = parseLengthMm(side.pick(llAltRow));
        if (llAlt !== null && lr < llAlt - 50) {
          emitViolation({
            side: side.label,
            sideKey: side.key,
            ruleId: 'lr_lt_ll_alt',
            title: `Rough Opening Width LR < Clear Width LL (${liftId}, ${side.label})`,
            detail: `LR ${Math.round(lr)} mm < LL ${Math.round(llAlt)} mm`,
            rows: [lrRow, llAltRow],
          });
        }
      }

      if (carDbg !== null && ww !== null && carDbg >= ww) {
        emitViolation({
          side: side.label,
          sideKey: side.key,
          ruleId: 'car_dbg_ge_ww',
          title: `Car DBG ≥ Shaft Width WW (${liftId}, ${side.label})`,
          detail: `Car DBG ${Math.round(carDbg)} mm >= WW ${Math.round(ww)} mm`,
          rows: [carDbgRow, wwRow],
        });
      }

      // CWT rails may run along WW (rear CWT) or WD (side CWT), so guard against max(WW, WD).
      const cwtMaxSpan =
        ww !== null && wd !== null ? Math.max(ww, wd) : (ww ?? wd);
      if (cwtDbg !== null && cwtMaxSpan !== null && cwtDbg >= cwtMaxSpan) {
        const spanLabel =
          ww !== null && wd !== null ? 'max(WW, WD)' : ww !== null ? 'WW' : 'WD';
        emitViolation({
          side: side.label,
          sideKey: side.key,
          ruleId: 'cwt_dbg_ge_ww',
          title: `CWT DBG ≥ Shaft Span ${spanLabel} (${liftId}, ${side.label})`,
          detail: `CWT DBG ${Math.round(cwtDbg)} mm >= ${spanLabel} ${Math.round(cwtMaxSpan)} mm`,
          rows: [cwtDbgRow, wwRow, wdRow],
        });
      }
    }
  }

  return { findings, flaggedRowIds, flaggedRowFindings };
}
