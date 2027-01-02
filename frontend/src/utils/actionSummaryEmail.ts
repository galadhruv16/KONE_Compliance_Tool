import type { GadMs2ProjectLike } from '../components/gads/ms2/ActionSummaryView.js';
import type {
  GadActionSummaryBucket,
  GadActionSummaryItem,
  GadElevatorActionSummary,
  GadProjectActionSummary,
} from '../types/gad.js';

export interface ActionSummaryFilterOptions {
  includeMissing: boolean;
  includeVerification: boolean;
  includeLocalNotes: boolean;
  groupIdenticalLifts: boolean;
  includeSheetRefs?: boolean;
  selectedElevatorId?: string;
}

export interface GroupedElevatorActionSummary {
  groupKey: string;
  elevatorIds: string[];
  primaryLiftId: string;
  inheritedFrom: string | null;
  allRestSimilarToPrimary: boolean;
  headerLabel: string;
  items: GadActionSummaryItem[];
  counts: {
    slChanges: number;
    missingValues: number;
    needsVerification: number;
    localNotes: number;
  };
}

export interface GroupedProjectActionSummary {
  groups: GroupedElevatorActionSummary[];
  cleanElevatorIds: string[];
  verificationOnlyElevatorIds: string[];
  projectWideItems: GadActionSummaryItem[];
}

const SHORT_PARAM_LABELS: Record<string, string> = {
  shaft_headroom_sh: 'Overhead (SH)',
  pit_depth_ph: 'Pit Depth (PH)',
  car_height_ch: 'Car Height (CH)',
  car_internal_height: 'Car Height (CH)',
  car_width_bb: 'Car Width (BB)',
  car_internal_width: 'Car Width (BB)',
  car_depth_dd: 'Car Depth (DD)',
  car_internal_depth: 'Car Depth (DD)',
  shaft_width_ww: 'Shaft Width (WW)',
  total_shaft_width_ww: 'Total Shaft Width (Group WW)',
  shaft_depth_wd: 'Shaft Depth (WD)',
  door_clear_width_ll: 'Door Width (LL)',
  door_width: 'Door Width (LL)',
  door_clear_height_hh: 'Door Height (HH)',
  door_height: 'Door Height (HH)',
  door_raw_width_lr: 'Structural Opening Width (LR)',
  door_raw_height_hr: 'Structural Opening Height (HR)',
  travel: 'Travel',
  b_sheet_travel: 'Travel',
  travel_height: 'Travel',
  b_sheet_shaft_height: 'Shaft Height',
  top_floor_datum_e: 'Top Floor Datum (E)',
  top_height_ht: 'Top Height (HT)',
  car_dbg: 'Car DBG',
  cwt_dbg: 'CWT DBG',
  guide_rail_dbg: 'Guide Rail DBG',
  floors_stops: 'Floors / Stops',
  rated_load: 'Rated Load',
  rated_speed: 'Rated Speed',
  num_persons: 'Persons',
  car_entrances: 'Car Entrances',
  car_area: 'Car Area',
  safety_code: 'Safety Code',
  kone_product_type: 'Product Type',
  accel_rate: 'Accel / Decel',
};

export function toShortParameterLabel(
  label: string,
  parameterKey?: string | null
): string {
  const key = (parameterKey ?? '').trim();
  if (key && SHORT_PARAM_LABELS[key]) {
    return SHORT_PARAM_LABELS[key]!;
  }
  const trimmed = label.trim();
  if (/^headroom height\s*\(sh\)$/i.test(trimmed) || /^shaft headroom\s*\(sh\)$/i.test(trimmed)) {
    return 'Overhead (SH)';
  }
  if (/^car internal width\s*\(bb\)$/i.test(trimmed)) return 'Car Width (BB)';
  if (/^car internal depth\s*\(dd\)$/i.test(trimmed)) return 'Car Depth (DD)';
  if (/^car (?:internal|clear) height\s*\(ch\)$/i.test(trimmed)) return 'Car Height (CH)';
  if (/^(?:clear )?door width\s*\(ll\)$/i.test(trimmed)) return 'Door Width (LL)';
  if (/^(?:clear )?door height\s*\(hh\)$/i.test(trimmed)) return 'Door Height (HH)';
  return trimmed
    .replace(/\s*\(Mismatch\)$/i, '')
    .replace(/\s+Mismatch$/i, '')
    .replace(/\s+Requires Verification$/i, '')
    .trim();
}

