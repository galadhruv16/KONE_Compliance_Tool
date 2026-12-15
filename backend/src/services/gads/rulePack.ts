import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const NumericBoundsSchema = z
  .tuple([z.number().finite(), z.number().finite().nullable()])
  .refine(([lo, hi]) => hi === null || lo <= hi, {
    message: 'Lower bound must be <= upper bound when upper bound is specified.',
  });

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
  bomImpactPattern: z.string().min(1),
  localPositionPattern: z.string().min(1),
  crossSheetPointerPattern: z.string().min(1),
});

export type GadRulePackConfig = z.infer<typeof GadRulePackSchema>;

export interface LoadedGadRulePack extends GadRulePackConfig {
  supplyLineImpactKeySet: Set<string>;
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
