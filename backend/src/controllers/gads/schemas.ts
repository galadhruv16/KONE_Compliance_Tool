import { z } from 'zod';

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
  notes: z.string().max(400).optional().default(''),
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
  slPageNumbers: z.array(z.number().int().min(1).max(5000)).max(200),
  approvedPageNumbers: z.array(z.number().int().min(1).max(5000)).max(200),
  coveredElevators: z.array(z.string().trim().min(1).max(32)).max(64),
  resolutionStatus: z.enum([
    'PROPOSED',
    'CONFIRMED',
    'INTENTIONALLY_OMITTED',
    'FLAGGED_MISSING',
  ]),
  notes: z.string().max(600).optional().default(''),
});

export const SaveMappingSchema = z.object({
  elevators: z.array(ElevatorMappingEntrySchema).max(100),
  sheetPairs: z.array(SheetPairMappingSchema).max(500),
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
