import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { test, expect, type Page } from './scenario-fixtures';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { withSequenceFile } from '../../apps/desktop/src/test/scenarios/sequence-files';
import { withSequenceTab } from '../../apps/desktop/src/test/scenarios/canvas';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';

const REPO_ROOT = resolve(__dirname, '../..');
const PUC19_FIXTURE = join(REPO_ROOT, 'test-fixtures/sequences/circular/pUC19.gb');
const MOCK_PATH = '/workspace/E2E-1570-annotation-click-pUC19.gb';
const DOCUMENT_ID = 'fixture:sequence:e2e1570-annotation-click-puc19';

function puc19Scenario(): AppScenario {
  const text = readFileSync(PUC19_FIXTURE, 'utf-8');
  const sequence = parseGenBankFull(text);
  return withSequenceTab(
    withSequenceFile(
      {},
      {
        documentId: DOCUMENT_ID,
        sourcePath: MOCK_PATH,
        sequence,
        fileContent: text,
      }
    ),
    { documentId: DOCUMENT_ID, sourcePath: MOCK_PATH, label: 'pUC19.gb' }
  );
}

async function mapCameraCenter(page: Page): Promise<number | null> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __test?: { workspaceViewer?: { getWebglCameraCenter?: () => number | null } };
    };
    return w.__test?.workspaceViewer?.getWebglCameraCenter?.() ?? null;
  });
}

test('clicking an annotation-drawer row moves the WebGL map with Scroll sync off, both panes visible', async ({
  desktopPage,
  applyScenario,
}) => {
  test.setTimeout(60_000);
  await applyScenario(puc19Scenario());
  await expect(desktopPage.locator('[data-testid="sequence-loaded"]')).toBeVisible({
    timeout: 10000,
  });

  const syncToggle = desktopPage.locator('[data-testid="webgl-sync-lock-toggle"]');
  await expect(syncToggle).toHaveAttribute('data-sync-state', 'off');

  await expect.poll(() => mapCameraCenter(desktopPage), { timeout: 30_000 }).not.toBeNull();
  const centerBefore = await mapCameraCenter(desktopPage);
  expect(centerBefore).not.toBeNull();

  await desktopPage.locator('[data-testid="toolbar-auto-annotate"]').click();
  const row0 = desktopPage.locator('[data-testid="annotation-row-0"]');
  await expect(row0).toBeVisible({ timeout: 10000 });
  await row0.click();
  await expect.poll(() => mapCameraCenter(desktopPage)).not.toBe(centerBefore);

  const centerAfter = await mapCameraCenter(desktopPage);
  expect(centerAfter).not.toBeNull();
  expect(centerAfter).not.toBe(centerBefore);
});

test('clicking an annotation-drawer row moves the WebGL map with Scroll sync off, map-only view', async ({
  desktopPage,
  applyScenario,
}) => {
  test.setTimeout(60_000);
  await applyScenario(puc19Scenario());
  await expect(desktopPage.locator('[data-testid="sequence-loaded"]')).toBeVisible({
    timeout: 10000,
  });

  await desktopPage.locator('[data-testid="toolbar-auto-annotate"]').click();
  const row0 = desktopPage.locator('[data-testid="annotation-row-0"]');
  await expect(row0).toBeVisible({ timeout: 10000 });

  await desktopPage.locator('[data-testid="sequence-renderer-visibility-map"]').click();
  await expect(
    desktopPage.locator('[data-testid="sequence-renderer-visibility-map"]')
  ).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => mapCameraCenter(desktopPage), { timeout: 30_000 }).not.toBeNull();

  const centerBefore = await mapCameraCenter(desktopPage);
  expect(centerBefore).not.toBeNull();

  await row0.click();
  await expect.poll(() => mapCameraCenter(desktopPage)).not.toBe(centerBefore);

  const centerAfter = await mapCameraCenter(desktopPage);
  expect(centerAfter).not.toBeNull();
  expect(centerAfter).not.toBe(centerBefore);
});
