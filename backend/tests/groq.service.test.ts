import { describe, it } from 'node:test';
import assert from 'node:assert';
import { MockGroqProvider } from '../src/services/groq/groq.mock.js';

describe('Offline Elevator Alias Resolution Service (MockGroqProvider)', () => {
  const provider = new MockGroqProvider();

  it('resolves provisional elevator aliases between TDS sheet names and KTOC identifiers', async () => {
    const response = await provider.resolveElevatorAliases({
      tdsElevatorIds: ['1.1_PL-FL-01', '1.1_PL-02'],
      ktocElevatorIds: ['C-PL01', 'C-PL02', 'C-SHL01'],
    });

    assert.strictEqual(response.mappings.length, 2);
    assert.strictEqual(response.mappings[0]?.tdsElevatorId, '1.1_PL-FL-01');
    assert.strictEqual(response.mappings[0]?.ktocElevatorId, 'C-PL01');
    assert.strictEqual(response.mappings[0]?.isConfident, true);
    assert.strictEqual(response.mappings[1]?.tdsElevatorId, '1.1_PL-02');
    assert.strictEqual(response.mappings[1]?.ktocElevatorId, 'C-PL02');
    assert.strictEqual(response.mappings[1]?.isConfident, true);
  });

  it('marks unknown TDS elevator identifiers as UNMAPPED instead of guessing ktocElevatorIds[0]', async () => {
    const response = await provider.resolveElevatorAliases({
      tdsElevatorIds: ['T2-PE01', 'MYSTERY-99'],
      ktocElevatorIds: ['PE-01', 'C-PL02'],
    });

    assert.strictEqual(response.mappings[0]?.ktocElevatorId, 'PE-01');
    assert.strictEqual(response.mappings[0]?.isConfident, true);
    assert.strictEqual(response.mappings[1]?.ktocElevatorId, 'UNMAPPED');
    assert.strictEqual(response.mappings[1]?.isConfident, false);
  });
});
