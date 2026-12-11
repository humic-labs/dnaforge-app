import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { chromium, expect } from '@playwright/test';
import sharp from 'sharp';

const [port, evidenceDir] = process.argv.slice(2);
assert.ok(
  /^\d+$/.test(port ?? '') && evidenceDir,
  'Usage: pdb-id-lookup-journey.mjs PORT EVIDENCE_DIR'
);

await mkdir(evidenceDir, { recursive: true });
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`);
const lookup = { input: 'pdb_00001k4c', requests: [], errors: [] };
let page;

function lookupPath(url) {
  const { pathname } = new URL(url);
  return pathname.endsWith('/external/rcsb/validate') ||
    pathname.endsWith('/external/structure/bytes')
    ? pathname
    : null;
}

try {
  [page] = browser.contexts().flatMap((context) => context.pages());
  assert.ok(page, 'Start an isolated DNAForge desktop session.');
  const notebookName = `PDB lookup ${Date.now()}`;
  await page.getByRole('button', { name: 'Create in My Project', exact: true }).click();
  await page.getByText('Notebook Entry', { exact: true }).click();
  await page.getByRole('menuitem', { name: 'Create', exact: true }).click();
  const nameField = page.getByRole('textbox', { name: 'Name for Untitled' });
  await nameField.fill(notebookName);
  await nameField.press('Enter');
  const editor = page.locator('.tiptap[contenteditable=true]');
  await expect(editor).toBeVisible();
  await editor.press('/');
  await page.keyboard.type('3d');
  await page.getByText('3D Structure', { exact: true }).click();

  page.on('response', (response) => {
    const path = lookupPath(response.url());
    if (path)
      lookup.requests.push({
        path,
        status: response.status(),
        body: response.request().postDataJSON(),
      });
  });
  page.on('requestfailed', (request) => {
    const path = lookupPath(request.url());
    if (path) lookup.errors.push(`${path}: ${request.failure()?.errorText}`);
  });
  page.on('pageerror', (error) => lookup.errors.push(error.message));

  const source = page.getByPlaceholder('pdb, alphafold, url, file');
  await source.fill('pdb');
  await source.press('Enter');
  const id = page.getByPlaceholder('Enter PDB ID (e.g., 1CRN)');
  await id.fill(lookup.input);
  await id.press('Enter');

  await expect(page.getByText(/Potassium Channel KcsA-Fab complex/)).toBeVisible({
    timeout: 30000,
  });
  await expect(page.getByText('Chain C', { exact: true })).toBeVisible({ timeout: 30000 });
  const canvas = page.locator('canvas:visible');
  const image = await canvas.screenshot({ path: join(evidenceDir, 'structure.png') });
  const { width, height } = await sharp(image).metadata();
  const { channels } = await sharp(
    await sharp(image)
      .extract({
        left: Math.floor(width / 4),
        top: Math.floor(height / 4),
        width: Math.floor(width / 2),
        height: Math.floor(height / 2),
      })
      .toBuffer()
  ).stats();
  assert.ok(
    channels.slice(0, 3).some(({ stdev }) => stdev > 8),
    'The viewer canvas is blank.'
  );
  assert.ok(
    lookup.requests.some(
      ({ path, status, body }) =>
        path.endsWith('/rcsb/validate') && status === 200 && body.pdb_id === '1K4C'
    )
  );
  assert.ok(
    lookup.requests.some(
      ({ path, status, body }) =>
        path.endsWith('/structure/bytes') && status === 200 && body.pdb_id === '1K4C'
    )
  );
  assert.deepEqual(lookup.errors, []);
  lookup.result = 'rendered';
} catch (error) {
  lookup.result = 'failed';
  if (page)
    await page
      .screenshot({ path: join(evidenceDir, 'failure.png'), timeout: 5000 })
      .catch(() => {});
  throw error;
} finally {
  await writeFile(join(evidenceDir, 'lookup.json'), JSON.stringify(lookup, null, 2));
  await browser.close();
}
