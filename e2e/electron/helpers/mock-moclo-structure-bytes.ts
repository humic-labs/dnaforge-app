import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';

const STANDIN_PDB = readFileSync(
  join(__dirname, '../../../test-fixtures/structure-complexes/rcsb/1FS0.pdb'),
  'utf8'
);

export async function mockMocloStructureBytes(page: Page): Promise<void> {
  await page.evaluate((pdb) => {
    const original = window.fetch.bind(window);
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string'
          ? input
          : input instanceof URL
            ? input.toString()
            : (input as Request).url;
      if (!url.includes('/external/structure/bytes')) {
        return original(input, init);
      }
      return new Response(pdb, {
        status: 200,
        headers: {
          'Content-Type': 'chemical/x-pdb',
          'X-Structure-Format': 'pdb',
        },
      });
    };
  }, STANDIN_PDB);
}
