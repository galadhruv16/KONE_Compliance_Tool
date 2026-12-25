import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { GadSheetCategory, GadSubViewTag } from '../../types/gad/discovery.types.js';

const GAD_SHEET_CATEGORIES = [
  'G_SHEET',
  'I_SHEET',
  'LAYOUT_A_SHEET',
  'LAYOUT_B_SHEET',
  'FLOOR_CHART',
  'LANDING_DRAWING',
  'CAR_INTERIOR_DRAWING',
  'COP_DRAWING',
  'UNKNOWN_NEEDS_REVIEW',
] as const satisfies readonly GadSheetCategory[];

const GAD_SUB_VIEW_TAGS = [
  'TECH_SPEC_TABLE',
  'CAR_SHAFT_SECTION',
  'CAR_SHAFT_PLAN',
  'LIFT_SECTION_VIEW',
  'MACHINE_ROOM_PLAN',
  'SHAFT_OVERVIEW',
  'HOOK_TERRACE_PLAN',
  'AUTHORITY_CLEARANCE_TABLE',
  'BUILDER_PIT_FORCES',
  'BUILDER_GUIDE_RAILS',
  'REACTION_LOADS_MR',
  'REACTION_LOADS_PIT',
  'LANDING_OPENING_VIEW',
  'FLOOR_CHART_SCHEDULE',
  'CAR_INTERIOR_ITEMS',
  'COP_PANEL_VIEW',
  'BRACKET_DETAIL',
] as const satisfies readonly GadSubViewTag[];

const GadSheetCategorySchema = z.enum(GAD_SHEET_CATEGORIES);
const GadSubViewTagSchema = z.enum(GAD_SUB_VIEW_TAGS);

const NumericBoundsSchema = z
  .tuple([z.number().finite(), z.number().finite().nullable()])
  .refine(([lo, hi]) => hi === null || lo <= hi, {
    message: 'Lower bound must be <= upper bound when upper bound is specified.',
  });

const RegexPatternStringSchema = z
  .string()
  .trim()
  .min(1)
  .refine(
    (pattern) => {
      try {
        new RegExp(pattern, 'i');
        return true;
      } catch {
        return false;
      }
    },
    { message: 'Pattern must be a valid regular expression.' }
  );

export const ViewSignatureSchema = z.object({
  patterns: z.array(RegexPatternStringSchema).min(1),
  excludePatterns: z.array(RegexPatternStringSchema).default([]),
  categoryAffinity: GadSheetCategorySchema,
  weight: z.number().finite().positive(),
  minHits: z.number().int().positive().optional().default(1),
});

export type GadViewSignatureConfig = z.infer<typeof ViewSignatureSchema>;

export const GadRulePackSchema = z.object({
  version: z.string().trim().min(1),
  gSheetSpecRules: z
    .array(
      z.object({
        key: z.string().trim().min(1),
        patterns: z.array(z.string().trim().min(1)).min(1),
      })
    )
    .min(1),
  gSheetBounds: z.record(z.string().min(1), NumericBoundsSchema),
  dimBounds: z.record(z.string().min(1), NumericBoundsSchema),
  dimComponentMeta: z.record(
    z.string().min(1),
    z.tuple([z.string().trim().min(1), z.string().trim().min(1)])
  ),
  descItemMatchers: z
    .array(z.tuple([z.string().trim().min(1), z.string().trim().min(1), z.string().min(1)]))
    .min(1),
  supplyLineImpactKeys: z.array(z.string().trim().min(1)).min(1),
  localConstructionOnlyKeys: z.array(z.string().trim().min(1)).optional().default([]),
  bomImpactPattern: z.string().min(1),
  localPositionPattern: z.string().min(1),
  crossSheetPointerPattern: z.string().min(1),
  viewSignatures: z.record(GadSubViewTagSchema, ViewSignatureSchema),
  coverPageExclusions: z.array(RegexPatternStringSchema).min(1),
});

export type GadRulePackConfig = z.infer<typeof GadRulePackSchema>;

export interface LoadedGadRulePack extends GadRulePackConfig {
  supplyLineImpactKeySet: Set<string>;
  localConstructionOnlyKeySet: Set<string>;
  bomImpactRegex: RegExp;
  localPositionOnlyRegex: RegExp;
  crossSheetPointerRegex: RegExp;
}

export function resolveRulePackPath(): string {
  const candidates = [
    path.resolve(__dirname, '../../../rules/gad-rules.v1.json'),
    path.resolve(process.cwd(), 'rules/gad-rules.v1.json'),
    path.resolve(process.cwd(), 'backend/rules/gad-rules.v1.json'),
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  throw new Error('Unable to locate backend/rules/gad-rules.v1.json.');
}

export function parseAndCompileRulePack(raw: unknown): LoadedGadRulePack {
  const parsed = GadRulePackSchema.parse(raw);
  return {
    ...parsed,
    supplyLineImpactKeySet: new Set(parsed.supplyLineImpactKeys),
    localConstructionOnlyKeySet: new Set(parsed.localConstructionOnlyKeys),
    bomImpactRegex: new RegExp(parsed.bomImpactPattern, 'i'),
    localPositionOnlyRegex: new RegExp(parsed.localPositionPattern, 'i'),
    crossSheetPointerRegex: new RegExp(parsed.crossSheetPointerPattern, 'i'),
  };
}

let cachedRulePack: LoadedGadRulePack | null = null;

export function getRulePack(): LoadedGadRulePack {
  if (!cachedRulePack) {
    const filePath = resolveRulePackPath();
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8')) as unknown;
    cachedRulePack = parseAndCompileRulePack(raw);
  }
  return cachedRulePack;
}
