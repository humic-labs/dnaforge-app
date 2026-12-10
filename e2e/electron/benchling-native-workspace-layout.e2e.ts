// @electron-lane linux
import { test } from '@playwright/test';
import { ELECTRON_APPLICATION_ROOT } from './helpers/electron-application-paths';
import { benchlingLayoutProfile } from './benchling-layout-source-profile.cjs';

let profile: ReturnType<typeof benchlingLayoutProfile> | undefined;
try {
  profile = benchlingLayoutProfile(ELECTRON_APPLICATION_ROOT);
} catch (error) {
  test('recognizes the selected native workspace layout', () => {
    throw error;
  });
}

if (profile === 'retained') require('./fixtures/benchling-layout-retained.cases');
if (profile === 'current') require('./fixtures/benchling-layout-current.cases');