export function filterActionSummaryItems(
  items: GadActionSummaryItem[],
  options: ActionSummaryFilterOptions
): GadActionSummaryItem[] {
  return items.filter((item) => {
    if (item.bucket === 'SL_CHANGE') return true;
    if (item.bucket === 'MISSING_VALUE') return options.includeMissing;
    if (item.bucket === 'NEEDS_VERIFICATION') return options.includeVerification;
    return options.includeLocalNotes;
  });
}

function countFilteredBuckets(items: GadActionSummaryItem[]) {
  let slChanges = 0;
  let missingValues = 0;
  let needsVerification = 0;
  let localNotes = 0;
  for (const item of items) {
    if (item.bucket === 'SL_CHANGE') slChanges += 1;
    else if (item.bucket === 'MISSING_VALUE') missingValues += 1;
    else if (item.bucket === 'NEEDS_VERIFICATION') needsVerification += 1;
    else localNotes += 1;
  }
  return { slChanges, missingValues, needsVerification, localNotes };
}

function buildGroupHeaderLabel(
  members: GadElevatorActionSummary[],
  primaryLiftId: string
): {
  headerLabel: string;
  allRestSimilarToPrimary: boolean;
  inheritedFrom: string | null;
} {
  if (members.length === 1) {
    const only = members[0]!;
    return {
      headerLabel: only.elevatorId,
      allRestSimilarToPrimary: false,
      inheritedFrom: only.inheritedFrom,
    };
  }

  const liftIds = members.map((m) => m.elevatorId);
  const rest = members.slice(1);
  const allRestSimilarToPrimary =
    rest.length > 0 && rest.every((m) => m.inheritedFrom === primaryLiftId);

  const label = allRestSimilarToPrimary
    ? `${liftIds.join(', ')} (identical, Similar To ${primaryLiftId})`
    : `${liftIds.join(', ')} (identical)`;

  return {
    headerLabel: label,
    allRestSimilarToPrimary,
    inheritedFrom: allRestSimilarToPrimary ? primaryLiftId : members[0]?.inheritedFrom ?? null,
  };
}

export function groupElevatorSummaries(
  actionSummary: GadProjectActionSummary,
  options: ActionSummaryFilterOptions
): GroupedProjectActionSummary {
  const cleanElevatorIds: string[] = [];
  const verificationOnlyElevatorIds: string[] = [];
  const bucketMap = new Map<
    string,
    { members: GadElevatorActionSummary[]; itemsByLift: Map<string, GadActionSummaryItem[]> }
  >();
  const orderedKeys: string[] = [];

  const selectedFilter =
    options.selectedElevatorId && options.selectedElevatorId !== 'ALL'
      ? options.selectedElevatorId
      : null;

  for (const elev of actionSummary.elevators) {
    if (selectedFilter && elev.elevatorId !== selectedFilter) {
      continue;
    }
    const activeItems = filterActionSummaryItems(elev.items, options);
    if (activeItems.length === 0) {
      const hasAnyUnresolved =
        elev.counts.slChanges > 0 ||
        elev.counts.missingValues > 0 ||
        elev.counts.needsVerification > 0;
      if (!hasAnyUnresolved) {
        cleanElevatorIds.push(elev.elevatorId);
      } else if (elev.counts.needsVerification > 0 && elev.counts.slChanges === 0) {
        verificationOnlyElevatorIds.push(elev.elevatorId);
      }
      continue;
    }

    const fingerprint = options.groupIdenticalLifts
      ? activeItems
          .map((item) => item.groupSignature)
          .slice()
          .sort()
          .join('\n')
      : `single::${elev.elevatorId}`;

    let existing = bucketMap.get(fingerprint);
    if (!existing) {
      existing = { members: [], itemsByLift: new Map() };
      bucketMap.set(fingerprint, existing);
      orderedKeys.push(fingerprint);
    }
    existing.members.push(elev);
    existing.itemsByLift.set(elev.elevatorId, activeItems);
  }

  const groups: GroupedElevatorActionSummary[] = orderedKeys.map((key) => {
    const entry = bucketMap.get(key)!;
    const primaryMember =
      entry.members.find((m) => !m.inheritedFrom) ?? entry.members[0]!;
    const orderedMembers = [
      primaryMember,
      ...entry.members.filter((m) => m !== primaryMember),
    ];
    const primaryLiftId = primaryMember.elevatorId;
    const primaryItems = entry.itemsByLift.get(primaryLiftId) ?? [];
    const { headerLabel, allRestSimilarToPrimary, inheritedFrom } = buildGroupHeaderLabel(
      orderedMembers,
      primaryLiftId
    );

    return {
      groupKey: orderedMembers.map((m) => m.elevatorId).join(','),
      elevatorIds: orderedMembers.map((m) => m.elevatorId),
      primaryLiftId,
      inheritedFrom,
      allRestSimilarToPrimary,
      headerLabel,
      items: primaryItems,
      counts: countFilteredBuckets(primaryItems),
    };
  });

  const projectWideItems = selectedFilter
    ? []
    : filterActionSummaryItems(actionSummary.projectWideItems, options);

  return {
    groups,
    cleanElevatorIds,
    verificationOnlyElevatorIds,
    projectWideItems,
  };
}

