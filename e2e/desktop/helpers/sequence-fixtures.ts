import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  createPuc19Sequence,
  GFP_FASTA,
} from '../../../apps/desktop/src/test/fixtures/sequence-data';
import { withSequenceWorkspace } from '../../../apps/desktop/src/test/scenarios/workspace-files';
import type { AppScenario } from '../../../apps/desktop/src/test/scenarios/types';

export {
  createSequenceFixture,
  withSequenceFile,
} from '../../../apps/desktop/src/test/scenarios/sequence-files';

export const PUC19_GENBANK = readFileSync(
  resolve(__dirname, '../../../test-fixtures/sequences/circular/pUC19.gb'),
  'utf8'
);
export const PUC19 = createPuc19Sequence(PUC19_GENBANK);

export function withStandardWorkspace(scenario: AppScenario): AppScenario {
  return withSequenceWorkspace(scenario, {
    puc19Genbank: PUC19_GENBANK,
    gfpFasta: GFP_FASTA,
  });
}
