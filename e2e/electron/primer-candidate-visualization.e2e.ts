// @electron-lane linux
import {
  test as base,
  expect,
  _electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
} from './fixtures/webgl-electron';
import { resolveMigratedFixtureSequence } from './helpers/workspace-file-tree-readiness';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const test = base.extend<{
  workspace: TestWorkspace;
  electronApp: ElectronApplication;
  page: Page;
}>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({
      name: 'e2e-791-candidate-viz',
      fixture: 'linearSfgfpCds',
    });
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
  electronApp: async ({ workspace }, use, testInfo) => {
    const userData = createWebGLUserData(
      `electron-userdata-e2e-791-candidate-viz-${process.pid}-${testInfo.workerIndex}`
    );
    let app: ElectronApplication | null = null;
    try {
      app = await _electron.launch({
        args: [
          ELECTRON_MAIN,
          '--e2e',
          `--workspace=${workspace.dir}`,
          `--user-data-dir=${userData}`,
          ...(process.env.CI ? ['--no-sandbox'] : []),
        ],
        env: createWebGLElectronEnv(),
        timeout: 30_000,
      });
      await use(app);
    } finally {
      await cleanupWebGLElectron(app, userData);
    }
  },
  page: async ({ electronApp }, use) => {
    const page = await electronApp.firstWindow();
    await prepareWebGLPage(page);
    await use(page);
  },
});

/* eslint-disable @typescript-eslint/no-explicit-any */

async function openFixture(page: Page, workspace: TestWorkspace): Promise<void> {
  await page.waitForFunction(
    () =>
      !!(window as unknown as DesktopTestWindow).__test?.openSequenceTab &&
      !!(window as unknown as DesktopTestWindow).__test?.mountFolderInPlace,
    null,
    { timeout: 30_000 }
  );
  await page.evaluate(() => {
    (window as unknown as DesktopTestWindow).__webglExposeForTests = true;
  });
  await page.evaluate(async (root) => {
    await (window as unknown as DesktopTestWindow).__test.mountFolderInPlace(root);
    await (window as unknown as DesktopTestWindow).__test.waitForWorkspaceReconcileIdle(root);
  }, workspace.dir);
  await page.evaluate(
    async (path) => {
      await (window as unknown as DesktopTestWindow).__test.openSequenceTab(path);
    },
    resolveMigratedFixtureSequence(workspace.dir, workspace.gbFile)
  );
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
  await page.getByTestId('sequence-wrap-mode').waitFor({ state: 'visible' });
  await expect(page.getByTestId('sequence-canvas-interactive')).toBeVisible({ timeout: 15_000 });
}

async function seedBindingPrimers(page: Page, count: number): Promise<number> {
  return page.evaluate(async (n) => {
    const test = (window as unknown as DesktopTestWindow).__test;
    const path = Object.keys(test.getSequenceStore().sequences)[0];
    const seq = test.getSequenceStore().sequences[path].sequence.toUpperCase();
    const gc = (s: string) => [...s].filter((c) => c === 'G' || c === 'C').length;
    const picked: string[] = [];
    let seeded = 0;
    for (let p = 50; p + 22 < seq.length && seeded < n; p += 37) {
      const k = seq.slice(p, p + 22);
      const g = gc(k);
      if (g >= 9 && g <= 14 && !picked.includes(k)) {
        picked.push(k);
        await test.seedLibraryPrimer({ name: `seed_${seeded + 1}`, sequence: k });
        seeded++;
      }
    }
    return seeded;
  }, count);
}

async function candidateCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const dbg = (window as unknown as DesktopTestWindow).__sequencePrimerDebug ?? {};
    const path = Object.keys(dbg)[0];
    return path ? (dbg[path]?.candidatePrimerDisplayCount ?? 0) : 0;
  });
}

async function openAttachPrimersMenu(page: Page): Promise<void> {
  const positions = [
    { x: 120, y: 60 },
    { x: 200, y: 60 },
    { x: 300, y: 60 },
    { x: 120, y: 50 },
  ];
  const canvas = page.getByTestId('sequence-canvas-interactive');
  for (const position of positions) {
    await canvas.click({ button: 'right', position, force: true });
    await page
      .waitForFunction(
        () =>
          Array.from(document.querySelectorAll('div')).some((el) => {
            const s = getComputedStyle(el);
            return (
              s.position === 'fixed' &&
              s.zIndex === '10000' &&
              el.querySelectorAll('button').length > 0
            );
          }),
        undefined,
        { timeout: 500 }
      )
      .catch(() => undefined);
    const found = await page.evaluate(() => {
      const menus = Array.from(document.querySelectorAll('div')).filter((el) => {
        const s = getComputedStyle(el);
        return s.position === 'fixed' && s.zIndex === '10000';
      });
      return menus.some((m) =>
        Array.from(m.querySelectorAll('button')).some((b) =>
          (b.textContent ?? '').trim().startsWith('Attach Primers')
        )
      );
    });
    if (found) return;
    await page.keyboard.press('Escape').catch(() => undefined);
  }
  throw new Error('Attach Primers menu item not found');
}

async function clickAttachPrimers(page: Page): Promise<void> {
  const handle = await page.evaluateHandle(() => {
    const menus = Array.from(document.querySelectorAll('div')).filter((el) => {
      const s = getComputedStyle(el);
      return s.position === 'fixed' && s.zIndex === '10000';
    });
    for (const menu of menus) {
      for (const b of Array.from(menu.querySelectorAll('button'))) {
        if ((b.textContent ?? '').trim().startsWith('Attach Primers')) return b;
      }
    }
    return null;
  });
  const el = handle.asElement();
  if (!el) throw new Error('Attach Primers item not found');
  await el.dispatchEvent('mousedown');
}

test.describe('primer candidate visualizations lifecycle', () => {
  test('candidates appear on Find, persist on attach, clear on drawer close', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(150_000);
    await openFixture(page, workspace);

    const seeded = await seedBindingPrimers(page, 2);
    expect(seeded).toBe(2);

    expect(await candidateCount(page)).toBe(0);

    await page.keyboard.press('Escape').catch(() => undefined);
    await openAttachPrimersMenu(page);
    await clickAttachPrimers(page);
    await expect(page.getByTestId('primer-search-panel')).toBeVisible({ timeout: 10_000 });

    await expect
      .poll(
        async () => {
          if ((await candidateCount(page)) < 2) {
            const findBtn = page.getByTestId('primer-search-button');
            if (await findBtn.isVisible().catch(() => false)) {
              await findBtn.click().catch(() => undefined);
            }
          }
          return candidateCount(page);
        },
        { timeout: 60_000, intervals: [1500] }
      )
      .toBeGreaterThanOrEqual(2);

    const attachBtn = page.locator('[data-testid^="search-attach-"]').first();
    await expect(attachBtn).toBeVisible({ timeout: 10_000 });
    await attachBtn.click();
    await expect.poll(() => candidateCount(page), { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
    // window: candidates must survive delayed attach cleanup.
    await page.waitForTimeout(500);
    expect(await candidateCount(page)).toBeGreaterThanOrEqual(1);

    await page.getByTestId('toolbar-primers').click();
    await expect(page.getByTestId('primers-drawer')).toHaveCount(0, { timeout: 10_000 });
    await expect.poll(() => candidateCount(page), { timeout: 10_000 }).toBe(0);
  });
});
