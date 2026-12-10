// @electron-lane linux
import {
  test as base,
  expect,
  _electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { fixturePath } from './fixtures/git-workspace';
import {
  releaseSequenceFixtureProjects,
  stageSequenceFixtureInProject,
} from './helpers/project-sequence-fixture';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
} from './fixtures/webgl-electron';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const test = base.extend<{ electronApp: ElectronApplication; page: Page }>({
  // eslint-disable-next-line no-empty-pattern
  electronApp: async ({}, use, testInfo) => {
    const userData = createWebGLUserData(
      `electron-userdata-webgl-find-selection-${process.pid}-${testInfo.workerIndex}`
    );
    let app: ElectronApplication | null = null;
    try {
      app = await _electron.launch({
        args: [
          ELECTRON_MAIN,
          '--e2e',
          `--user-data-dir=${userData}`,
          ...(process.env.CI ? ['--no-sandbox'] : []),
        ],
        env: createWebGLElectronEnv(),
        timeout: 30_000,
      });
      await use(app);
    } finally {
      await cleanupWebGLElectron(app, userData);
      releaseSequenceFixtureProjects();
    }
  },
  page: async ({ electronApp }, use) => {
    const page = await electronApp.firstWindow();
    await prepareWebGLPage(page);
    await use(page);
  },
});

async function openSequence(page: Page, filePath: string) {
  await page.waitForFunction(
    () => !!(window as unknown as DesktopTestWindow).__test?.openSequenceTab,
    null,
    {
      timeout: 30_000,
    }
  );
  await page.evaluate(() => {
    (window as unknown as DesktopTestWindow).__webglExposeForTests = true;
  });
  const sequencePath = await stageSequenceFixtureInProject(page, filePath);
  await page.evaluate(async (p) => {
    await (window as unknown as DesktopTestWindow).__test.openSequenceTab(p);
  }, sequencePath);
  await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
    timeout: 60_000,
  });
  await page.waitForFunction(
    () => (window as unknown as DesktopTestWindow).__webglReady === true,
    null,
    {
      timeout: 90_000,
    }
  );
}

async function pressFindAA(page: Page): Promise<void> {
  const sequenceViewer = page.locator('[data-testid="sequence-viewer-container"]').first();
  await expect(sequenceViewer).toBeVisible({ timeout: 60_000 });
  await sequenceViewer.click({ position: { x: 24, y: 24 } });

  const findShell = page.locator('[role="search"][aria-label="Find in sequence"]');
  await dispatchLocalFindShortcut(page);
  await expect(findShell).toBeVisible({ timeout: 10_000 });

  const aaMode = page.getByLabel('Search mode: AA and features');
  if ((await aaMode.count()) === 0) {
    await page.getByLabel('Search mode: DNA bases').click();
  }
  await expect(aaMode).toBeVisible({ timeout: 5_000 });
}

async function dispatchLocalFindShortcut(page: Page): Promise<void> {
  await page.evaluate(() => {
    const platformName =
      (
        navigator as Navigator & {
          userAgentData?: { platform?: string };
        }
      ).userAgentData?.platform ??
      navigator.platform ??
      '';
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

test.describe('Find result annotation selection sync', () => {
  test('clicking a FindBar annotation result selects the same annotation in WebGL', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await openSequence(page, fixturePath('smallCircular'));

    await pressFindAA(page);
    await expect(page.locator('[role="search"][aria-label="Find in sequence"]')).toBeVisible();
    await page.getByLabel('Search pattern').fill('AmpR');

    const result = page
      .locator('[data-testid="findbar-aa-dropdown"] button')
      .filter({ hasText: 'AmpR' })
      .first();
    await expect(result).toBeVisible({ timeout: 5_000 });
    await result.click();

    await page.waitForFunction(
      () => {
        const state = (window as unknown as DesktopTestWindow).__webglState;
        return (state.selectedIds?.size ?? 0) > 0;
      },
      null,
      { timeout: 5_000 }
    );

    const synced = await page.evaluate(() => {
      const w = window as unknown as DesktopTestWindow;
      const state = w.__webglState;
      const genome = w.__webglGenome;
      const selectedIds = Array.from(state.selectedIds ?? []) as number[];
      const selectedFeatures = selectedIds.map((id) =>
        genome.features.find((feature: { id: number }) => feature.id === id)
      );
      return {
        highlightRange: state.highlightRange,
        selectedIds,
        selectedFeatures,
      };
    });

    expect(synced.highlightRange).toBeNull();
    expect(synced.selectedIds.length).toBeGreaterThan(0);
    expect(
      synced.selectedFeatures.some(
        (feature: {
          type: string;
          displayName: string;
          start: number;
          end: number;
          direction: 'forward' | 'reverse' | 'none';
        }) =>
          feature.type === 'CDS' &&
          feature.displayName === 'AmpR' &&
          feature.start === 1625 &&
          feature.end === 2486 &&
          feature.direction === 'reverse'
      )
    ).toBe(true);
  });

  test('ArrowDown in AA FindBar advances the real active result and WebGL range', async ({
    page,
  }) => {
    test.setTimeout(120_000);
    await openSequence(page, fixturePath('smallCircular'));

    await pressFindAA(page);
    const findInput = page.getByLabel('Search pattern');
    await expect(page.locator('[role="search"][aria-label="Find in sequence"]')).toBeVisible();
    await findInput.fill('M13');

    await page.waitForFunction(
      () => {
        const state = (window as unknown as DesktopTestWindow).__webglState;
        return (
          Array.isArray(state?.highlightRange) &&
          state.highlightRange[0] === 378 &&
          state.highlightRange[1] === 394
        );
      },
      null,
      { timeout: 5_000 }
    );

    await findInput.press('ArrowDown');

    await page.waitForFunction(
      () => {
        const state = (window as unknown as DesktopTestWindow).__webglState;
        return (
          Array.isArray(state?.highlightRange) &&
          state.highlightRange[0] === 464 &&
          state.highlightRange[1] === 480 &&
          (state.selectedIds?.size ?? 0) > 0
        );
      },
      null,
      { timeout: 5_000 }
    );

    const advanced = await page.evaluate(() => {
      const w = window as unknown as DesktopTestWindow;
      const state = w.__webglState;
      const genome = w.__webglGenome;
      const selectedIds = Array.from(state.selectedIds ?? []) as number[];
      const selectedFeatures = selectedIds.map((id) =>
        genome.features.find((feature: { id: number }) => feature.id === id)
      );
      return {
        highlightRange: state.highlightRange,
        selectedFeatures,
      };
    });

    expect(advanced.highlightRange).toEqual([464, 480]);
    expect(
      advanced.selectedFeatures.some(
        (feature: {
          type: string;
          displayName: string;
          start: number;
          end: number;
          direction: 'forward' | 'reverse' | 'none';
        }) =>
          feature.type === 'primer_bind' &&
          feature.displayName === 'M13 rev' &&
          feature.start === 464 &&
          feature.end === 481
      )
    ).toBe(true);
  });
});
