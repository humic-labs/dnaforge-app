import assert from 'node:assert/strict';
import { mkdir, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const root = fileURLToPath(new URL('../../../', import.meta.url));
const out = process.argv[process.argv.indexOf('--out') + 1];
assert.ok(
  process.argv.includes('--out') && path.isAbsolute(out),
  'Pass --out with an absolute evidence directory.'
);
await mkdir(out, { recursive: true });
const ports = Object.fromEntries(
  (await readFile(path.join(root, 'apps/desktop/.env.local'), 'utf8'))
    .trim()
    .split('\n')
    .map((line) => line.split('='))
);
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${ports.DESKTOP_DEBUG_PORT}`);
try {
  const page = browser
    .contexts()[0]
    .pages()
    .find((page) => page.url() === `http://127.0.0.1:${ports.DESKTOP_DEV_PORT}/`);
  assert.ok(page, 'Start the desktop preview in this checkout.');
  const directory = path.join(root, 'test-fixtures/structure-comparisons');
  const entries = await readdir(directory);
  const folder = page.getByRole('treeitem').and(page.locator(`[data-entry-path="${directory}"]`));
  if ((await folder.getAttribute('aria-expanded')) !== 'true') await folder.click();
  const fixture = page.locator(`[data-entry-path="${path.join(directory, '1L63.cif')}"]`);
  await fixture.dblclick();
  const panel = page
    .getByTestId('structure-3d-panel')
    .filter({
      has: page.getByTestId('structure-3d-panel-header').getByText('1L63', { exact: true }),
      visible: true,
    });
  await panel.locator('canvas').waitFor();
  await panel.getByRole('button', { name: 'Ask Agent' }).click();
  const picker = page.getByTestId('ask-ai-picker');
  await picker.getByRole('textbox', { name: 'Your question for this structure' }).waitFor();
  assert.match(await picker.getByTestId('ask-ai-picker-chip').innerText(), /1L63/);
  await page.screenshot({ path: path.join(out, 'picker.png') });
  await picker.getByTestId('ask-ai-picker-input').press('Enter');
  const chat = page.getByTestId('ask-ai-inline-chat');
  await chat.getByText('1L63', { exact: true }).waitFor();
  assert.deepEqual(
    (await readdir(directory)).sort(),
    entries.sort(),
    'Opening chat created files beside the structure.'
  );
  await page.screenshot({ path: path.join(out, 'conversation.png') });
  console.log(
    '1L63 opened an inline conversation with the structure attached and no new project file.'
  );
} finally {
  await browser.close();
}
