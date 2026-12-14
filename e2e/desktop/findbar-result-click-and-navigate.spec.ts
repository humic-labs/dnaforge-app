import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { test, expect, type Page } from './scenario-fixtures';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { withSequenceFile } from '../../apps/desktop/src/test/scenarios/sequence-files';
import { withSequenceTab } from '../../apps/desktop/src/test/scenarios/canvas';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';

const REPO_ROOT = resolve(__dirname, '../..');
const PUC19_FIXTURE = join(REPO_ROOT, 'test-fixtures/sequences/circular/pUC19.gb');
const MOCK_PATH = '/workspace/E2E-1570-result-click-pUC19.gb';
const DOCUMENT_ID = 'fixture:sequence:e2e1570-result-click-puc19';
const ORI_AND_AMPR_QUERY = 'ase';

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

async function openPuc19(
  page: Page,
  applyScenario: (scenario: AppScenario) => Promise<void>
): Promise<void> {
  await applyScenario(puc19Scenario());
  await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 10000 });
}

async function openFindAA(page: Page, query: string): Promise<void> {
  for (let i = 0; i < 2; i++) {
    await page.evaluate((useMeta) => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'f',
          code: 'KeyF',
          metaKey: useMeta,
          ctrlKey: !useMeta,
          bubbles: true,
        })
      );
    }, process.platform === 'darwin');
  }
  await page.locator('[aria-label="Search pattern"]').fill(query);
}

async function openFindNucleotide(page: Page, query: string): Promise<void> {
  await page.evaluate((useMeta) => {
    window.dispatchEvent(
      new KeyboardEvent('keydown', {
        key: 'f',
        code: 'KeyF',
        metaKey: useMeta,
        ctrlKey: !useMeta,
        bubbles: true,
      })
    );
  }, process.platform === 'darwin');
  await page.locator('[aria-label="Search pattern"]').fill(query);
  await expect(page.locator('[aria-live="polite"]')).toHaveText(/\d+ of \d+/, { timeout: 5000 });
}

function resultRows(page: Page) {
  return page.locator('[data-testid="findbar-aa-result-row"]');
}

async function getRawSelectionState(
  page: Page,
  entityId: string
): Promise<{ kind: string; start?: number; end?: number } | null> {
  return page.evaluate((id) => {
    const w = window as unknown as {
      __test?: {
        sequenceSelection?: Record<string, { getSelection: () => { kind: string } }>;
      };
    };
    return w.__test?.sequenceSelection?.[id]?.getSelection() ?? null;
  }, entityId);
}

type RawSelectedAnnotation = {
  type?: string;
  name?: string;
  start?: number;
  end?: number;
  direction?: number;
} | null;

async function getRawSelectedAnnotation(
  page: Page,
  entityId: string
): Promise<RawSelectedAnnotation> {
  return page.evaluate((id) => {
    const w = window as unknown as {
      __test?: {
        sequenceSelection?: Record<string, { getSelectedAnnotation: () => RawSelectedAnnotation }>;
      };
    };
    return w.__test?.sequenceSelection?.[id]?.getSelectedAnnotation() ?? null;
  }, entityId);
}

async function setRawRangeSelection(
  page: Page,
  entityId: string,
  range: { start: number; end: number }
): Promise<void> {
  await page.evaluate(
    ({ id, range }) => {
      const w = window as unknown as {
        __test?: {
          sequenceSelection?: Record<
            string,
            { setSelection: (s: { kind: 'range'; start: number; end: number }) => void }
          >;
        };
      };
      w.__test?.sequenceSelection?.[id]?.setSelection({
        kind: 'range',
        start: range.start,
        end: range.end,
      });
    },
    { id: entityId, range }
  );
}

async function viewportCenterBp(page: Page): Promise<number | null> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __test?: { workspaceViewer?: { getLastViewportCenterBp?: () => number | null } };
    };
    return w.__test?.workspaceViewer?.getLastViewportCenterBp?.() ?? null;
  });
}

