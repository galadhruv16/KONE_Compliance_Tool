import {
  IGroqProvider,
  ElevatorAliasRequest,
  ElevatorAliasResponse,
} from './groq.interface.js';

export class MockGroqProvider implements IGroqProvider {
  private normalizeLiftTokens(id: string): { compact: string; tokens: string[] } {
    const cleaned = id.toUpperCase().replace(/^\d+\.\d+_/, '').replace(/^C-/, '');
    const tokens = cleaned.split(/[^A-Z0-9]+/).filter(Boolean);
    return { compact: tokens.join(''), tokens };
  }

  async resolveElevatorAliases(request: ElevatorAliasRequest): Promise<ElevatorAliasResponse> {
    const ktocNormalized = request.ktocElevatorIds.map((kId) => ({
      raw: kId,
      ...this.normalizeLiftTokens(kId),
    }));

    const mappings = request.tdsElevatorIds.map((tdsId) => {
      const tdsNorm = this.normalizeLiftTokens(tdsId);

      // 1. Exact compact match (e.g. 1.1_PL-02 -> PL02 === C-PL02 -> PL02)
      const exact = ktocNormalized.find((k) => k.compact === tdsNorm.compact);
      if (exact) {
        return {
          tdsElevatorId: tdsId,
          ktocElevatorId: exact.raw,
          confidence: 0.95,
          rationale: `Dynamic normalized match: ${tdsId} ↔ ${exact.raw}`,
          isConfident: true,
        };
      }

      // 2. Prefix + number match (e.g. 1.1_PL-FL-01 -> PL + 01 matches C-PL01) or trailing lift code (T2-PE01 -> PE01)
      const numToken = tdsNorm.tokens.find((t) => /^\d+$/.test(t));
      const alphaToken = tdsNorm.tokens[0];
      if (alphaToken && numToken) {
        const candidate = ktocNormalized.find((k) => k.compact === `${alphaToken}${numToken}`);
        if (candidate) {
          return {
            tdsElevatorId: tdsId,
            ktocElevatorId: candidate.raw,
            confidence: 0.88,
            rationale: `Dynamic prefix+number match: ${tdsId} ↔ ${candidate.raw}`,
            isConfident: true,
          };
        }
      }

      // 3. Unique trailing lift suffix match (e.g. T2-PE01 -> PE01 matches PE-01)
      const trailingMatch = tdsNorm.compact.match(/([A-Z]+\d+)$/);
      if (trailingMatch?.[1] && tdsNorm.tokens.length >= 2) {
        const tail = trailingMatch[1];
        const tailMatches = ktocNormalized.filter((k) => k.compact === tail || k.compact.endsWith(tail));
        if (tailMatches.length === 1 && tailMatches[0]) {
          return {
            tdsElevatorId: tdsId,
            ktocElevatorId: tailMatches[0].raw,
            confidence: 0.85,
            rationale: `Dynamic suffix match: ${tdsId} ↔ ${tailMatches[0].raw}`,
            isConfident: true,
          };
        }
      }

      // 3. No confident match: fail loudly as UNMAPPED instead of guessing ktocElevatorIds[0]
      return {
        tdsElevatorId: tdsId,
        ktocElevatorId: 'UNMAPPED',
        confidence: 0,
        rationale: `No confident KTOC elevator match found for ${tdsId}.`,
        isConfident: false,
      };
    });

    return { mappings };
  }
}
