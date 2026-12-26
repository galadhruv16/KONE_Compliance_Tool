import { z } from 'zod';
import { parseLiftCanonicalParts } from '../../services/gads/rosterReconciliation.js';

export const DeclaredRosterSchema = z
  .object({
    expectedCount: z.number().int().min(1).max(150),
    declaredNames: z
      .array(z.string().trim().min(1, 'Elevator name cannot be empty.').max(32))
      .min(1)
      .max(150),
  })
  .refine((d) => d.declaredNames.length === d.expectedCount, {
    message: 'Number of entered elevator names must match the selected elevator count.',
  })
  .refine(
    (d) => {
      const seen = new Set<string>();
      for (const name of d.declaredNames) {
        const key = parseLiftCanonicalParts(name).compactKey || name.trim().toUpperCase();
        if (seen.has(key)) return false;
        seen.add(key);
      }
      return true;
    },
    {
      message: 'Duplicate elevator names are not allowed in the declared roster.',
    }
  );

export const ConfirmRosterDecisionSchema = z.object({
  itemId: z.string().trim().min(1).max(64),
  decision: z.enum([
    'APPROVED_SCANNED',
    'KEEP_DECLARED',
    'CUSTOM_NAME',
    'MANUAL_LINK',
    'EXCLUDED',
  ]),
  customName: z.string().trim().min(1).max(32).optional(),
  linkedScannedName: z.string().trim().min(1).max(32).optional(),
});

export const ConfirmRosterSchema = z.object({
  decisions: z.array(ConfirmRosterDecisionSchema).min(0).max(200),
});

export const CreateProjectSchema = z.object({
  projectName: z
    .string()
    .trim()
    .min(2, 'Project name must be at least 2 characters.')
    .max(120, 'Project name must be at most 120 characters.'),
  towerOrScope: z
    .string()
    .trim()
    .max(120, 'Tower or scope must be at most 120 characters.')
    .optional()
    .default(''),
  referenceNo: z
    .string()
    .trim()
    .max(80, 'Reference number must be at most 80 characters.')
    .optional()
    .default(''),
  declaredRoster: DeclaredRosterSchema.optional(),
});

export const TriageOverrideSchema = z
  .object({
    slot: z.enum(['slPdf', 'approvedPdf']),
    pageNumber: z.number().int().min(1).max(5000),
    manualOverride: z.enum(['INCLUDE', 'SKIP']).nullable().optional(),
    rotationDeg: z
      .union([z.literal(0), z.literal(90), z.literal(180), z.literal(270)])
      .optional(),
  })
  .refine(
    (data) => data.manualOverride !== undefined || data.rotationDeg !== undefined,
    { message: 'Provide manualOverride and/or rotationDeg to update page triage.' }
  );

export const ElevatorMappingEntrySchema = z.object({
  elevatorId: z.string().trim().min(1).max(32),
  inSl: z.boolean(),
  inApproved: z.boolean(),
  status: z.enum(['MATCHED', 'SL_ONLY', 'APPROVED_ONLY']),
  similarToElevatorId: z.string().trim().max(32).nullable(),
  notes: z.string().max(1000).optional().default(''),
});

export const SheetPairMappingSchema = z.object({
  pairId: z.string().trim().min(1).max(80),
  pairKind: z.enum([
    'EXACT_MATCH',
    'SIMILAR_TO_LINK',
    'FLOOR_CHART_LINK',
    'UNMATCHED_SL_SHEET',
    'UNMATCHED_APPROVED_SHEET',
    'MANUAL_LINK',
  ]),
  sheetCategory: z.enum([
    'G_SHEET',
    'I_SHEET',
    'LAYOUT_A_SHEET',
    'LAYOUT_B_SHEET',
    'FLOOR_CHART',
    'LANDING_DRAWING',
    'CAR_INTERIOR_DRAWING',
    'COP_DRAWING',
    'UNKNOWN_NEEDS_REVIEW',
  ]),
  label: z.string().trim().max(160),
  slPageNumbers: z.array(z.number().int().min(1).max(5000)).max(500),
  approvedPageNumbers: z.array(z.number().int().min(1).max(5000)).max(500),
  coveredElevators: z.array(z.string().trim().min(1).max(32)).max(150),
  resolutionStatus: z.enum([
    'PROPOSED',
    'CONFIRMED',
    'INTENTIONALLY_OMITTED',
    'FLAGGED_MISSING',
  ]),
  notes: z.string().max(2000).optional().default(''),
});

export const SaveMappingSchema = z.object({
  elevators: z.array(ElevatorMappingEntrySchema).max(200),
  sheetPairs: z.array(SheetPairMappingSchema).max(1500),
  lock: z.boolean().optional().default(false),
});

export const SignOffSchema = z.object({
  decision: z.enum([
    'CONFIRMED_SL_IMPACT',
    'CONFIRMED_LOCAL_ONLY',
    'FLAGGED_CUSTOMER_CLARIFICATION',
  ]),
  comment: z.string().max(600).optional().default(''),
});

export const VerifyTableRowSchema = z.object({
  decision: z.enum([
    'CONFIRMED_MATCH_OCR_CORRECTED',
    'CONFIRMED_SL_IMPACT',
    'CONFIRMED_LOCAL_ONLY',
  ]),
  correctedSlValue: z.string().trim().max(200).nullable().optional(),
  correctedApprovedValue: z.string().trim().max(200).nullable().optional(),
  comment: z.string().max(600).optional().default(''),
});
