// @electron-lane linux
import { test } from '@playwright/test';

import { runRemoteTrackJourney } from './custom-reference-import/remote-track-journey';

// eslint-disable-next-line no-empty-pattern
test('tests, browses, restores, repairs, and hands off external authentication through the SSH process boundary', async ({}) => {
  await runRemoteTrackJourney('remote-hosts');
});
