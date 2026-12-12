import { basename, join } from 'node:path';
import type { Page } from '@playwright/test';

const REPOSITORY_ROOT = join(__dirname, '../..');

// The harness page fetches /harness-fixtures/<file>; each file is served from a committed fixture.
const HARNESS_FIXTURE_FILES: Readonly<Record<string, string>> = {
  'puc19.gb': 'test-fixtures/sequences/circular/pUC19.gb',
  's288c_chr1.gb': 'test-fixtures/genomes/yeast-S288C/S288C_chromosome_I.gb',
  's288c_chr4.gb': 'test-fixtures/genomes/yeast-chrIV/chrIV.gbff',
  'ecoli.gb': 'test-fixtures/sequences/circular/ecoli-mg1655-complete.gb',
  'linear.gb': 'test-fixtures/sequences/linear/ecoli-mg1655-region.gb',
  'origin-introns.gb': 'test-fixtures/sequences/circular/origin-spanning-spliced-synthetic.gb',
};

export async function serveHarnessFixtures(page: Page, file = '*'): Promise<void> {
  await page.route(`**/harness-fixtures/${file}`, (route) => {
    const source = HARNESS_FIXTURE_FILES[basename(new URL(route.request().url()).pathname)];
    if (!source) return route.fulfill({ status: 404, body: 'Unknown harness fixture' });
    return route.fulfill({ contentType: 'text/plain', path: join(REPOSITORY_ROOT, source) });
  });
}
