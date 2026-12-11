// @electron-lane linux
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from './electron-fixtures';
import { isScenarioPresetReady } from '../helpers/desktop-test-window';

const recordingDir = join(homedir(), '.waypoint-test', 'e2e-5097-video');

test.beforeAll(() => {
  mkdirSync(recordingDir, { recursive: true });
  for (const name of readdirSync(recordingDir)) {
    rmSync(join(recordingDir, name), { recursive: true, force: true });
  }
  process.env.DNAFORGE_E2E_RECORD_VIDEO_DIR = recordingDir;
});

test('opening Genetic code focuses its search and Tab moves to Edit Description', async ({
  page,
}) => {
  await page.waitForFunction(isScenarioPresetReady);
  await page.evaluate(() => window.__scenarios.applyDevScenarioPreset('sequence-package-metadata'));
  const drawer = page.getByTestId('sequence-metadata-drawer');
  await expect(drawer).toBeVisible();
  await drawer.getByRole('button', { name: 'Edit Genetic code', exact: true }).click();
  const codeSearch = page.getByRole('searchbox', { name: 'Search genetic codes', exact: true });
  await expect(codeSearch).toBeVisible();
  await test.info().attach('genetic-code-search', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  const focus = await page.evaluate(() => {
    const active = document.activeElement;
    return {
      tag: active?.tagName ?? null,
      role: active?.getAttribute('role') ?? null,
      label: active?.getAttribute('aria-label') ?? null,
      type: active instanceof HTMLInputElement ? active.type : null,
    };
  });
  await test.info().attach('active-element', {
    body: Buffer.from(JSON.stringify(focus)),
    contentType: 'application/json',
  });
  await expect(codeSearch).toBeFocused();
  await test.info().attach('genetic-code-search-focused', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await codeSearch.press('Tab');
  const focusAfterTab = await page.evaluate(() => {
    const active = document.activeElement;
    return {
      tag: active?.tagName ?? null,
      role: active?.getAttribute('role') ?? null,
      label: active?.getAttribute('aria-label') ?? null,
    };
  });
  await test.info().attach('after-tab-focus', {
    body: Buffer.from(JSON.stringify(focusAfterTab)),
    contentType: 'application/json',
  });
  await test.info().attach('after-tab', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await expect(drawer.getByRole('button', { name: 'Edit Description', exact: true })).toBeFocused();
  await expect(page.getByTestId('sequence-metadata-genetic-code-menu')).toHaveCount(0);
});