async function settledViewportCenterBp(
  page: Page,
  changedFrom?: number | null
): Promise<number | null> {
  await page.evaluate(() => {
    (window as unknown as { __settleTracker?: unknown }).__settleTracker = {
      last: undefined,
      stableHits: 0,
    };
  });
  await page.waitForFunction(
    ({ changedFrom, requireChange }) => {
      const w = window as unknown as {
        __test?: { workspaceViewer?: { getLastViewportCenterBp?: () => number | null } };
        __settleTracker?: { last: number | null | undefined; stableHits: number };
      };
      const current = w.__test?.workspaceViewer?.getLastViewportCenterBp?.() ?? null;
      const tracker = w.__settleTracker!;
      if (current === null || (requireChange && current === changedFrom)) {
        tracker.last = current;
        tracker.stableHits = 0;
        return false;
      }
      if (current === tracker.last) {
        tracker.stableHits += 1;
      } else {
        tracker.last = current;
        tracker.stableHits = 0;
      }
      return tracker.stableHits >= 1;
    },
    { changedFrom: changedFrom ?? null, requireChange: changedFrom !== undefined },
    { polling: 150, timeout: 5000 }
  );
  return viewportCenterBp(page);
}

async function mapCameraCenter(page: Page): Promise<number | null> {
  return page.evaluate(() => {
    const w = window as unknown as {
      __test?: { workspaceViewer?: { getWebglCameraCenter?: () => number | null } };
    };
    return w.__test?.workspaceViewer?.getWebglCameraCenter?.() ?? null;
  });
}

async function showMapOnlyAndWaitForCamera(page: Page): Promise<void> {
  await page.locator('[data-testid="sequence-renderer-visibility-map"]').click();
  await expect(page.locator('[data-testid="sequence-renderer-visibility-map"]')).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  await expect.poll(() => mapCameraCenter(page)).not.toBeNull();
}

