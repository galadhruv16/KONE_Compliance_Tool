import { z } from 'zod';

export const ElevatorAliasRequestSchema = z.object({
  tdsElevatorIds: z.array(z.string()),
  ktocElevatorIds: z.array(z.string()),
  context: z.string().optional(),
});

export type ElevatorAliasRequest = z.infer<typeof ElevatorAliasRequestSchema>;

export const ElevatorAliasMappingSchema = z.object({
  tdsElevatorId: z.string(),
  ktocElevatorId: z.string(),
  confidence: z.number().min(0).max(1),
  rationale: z.string(),
  isConfident: z.boolean(),
});

export const ElevatorAliasResponseSchema = z.object({
  mappings: z.array(ElevatorAliasMappingSchema),
});

export type ElevatorAliasResponse = z.infer<typeof ElevatorAliasResponseSchema>;

export interface IGroqProvider {
  resolveElevatorAliases(request: ElevatorAliasRequest): Promise<ElevatorAliasResponse>;
}
