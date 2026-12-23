import {
  GadMs2Verdict,
  GadPageEncodingKind,
  GadProjectStage,
  GadSheetCategory,
  GadSubViewTag,
} from '../types/gad.js';

export const STAGE_LABELS: Record<GadProjectStage, string> = {
  CREATED: 'New Project',
  FILES_UPLOADED: 'PDFs Uploaded',
  TRIAGED: 'Pages Ready',
  ROSTER_PENDING: 'Verify Elevators',
  ROSTER_CONFIRMED: 'Elevators Confirmed',
  DISCOVERED: 'Sheets Discovered',
  MAPPED: 'Mapped',
  EXTRACTED: 'Specs Extracted',
  REDLINES_HUNTED: 'Redlines Hunted',
  COMPARED: 'Compared',
};

export const DWG_STAGE_LABELS: Record<GadProjectStage, string> = {
  ...STAGE_LABELS,
  FILES_UPLOADED: 'CAD Files Uploaded',
  TRIAGED: 'Sheets Ready',
  REDLINES_HUNTED: 'CAD Signals Checked',
};

export const MS2_BADGE_MAP: Record<
  GadMs2Verdict,
  { label: string; color: string; bg: string; border: string }
> = {
  PENDING: {
    label: 'Awaiting Check',
    color: '#475569',
    bg: '#F1F5F9',
    border: '#CBD5E1',
  },
  BLOCKED: {
    label: 'MS2 Blocked',
    color: '#DC2626',
    bg: '#FEF2F2',
    border: '#FECACA',
  },
  CLEAR_WITH_LOCAL_NOTES: {
    label: 'MS2 Clear',
    color: '#059669',
    bg: '#ECFDF5',
    border: '#A7F3D0',
  },
  REQUIRES_REVIEW: {
    label: 'Needs Review',
    color: '#D97706',
    bg: '#FFFBEB',
    border: '#FDE68A',
  },
};

export const ENCODING_LABELS: Record<GadPageEncodingKind, string> = {
  VARIPDM_VECTOR_STROKES: 'VariPDM Vector Sheet',
  AUTOCAD_SHX: 'AutoCAD SHX Drawing',
  ADOBE_ANNOTATED_TEXT: 'Adobe Annotated PDF',
  PURE_SCAN_NO_TEXT: 'Scanned Drawing',
  MIXED_OR_VECTOR_TEXT: 'Text / Vector PDF',
  UNKNOWN: 'PDF Document',
};

export const SHEET_CATEGORY_LABELS: Record<GadSheetCategory, string> = {
  G_SHEET: 'G-Sheet',
  I_SHEET: 'I-Sheet',
  LAYOUT_A_SHEET: 'A-Layout',
  LAYOUT_B_SHEET: 'B-Layout',
  FLOOR_CHART: 'Floor Chart',
  LANDING_DRAWING: 'L-Landing',
  CAR_INTERIOR_DRAWING: 'M-Car Interior',
  COP_DRAWING: 'S-COP',
  UNKNOWN_NEEDS_REVIEW: 'Check Sheet',
};

export const SHEET_CATEGORY_OPTIONS: Array<{ value: GadSheetCategory; label: string }> = [
  { value: 'G_SHEET', label: 'G-Sheet' },
  { value: 'I_SHEET', label: 'I-Sheet' },
  { value: 'LAYOUT_A_SHEET', label: 'A-Layout' },
  { value: 'LAYOUT_B_SHEET', label: 'B-Layout' },
  { value: 'FLOOR_CHART', label: 'Floor Chart' },
  { value: 'LANDING_DRAWING', label: 'L-Landing' },
  { value: 'CAR_INTERIOR_DRAWING', label: 'M-Car Interior' },
  { value: 'COP_DRAWING', label: 'S-COP' },
  { value: 'UNKNOWN_NEEDS_REVIEW', label: 'Needs Review' },
];

export const GAD_SUB_VIEW_LABELS: Record<GadSubViewTag, string> = {
  TECH_SPEC_TABLE: 'Spec Table',
  CAR_SHAFT_SECTION: 'Car & Shaft',
  CAR_SHAFT_PLAN: 'Car & Shaft Plan',
  LIFT_SECTION_VIEW: 'Lift Section View',
  MACHINE_ROOM_PLAN: 'Machine Room',
  SHAFT_OVERVIEW: 'Shaft Overview',
  HOOK_TERRACE_PLAN: 'Hook / Terrace Plan',
  AUTHORITY_CLEARANCE_TABLE: 'EN81-20 Clearances',
  BUILDER_PIT_FORCES: 'Pit Forces',
  BUILDER_GUIDE_RAILS: 'Guide Rails',
  REACTION_LOADS_MR: 'MR Reactions',
  REACTION_LOADS_PIT: 'Pit Reactions',
  LANDING_OPENING_VIEW: 'Landing Openings',
  FLOOR_CHART_SCHEDULE: 'Floor Chart',
  CAR_INTERIOR_ITEMS: 'Car Interior Items',
  COP_PANEL_VIEW: 'COP Panel View',
  BRACKET_DETAIL: 'Bracket Detail',
};