function normalizeEmailArrows(text: string): string {
  return text.replace(/→/g, '->');
}

function buildCompactRefTag(item: GadActionSummaryItem): string {
  const sheet = item.approvedSheetCode || item.slSheetCode || item.sheetCode || null;
  if (sheet && item.approvedPageNumber !== null) {
    return `${sheet} p.${item.approvedPageNumber}`;
  }
  if (sheet && item.slPageNumber !== null) {
    return `${sheet} p.${item.slPageNumber}`;
  }
  if (item.approvedPageNumber !== null) return `p.${item.approvedPageNumber}`;
  if (item.slPageNumber !== null) return `p.${item.slPageNumber}`;
  return sheet ? String(sheet) : '';
}

function formatFloorChartDirectLine(sentence: string, includeSheetRefs: boolean): string {
  let body = normalizeEmailArrows(sentence).trim();
  const refMatch = body.match(/\[Floor Chart[^\]]*\]/);
  const refTag = includeSheetRefs && refMatch ? ` (${refMatch[0].slice(1, -1)})` : '';
  body = body
    .replace(/^Floor Chart\s*(?:\[[^\]]*\])?\s*:\s*/i, '')
    .replace(/\.+$/, '')
    .replace(
      /Total stops changed from (\d+) \(SL\) to (\d+) \(Approved\)/gi,
      'Change total stops from $1 to $2'
    )
    .replace(
      /Total Travel Sum differs \(SL ([^)]+) vs Approved ([^)]+)\)/gi,
      'Change floor-chart travel sum from $1 to $2'
    )
    .replace(/interfloor height ([^,.;]+?)\s*->\s*([^,.;]+)/gi, 'change interfloor height from $1 to $2')
    .replace(/opening ([^,.;]+?)\s*->\s*([^,.;]+)/gi, 'change opening from $1 to $2')
    .replace(/mark ([^,.;]+?)\s*->\s*([^,.;]+)/gi, 'change floor mark from $1 to $2')
    .trim();
  return `${body}${refTag}`;
}

export function formatDirectEmailItemLine(
  item: GadActionSummaryItem,
  includeSheetRefs = false
): string {
  const shortLabel = toShortParameterLabel(item.parameterLabel, item.parameterKey);
  const slVal = item.slValue?.trim() || null;
  const appVal = item.approvedValue?.trim() || null;
  const refTag = includeSheetRefs ? buildCompactRefTag(item) : '';
  const refSuffix = refTag ? ` (${refTag})` : '';

  if (item.parameterKey === 'visual_markup_change' || item.source === 'NATIVE_ANNOTATION') {
    const cleanVal = normalizeEmailArrows(appVal ?? item.sentence)
      .replace(/\s*\[[^\]]*\]/g, '')
      .replace(/\.+$/, '')
      .trim();
    if (item.bucket === 'SL_CHANGE') {
      return `Visual markup${refSuffix ? ` ${refSuffix}` : ''}: ${cleanVal}`;
    }
    if (item.bucket === 'NEEDS_VERIFICATION') {
      return `Verify visual markup${refSuffix ? ` ${refSuffix}` : ''}: ${cleanVal}`;
    }
  }

  if (item.bucket === 'SL_CHANGE') {
    if (item.source === 'FLOOR_CHART') {
      return formatFloorChartDirectLine(item.sentence, includeSheetRefs);
    }
    if (slVal && appVal) {
      return `Change ${shortLabel} from ${slVal} to ${appVal}${refSuffix}`;
    }
    const stripped = normalizeEmailArrows(item.sentence)
      .replace(/\s*\[[^\]]*\]/g, '')
      .replace(/\.+$/, '')
      .trim();
    return `${stripped}${refSuffix}`;
  }

  if (item.bucket === 'MISSING_VALUE') {
    if (!slVal && appVal) {
      return `Add ${shortLabel}: ${appVal} (missing in SL)${refSuffix}`;
    }
    if (slVal && !appVal) {
      return `Confirm ${shortLabel} (SL: ${slVal}, missing in Approved)${refSuffix}`;
    }
    return `Check ${shortLabel} (missing in both drawings)${refSuffix}`;
  }

  if (item.bucket === 'NEEDS_VERIFICATION') {
    return `Verify ${shortLabel} (SL: ${slVal ?? '—'}, Approved: ${appVal ?? '—'})${refSuffix}`;
  }

  return `${shortLabel}: ${slVal ?? '—'} -> ${appVal ?? '—'} (local note)${refSuffix}`;
}

