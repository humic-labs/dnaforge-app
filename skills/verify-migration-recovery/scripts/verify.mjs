#!/usr/bin/env node
import { runDesktopVerification } from '../../../scripts/ci/desktop-verification.mjs';

runDesktopVerification({
  sources: [
    'apps/desktop/src/main/benchling-migration/state-machine.ts',
    'apps/desktop/src/main/benchling-migration/store.ts',
    'apps/desktop/src/main/benchling-migration/coordinator.ts',
    'apps/desktop/src/main/benchling-migration/staging-workspace.ts',
    'apps/desktop/src/main/benchling-migration/recovery.integration.test.ts',
    'apps/desktop/src/main/benchling-migration/staging-workspace.test.ts',
  ],
  testArgs: [
    'src/main/benchling-migration/recovery.integration.test.ts',
    'src/main/benchling-migration/staging-workspace.test.ts',
    '-t',
    'migration recovery authority|rolls back a post-Git COMMIT failure',
  ],
});
