import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { INTERNAL_TRACK_FIXTURES } from '../../../apps/desktop/src/shared/internal-track-fixtures';

export const INTERNAL_TRACK_FIXTURES_SKIP_REASON =
  'Needs the published Pownall Figure 4N BigWigs in test-fixtures/indexed/danRer11/pownall-figure-4n';

export const internalTrackFixturesPresent = Object.values(INTERNAL_TRACK_FIXTURES).every(
  ({ relativePath, sizeBytes }) => {
    const path = resolve(__dirname, '../../..', relativePath);
    return existsSync(path) && statSync(path).size === sizeBytes;
  }
);