test.describe('FindBar result row — browse vs. activate (follow-up)', () => {
  test('arrow keys move the active match AND preview-navigate the viewport, and keep working after a click', async ({
    desktopPage,
    applyScenario,
  }) => {
    test.setTimeout(60_000);
    await openPuc19(desktopPage, applyScenario);
    await openFindAA(desktopPage, ORI_AND_AMPR_QUERY);

    const rows = resultRows(desktopPage);
    await expect(rows).toHaveCount(2);

    await rows.nth(0).click();
    const centerAfterClick = await settledViewportCenterBp(desktopPage);
    expect(centerAfterClick).not.toBeNull();

    const counterBefore = await desktopPage.locator('[aria-live="polite"]').textContent();
    expect(counterBefore).toMatch(/1 of 2/);

    await desktopPage.locator('[aria-label="Search pattern"]').focus();
    await desktopPage.keyboard.press('ArrowDown');

    await expect(desktopPage.locator('[aria-live="polite"]')).toHaveText(/2 of 2/);
    const centerAfterArrow = await settledViewportCenterBp(desktopPage, centerAfterClick);
    expect(centerAfterArrow).not.toBe(centerAfterClick);
  });

  test('clicking a row navigates the viewport to it', async ({ desktopPage, applyScenario }) => {
    test.setTimeout(60_000);
    await openPuc19(desktopPage, applyScenario);
    await openFindAA(desktopPage, ORI_AND_AMPR_QUERY);

    const centerBefore = await viewportCenterBp(desktopPage);
    await resultRows(desktopPage).nth(1).click();
    await expect.poll(() => viewportCenterBp(desktopPage)).not.toBe(centerBefore);

    const centerAfter = await viewportCenterBp(desktopPage);
    expect(centerAfter).not.toBeNull();
    expect(centerAfter).not.toBe(centerBefore);
  });

  test('a literal space in a query always filters correctly (Space has no special commit meaning)', async ({
    desktopPage,
    applyScenario,
  }) => {
    test.setTimeout(60_000);
    await openPuc19(desktopPage, applyScenario);
    await openFindAA(desktopPage, '');

    await desktopPage.keyboard.type('M13 rev', { delay: 20 });

    const rows = resultRows(desktopPage);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('M13 rev');
  });

  test('clicking a row navigates even with Scroll sync off', async ({
    desktopPage,
    applyScenario,
  }) => {
    test.setTimeout(60_000);
    await openPuc19(desktopPage, applyScenario);

    const syncToggle = desktopPage.locator('[data-testid="webgl-sync-lock-toggle"]');
    if ((await syncToggle.getAttribute('data-sync-state')) === 'on') {
      await syncToggle.click();
    }
    await expect(syncToggle).toHaveAttribute('data-sync-state', 'off');

    await openFindAA(desktopPage, 'AmpR');
    const rows = resultRows(desktopPage);
    await expect(rows.first()).toBeVisible();

    const centerBefore = await viewportCenterBp(desktopPage);
    await rows.first().click();
    await expect.poll(() => viewportCenterBp(desktopPage)).not.toBe(centerBefore);

    const centerAfter = await viewportCenterBp(desktopPage);
    expect(centerAfter).not.toBe(centerBefore);
  });

  test('clicking a row moves the WebGL map camera when only the map pane is visible', async ({
    desktopPage,
    applyScenario,
  }) => {
    test.setTimeout(60_000);
    await openPuc19(desktopPage, applyScenario);
    await showMapOnlyAndWaitForCamera(desktopPage);

    const centerBefore = await mapCameraCenter(desktopPage);
    expect(centerBefore).not.toBeNull();

    await openFindAA(desktopPage, ORI_AND_AMPR_QUERY);
    const rows = resultRows(desktopPage);
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toHaveAttribute('aria-current', 'true');

    await expect.poll(() => mapCameraCenter(desktopPage)).not.toBe(centerBefore);
    const centerAfterSearch = await mapCameraCenter(desktopPage);

    await rows.nth(1).click();
    await expect(rows.nth(1)).toHaveAttribute('aria-current', 'true');
    await expect.poll(() => mapCameraCenter(desktopPage)).not.toBe(centerAfterSearch);

    const centerAfterClick = await mapCameraCenter(desktopPage);
    expect(centerAfterClick).not.toBe(centerAfterSearch);
  });

  test('arrow keys move the WebGL map camera when only the map pane is visible (map-only, AA dropdown)', async ({
    desktopPage,
    applyScenario,
  }) => {
    test.setTimeout(60_000);
    await openPuc19(desktopPage, applyScenario);
    await showMapOnlyAndWaitForCamera(desktopPage);
    const centerBeforeSearch = await mapCameraCenter(desktopPage);

    await openFindAA(desktopPage, ORI_AND_AMPR_QUERY);
    await expect(resultRows(desktopPage)).toHaveCount(2);
    await expect.poll(() => mapCameraCenter(desktopPage)).not.toBe(centerBeforeSearch);
    const centerAfterSearch = await mapCameraCenter(desktopPage);

    await desktopPage.locator('[aria-label="Search pattern"]').focus();
    await desktopPage.keyboard.press('ArrowDown');
    await expect.poll(() => mapCameraCenter(desktopPage)).not.toBe(centerAfterSearch);

    const centerAfterArrow = await mapCameraCenter(desktopPage);
    expect(centerAfterArrow).not.toBe(centerAfterSearch);
  });

  test('Enter/ArrowDown move the WebGL map camera in nucleotide mode when only the map pane is visible', async ({
    desktopPage,
    applyScenario,
  }) => {
    test.skip(
      true,
      'known issue: intermittent "Execution context was destroyed" during scenario setup on the bundled renderer; suspected: the page-side applyScenarioDev promise never settles and is garbage-collected, which Playwright reports this way'
    );
    test.setTimeout(60_000);
    await openPuc19(desktopPage, applyScenario);
    await showMapOnlyAndWaitForCamera(desktopPage);
    const centerBeforeSearch = await mapCameraCenter(desktopPage);

    await openFindNucleotide(desktopPage, 'ATG');
    await expect.poll(() => mapCameraCenter(desktopPage)).not.toBe(centerBeforeSearch);
    const centerAfterSearch = await mapCameraCenter(desktopPage);

    await desktopPage.locator('[aria-label="Search pattern"]').focus();
    await desktopPage.keyboard.press('Enter');
    await expect.poll(() => mapCameraCenter(desktopPage)).not.toBe(centerAfterSearch);
    const centerAfterEnter = await mapCameraCenter(desktopPage);
    expect(centerAfterEnter).not.toBe(centerAfterSearch);

    await desktopPage.keyboard.press('ArrowDown');
    await expect.poll(() => mapCameraCenter(desktopPage)).not.toBe(centerAfterEnter);
    const centerAfterArrow = await mapCameraCenter(desktopPage);
    expect(centerAfterArrow).not.toBe(centerAfterEnter);
  });

  test('Enter advances and auto-navigates through nucleotide matches', async ({
    desktopPage,
    applyScenario,
  }) => {
    test.setTimeout(60_000);
    await openPuc19(desktopPage, applyScenario);
    await openFindNucleotide(desktopPage, 'ATG');

    const counterBefore = await desktopPage.locator('[aria-live="polite"]').textContent();
    expect(counterBefore).toMatch(/1 of \d+/);
    const centerBefore = await settledViewportCenterBp(desktopPage);

    await desktopPage.locator('[aria-label="Search pattern"]').focus();
    await desktopPage.keyboard.press('Enter');

    await expect(desktopPage.locator('[aria-live="polite"]')).toHaveText(/2 of \d+/);
    const centerAfter = await settledViewportCenterBp(desktopPage, centerBefore);
    expect(centerAfter).not.toBe(centerBefore);
  });

  test('clicking a result row clears a stale prior range selection (no wash bleeds onto the newly selected annotation)', async ({
    desktopPage,
    applyScenario,
  }) => {
    test.setTimeout(60_000);
    await openPuc19(desktopPage, applyScenario);

    await setRawRangeSelection(desktopPage, DOCUMENT_ID, { start: 0, end: 2600 });
    await expect
      .poll(() => getRawSelectionState(desktopPage, DOCUMENT_ID))
      .toMatchObject({
        kind: 'range',
        start: 0,
        end: 2600,
      });

    await openFindAA(desktopPage, ORI_AND_AMPR_QUERY);
    const rows = resultRows(desktopPage);
    await expect(rows).toHaveCount(2);

    await rows.nth(1).click();

    await expect
      .poll(() => getRawSelectionState(desktopPage, DOCUMENT_ID).then((s) => s?.kind))
      .toBe('none');

    await expect
      .poll(() => getRawSelectedAnnotation(desktopPage, DOCUMENT_ID))
      .toMatchObject({
        type: 'CDS',
        name: 'AmpR',
        start: 1626,
        end: 2486,
        direction: -1,
      });
  });

  test('ArrowDown also advances and auto-navigates in nucleotide mode', async ({
    desktopPage,
    applyScenario,
  }) => {
    test.setTimeout(60_000);
    await openPuc19(desktopPage, applyScenario);
    await openFindNucleotide(desktopPage, 'ATG');

    const centerBefore = await settledViewportCenterBp(desktopPage);
    expect(centerBefore).not.toBeNull();

    await desktopPage.locator('[aria-label="Search pattern"]').focus();
    await desktopPage.keyboard.press('ArrowDown');

    await expect(desktopPage.locator('[aria-live="polite"]')).toHaveText(/2 of \d+/);
    const centerAfter = await settledViewportCenterBp(desktopPage, centerBefore);
    expect(centerAfter).not.toBe(centerBefore);
  });
});
