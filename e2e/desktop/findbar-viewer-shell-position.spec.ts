import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { test, expect, type Page } from './scenario-fixtures';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { withSequenceFile } from '../../apps/desktop/src/test/scenarios/sequence-files';
import { withSequenceTab } from '../../apps/desktop/src/test/scenarios/canvas';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';
import { sequenceViewMemoryKey } from '../../apps/desktop/src/features/sequence/view-state/sequence-view-state';

const REPO_ROOT = resolve(__dirname, '../..');
const PUC19_FIXTURE = join(REPO_ROOT, 'test-fixtures/sequences/circular/pUC19.gb');
const MOCK_PATH = '/workspace/E2E-1570-pUC19.gb';
const DOCUMENT_ID = 'fixture:sequence:e2e1570-viewer-shell-puc19';

const GEOMETRY_TOLERANCE_PX = 4;
const FIND_BAR_RIGHT_INSET_PX = 8;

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

async function clearViewMemory(page: Page): Promise<void> {
  await page.evaluate((key) => localStorage.removeItem(key), sequenceViewMemoryKey(DOCUMENT_ID));
}

async function openPuc19(
  page: Page,
  applyScenario: (scenario: AppScenario) => Promise<void>
): Promise<void> {
  await applyScenario(puc19Scenario());
  await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 10000 });
  await expect(page.locator('[data-testid="sequence-wrap-mode"]')).toBeVisible({
    timeout: 10000,
  });
}

async function pressFind(page: Page): Promise<void> {
  await page.evaluate(() => {
    const navigatorWithPlatformData = navigator as Navigator & {
      userAgentData?: { platform?: string };
    };
    const platformName =
      navigator.platform || navigatorWithPlatformData.userAgentData?.platform || '';
    const isMac = /Mac|iPhone|iPad|iPod/i.test(platformName);
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'f',
        code: 'KeyF',
        metaKey: isMac,
        ctrlKey: !isMac,
        bubbles: true,
      })
    );
  });
}

function findBar(page: Page) {
  return page.locator('[role="search"][aria-label="Find in sequence"]');
}

function viewerShell(page: Page) {
  return page.locator('[data-testid="sequence-map-surface-layout"]');
}

async function selectMapPlacement(
  page: Page,
  placement: 'left' | 'right' | 'top' | 'bottom'
): Promise<void> {
  const axis = placement === 'left' || placement === 'right' ? 'horizontal' : 'vertical';
  const button = page.locator(`[data-testid="sequence-map-placement-${axis}"]`);
  const icon = button.locator('svg[data-sidebar-view-icon]');
  const combinedState = async () =>
    `${await button.getAttribute('data-active')}:${await icon.getAttribute('data-sidebar-view-icon')}`;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const active = (await button.getAttribute('data-active')) === 'true';
    const iconValue = await icon.getAttribute('data-sidebar-view-icon');
    if (active && iconValue === `placement-${placement}`) return;
    const before = await combinedState();
    await button.click();
    await expect.poll(combinedState).not.toBe(before);
  }
  throw new Error(`could not drive split placement to ${placement}`);
}

async function assertFindBarPinnedToShellTopRight(page: Page, label: string): Promise<void> {
  await expect(findBar(page), `${label}: FindBar should be visible`).toBeVisible({
    timeout: 3000,
  });
  const bar = await findBar(page).boundingBox();
  const shell = await viewerShell(page).boundingBox();
  expect(bar, `${label}: FindBar must have a measurable bounding box`).not.toBeNull();
  expect(shell, `${label}: viewer shell must have a measurable bounding box`).not.toBeNull();

  expect(
    Math.abs(shell!.x + shell!.width - (bar!.x + bar!.width) - FIND_BAR_RIGHT_INSET_PX),
    `${label}: FindBar right edge should stay flush with the viewer shell's right edge (got shell right=${shell!.x + shell!.width}, bar right=${bar!.x + bar!.width})`
  ).toBeLessThanOrEqual(GEOMETRY_TOLERANCE_PX);
  expect(
    Math.abs(bar!.y - shell!.y),
    `${label}: FindBar top edge should stay flush with the viewer shell's top edge (got shell top=${shell!.y}, bar top=${bar!.y})`
  ).toBeLessThanOrEqual(GEOMETRY_TOLERANCE_PX);
}