const EMAIL_BUCKET_ORDER: Array<{
  bucket: GadActionSummaryBucket;
  heading: string;
}> = [
  { bucket: 'SL_CHANGE', heading: 'Changes required:' },
  { bucket: 'MISSING_VALUE', heading: 'Missing values to confirm:' },
  { bucket: 'NEEDS_VERIFICATION', heading: 'Items to verify:' },
  { bucket: 'LOCAL_NOTE', heading: 'Local notes:' },
];

function appendItemSubsections(
  lines: string[],
  items: GadActionSummaryItem[],
  includeSheetRefs: boolean
): void {
  const nonEmptySections = EMAIL_BUCKET_ORDER.filter((section) =>
    items.some((item) => item.bucket === section.bucket)
  );
  const onlySlChanges =
    nonEmptySections.length === 1 && nonEmptySections[0]!.bucket === 'SL_CHANGE';

  if (onlySlChanges) {
    items.forEach((item, idx) => {
      lines.push(`${idx + 1}. ${formatDirectEmailItemLine(item, includeSheetRefs)}`);
    });
    lines.push('');
    return;
  }

  for (const section of nonEmptySections) {
    const matching = items.filter((item) => item.bucket === section.bucket);
    lines.push(section.heading);
    matching.forEach((item, idx) => {
      lines.push(`${idx + 1}. ${formatDirectEmailItemLine(item, includeSheetRefs)}`);
    });
    lines.push('');
  }
}

export function buildSupplyLineEmailDraft(
  project: GadMs2ProjectLike,
  actionSummary: GadProjectActionSummary,
  options: ActionSummaryFilterOptions
): { subject: string; body: string } {
  const includeSheetRefs = Boolean(options.includeSheetRefs);
  const towerSuffix = project.towerOrScope?.trim()
    ? ` (${project.towerOrScope.trim()})`
    : '';
  const refSuffix = project.referenceNo?.trim()
    ? ` (Ref: ${project.referenceNo.trim()})`
    : '';
  const subject = `SL Drawing Changes – ${project.projectName}${towerSuffix}`;

  const grouped = groupElevatorSummaries(actionSummary, options);

  const lines: string[] = ['Hi Supply Line Team,', ''];

  if (grouped.groups.length === 0 && grouped.projectWideItems.length === 0) {
    if (grouped.verificationOnlyElevatorIds.length > 0) {
      lines.push(
        `No confirmed SL drawing changes found for ${project.projectName}${towerSuffix}${refSuffix}, but the following elevator(s) have drawing alerts to review: ${grouped.verificationOnlyElevatorIds.join(', ')}.`
      );
    } else {
      lines.push(
        `No SL drawing changes required for ${project.projectName}${towerSuffix}${refSuffix}.`
      );
      if (grouped.cleanElevatorIds.length > 0) {
        lines.push('');
        lines.push(`Checked: ${grouped.cleanElevatorIds.join(', ')}`);
      }
    }
    lines.push('');
  } else {
    lines.push(
      `Please make the following changes for ${project.projectName}${towerSuffix}${refSuffix}:`
    );
    lines.push('');

    for (const group of grouped.groups) {
      const heading =
        group.elevatorIds.length === 1 && group.inheritedFrom
          ? `${group.elevatorIds[0]} (Similar To ${group.inheritedFrom})`
          : group.headerLabel;
      lines.push(`${heading}:`);
      appendItemSubsections(lines, group.items, includeSheetRefs);
    }

    if (grouped.projectWideItems.length > 0) {
      lines.push('Project-Wide:');
      appendItemSubsections(lines, grouped.projectWideItems, includeSheetRefs);
    }

    if (grouped.cleanElevatorIds.length > 0) {
      lines.push(`No changes required: ${grouped.cleanElevatorIds.join(', ')}`);
      lines.push('');
    }
    if (grouped.verificationOnlyElevatorIds.length > 0) {
      lines.push(`Pending drawing alerts (not clear yet): ${grouped.verificationOnlyElevatorIds.join(', ')}`);
      lines.push('');
    }
  }

  lines.push('Regards,');
  lines.push('Engineering Team');

  return {
    subject,
    body: lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd(),
  };
}
