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
  projectWideItems: GadActionSummaryItem[];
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
    ? `${liftIds.join(', ')} (${liftIds.length} lifts — identical changes, Similar To ${primaryLiftId})`
    : `${liftIds.join(', ')} (${liftIds.length} lifts — identical changes)`;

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
  const bucketMap = new Map<
    string,
    { members: GadElevatorActionSummary[]; itemsByLift: Map<string, GadActionSummaryItem[]> }
  >();
  const orderedKeys: string[] = [];

  for (const elev of actionSummary.elevators) {
    const activeItems = filterActionSummaryItems(elev.items, options);
    if (activeItems.length === 0) {
      cleanElevatorIds.push(elev.elevatorId);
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
    // Prefer a lift without inheritedFrom as the primary lift when grouping identical lifts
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

  const projectWideItems = filterActionSummaryItems(actionSummary.projectWideItems, options);

  return {
    groups,
    cleanElevatorIds,
    projectWideItems,
  };
}

function normalizeEmailArrows(text: string): string {
  return text.replace(/→/g, '->');
}

const EMAIL_BUCKET_ORDER: Array<{
  bucket: GadActionSummaryBucket;
  heading: string;
}> = [
  { bucket: 'SL_CHANGE', heading: 'Changes Required in SL Drawings:' },
  {
    bucket: 'MISSING_VALUE',
    heading: 'Missing / Not Detected Values (Please Verify):',
  },
  {
    bucket: 'NEEDS_VERIFICATION',
    heading: 'Items Requiring Engineer Verification:',
  },
  {
    bucket: 'LOCAL_NOTE',
    heading: 'Local Construction Notes (Non-Blocking):',
  },
];

function appendItemSubsections(lines: string[], items: GadActionSummaryItem[]): void {
  for (const section of EMAIL_BUCKET_ORDER) {
    const matching = items.filter((item) => item.bucket === section.bucket);
    if (matching.length === 0) continue;
    lines.push(section.heading);
    matching.forEach((item, idx) => {
      lines.push(`${idx + 1}. ${normalizeEmailArrows(item.sentence)}`);
    });
    lines.push('');
  }
}

export function buildSupplyLineEmailDraft(
  project: GadMs2ProjectLike,
  actionSummary: GadProjectActionSummary,
  options: ActionSummaryFilterOptions
): { subject: string; body: string } {
  const towerSuffix = project.towerOrScope?.trim()
    ? ` (${project.towerOrScope.trim()})`
    : '';
  const subject = `GAD Discrepancy Summary – ${project.projectName}${towerSuffix} – SL Drawing Updates Required`;

  const isDwg =
    Boolean(project.files?.slDwg || project.files?.approvedDwg) &&
    !project.files?.slPdf &&
    !project.files?.approvedPdf;
  const approvedFilename =
    project.files?.approvedPdf?.originalName ||
    project.files?.approvedDwg?.sourceLabel ||
    (isDwg ? 'Customer-Approved CAD' : 'Customer-Approved.pdf');
  const slFilename =
    project.files?.slPdf?.originalName ||
    project.files?.slDwg?.sourceLabel ||
    (isDwg ? 'Supply-Line CAD' : 'Supply-Line.pdf');
  const refSuffix = project.referenceNo?.trim()
    ? ` (Ref: ${project.referenceNo.trim()})`
    : '';

  const grouped = groupElevatorSummaries(actionSummary, options);

  const lines: string[] = [
    'Dear Supply Line Team,',
    '',
    `Please find below the discrepancies identified between the Customer-Approved GAD (${approvedFilename}) and the Supply-Line GAD (${slFilename}) for ${project.projectName}${refSuffix}.`,
    '',
  ];

  if (grouped.groups.length === 0 && grouped.projectWideItems.length === 0) {
    lines.push('No Supply-Line drawing discrepancies were found across the compared elevators.');
    if (grouped.cleanElevatorIds.length > 0) {
      lines.push('');
      lines.push(`Elevators checked: ${grouped.cleanElevatorIds.join(', ')}`);
    }
    lines.push('');
  } else {
    lines.push('Kindly update the Supply-Line drawings to reflect the approved values listed below:');
    lines.push('');

    for (const group of grouped.groups) {
      const heading =
        group.elevatorIds.length === 1 && group.inheritedFrom
          ? `${group.elevatorIds[0]} (Similar To ${group.inheritedFrom})`
          : group.headerLabel;
      lines.push(`=== ${heading} ===`);
      appendItemSubsections(lines, group.items);
    }

    if (grouped.projectWideItems.length > 0) {
      lines.push('=== Project-Wide Drawing Notes ===');
      appendItemSubsections(lines, grouped.projectWideItems);
    }

    if (grouped.cleanElevatorIds.length > 0) {
      lines.push('---');
      lines.push(`Elevators with no changes required: ${grouped.cleanElevatorIds.join(', ')}`);
      lines.push('');
    }
  }

  lines.push('Best regards,');
  lines.push('Engineering Compliance Team');

  return {
    subject,
    body: lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd(),
  };
}