test.describe('FindBar pinned to viewer shell', () => {
  test('side-by-side split, map on the left — find bar pinned to the SHELL (regression lock)', async ({
    desktopPage,
    applyScenario,
  }) => {
    test.setTimeout(60_000);
    await clearViewMemory(desktopPage);
    await openPuc19(desktopPage, applyScenario);

    await selectMapPlacement(desktopPage, 'left');
    await expect(viewerShell(desktopPage)).toHaveAttribute('data-layout-orientation', 'horizontal');

    await pressFind(desktopPage);
    await assertFindBarPinnedToShellTopRight(desktopPage, 'side-by-side (map left)');
  });

  test('stacked split, map on the bottom — find bar pinned to the SHELL (regression lock)', async ({
    desktopPage,
    applyScenario,
  }) => {
    test.setTimeout(60_000);
    await clearViewMemory(desktopPage);
    await openPuc19(desktopPage, applyScenario);

    await selectMapPlacement(desktopPage, 'bottom');
    await expect(viewerShell(desktopPage)).toHaveAttribute('data-layout-orientation', 'vertical');

    await pressFind(desktopPage);
    await assertFindBarPinnedToShellTopRight(desktopPage, 'stacked (map bottom)');
  });

  test('side-by-side split, map on the right — find bar pinned to the SHELL, not the sequence pane', async ({
    desktopPage,
    applyScenario,
  }) => {
    test.setTimeout(60_000);
    await clearViewMemory(desktopPage);
    await openPuc19(desktopPage, applyScenario);

    await selectMapPlacement(desktopPage, 'right');
    await expect(viewerShell(desktopPage)).toHaveAttribute('data-layout-orientation', 'horizontal');

    await pressFind(desktopPage);
    await assertFindBarPinnedToShellTopRight(desktopPage, 'side-by-side (map right)');
  });

  test('stacked split, map on top — find bar pinned to the SHELL, not the sequence pane', async ({
    desktopPage,
    applyScenario,
  }) => {
    test.setTimeout(60_000);
    await clearViewMemory(desktopPage);
    await openPuc19(desktopPage, applyScenario);

    await selectMapPlacement(desktopPage, 'top');
    await expect(viewerShell(desktopPage)).toHaveAttribute('data-layout-orientation', 'vertical');

    await pressFind(desktopPage);
    await assertFindBarPinnedToShellTopRight(desktopPage, 'stacked (map top)');
  });

  test('sequence-only view (Wrap, no map) — find bar renders and stays pinned', async ({
    desktopPage,
    applyScenario,
  }) => {
    test.setTimeout(60_000);
    await clearViewMemory(desktopPage);
    await openPuc19(desktopPage, applyScenario);

    await desktopPage.locator('[data-testid="sequence-renderer-visibility-sequence"]').click();
    await expect(
      desktopPage.locator('[data-testid="sequence-renderer-visibility-sequence"]')
    ).toHaveAttribute('aria-pressed', 'true');
    await desktopPage.locator('[data-testid="sequence-wrap-mode"]').waitFor({ state: 'visible' });
    await expect(desktopPage.locator('[data-testid="sequence-canvas-interactive"]')).toBeVisible({
      timeout: 10000,
    });

    await pressFind(desktopPage);
    await assertFindBarPinnedToShellTopRight(desktopPage, 'sequence-only (Wrap)');
  });

  test('map-only view — find bar is PRESENT, not clipped by the collapsed sequence pane', async ({
    desktopPage,
    applyScenario,
  }) => {
    test.setTimeout(60_000);
    await clearViewMemory(desktopPage);
    await openPuc19(desktopPage, applyScenario);

    await desktopPage.locator('[data-testid="sequence-renderer-visibility-map"]').click();
    await expect(
      desktopPage.locator('[data-testid="sequence-renderer-visibility-map"]')
    ).toHaveAttribute('aria-pressed', 'true');

    await pressFind(desktopPage);
    await assertFindBarPinnedToShellTopRight(desktopPage, 'map-only');
  });
});
