// @electron-lane linux
import type { RendererTestWindow } from '../../apps/desktop/src/test/renderer-test-bridge';
import {
  test as base,
  expect,
  _electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { copyFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { createTestWorkspace, fixturePath, type TestWorkspace } from './fixtures/git-workspace';
import { mountRendererWorkspace } from './helpers/renderer-workspace-mount';
import { resolveMigratedFixtureSequence } from './helpers/workspace-file-tree-readiness';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
} from './fixtures/webgl-electron';

const LINEAR_FIXTURE = process.env.WAYPOINT_LINEAR_FIXTURE_PATH ?? fixturePath('linearReference');

const test = base.extend<{
  workspace: TestWorkspace;
  electronApp: ElectronApplication;
  page: Page;
  linearFixture: string;
}>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'sync-lock-linear', empty: true });
    copyFileSync(LINEAR_FIXTURE, join(workspace.dir, basename(LINEAR_FIXTURE)));
    workspace.git('add .');
    workspace.git('commit -m "Add linear fixture"');
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
  electronApp: async ({ workspace }, use, testInfo) => {
    const userData = createWebGLUserData(
      `electron-userdata-sync-lock-${process.pid}-${testInfo.workerIndex}`
    );
    let app: ElectronApplication | null = null;
    try {
      app = await _electron.launch({
        args: [
          ELECTRON_MAIN,
          '--e2e',
          `--user-data-dir=${userData}`,
          `--workspace=${workspace.dir}`,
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
  linearFixture: async ({ page, workspace }, use) => {
    await mountRendererWorkspace(page, workspace.dir);
    await page.evaluate(
      (root) =>
        (
          window as unknown as {
            __test: { waitForWorkspaceReconcileIdle: (path: string) => Promise<void> };
          }
        ).__test.waitForWorkspaceReconcileIdle(root),
      workspace.dir
    );
    const source = join(workspace.dir, basename(LINEAR_FIXTURE));
    const published = () => resolveMigratedFixtureSequence(workspace.dir, source);
    await expect.poll(published).not.toBe(source);
    await use(published());
  },
});

async function openLinear(page: Page, linearFixture: string): Promise<{ seqLen: number }> {
  await page.waitForFunction(
    () => !!(window as unknown as RendererTestWindow).__test?.openSequenceTab,
    null,
    { timeout: 30_000 }
  );
  await page.evaluate(() => {
    (window as unknown as { __webglExposeForTests?: boolean }).__webglExposeForTests = true;
  });
  await page.evaluate(async (p) => {
    await (
      window as unknown as { __test: { openSequenceTab: (path: string) => Promise<void> } }
    ).__test.openSequenceTab(p);
  }, linearFixture);
  await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
    timeout: 60_000,
  });
  await expect(page.locator('[data-testid="sequence-scroll-container"]')).toBeVisible({
    timeout: 30_000,
  });
  await page.waitForFunction(
    () => (window as unknown as { __webglReady?: boolean }).__webglReady === true,
    null,
    { timeout: 90_000 }
  );
  await page.waitForFunction(
    () => {
      const w = window as unknown as {
        __webglState?: { width: number; zoom: number };
      };
      const s = w.__webglState;
      const scrollContainer = document.querySelector(
        '[data-testid="sequence-scroll-container"]'
      ) as HTMLElement | null;
      return (
        !!s && s.width > 0 && s.zoom > 0 && !!scrollContainer && scrollContainer.clientHeight > 0
      );
    },
    null,
    { timeout: 30_000 }
  );
  await page.waitForFunction(
    () =>
      typeof (
        window as unknown as {
          __test?: { workspaceViewer?: { scrollToBp?: (bp: number) => void } };
        }
      ).__test?.workspaceViewer?.scrollToBp === 'function',
    null,
    { timeout: 30_000 }
  );
  return await page.evaluate(() => {
    const w = window as unknown as { __webglGenome?: { length: number } };
    return { seqLen: w.__webglGenome?.length ?? 0 };
  });
}

async function setSyncLock(page: Page, on: boolean) {
  const toggle = page.getByTestId('webgl-sync-lock-toggle');
  await expect(toggle).toBeVisible();
  const pressed = (await toggle.getAttribute('aria-pressed')) === 'true';
  if (pressed !== on) await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', on ? 'true' : 'false');
}

test.describe('sync-lock — bidirectional binding between WebGL and canvas', () => {
  test('canvas scroll → WebGL camera follows (sync-lock on)', async ({ page, linearFixture }) => {
    test.setTimeout(120_000);
    const { seqLen } = await openLinear(page, linearFixture);
    expect(seqLen).toBeGreaterThan(1000);

    await setSyncLock(page, true);

    const before = await page.evaluate(() => {
      const w = window as unknown as { __webglState?: { viewOffset: number; zoom: number } };
      return { viewOffset: w.__webglState?.viewOffset ?? null, zoom: w.__webglState?.zoom ?? null };
    });

    await page.evaluate((bp) => {
      const w = window as unknown as {
        __test: { workspaceViewer: { scrollToBp: (bp: number) => void } };
      };
      w.__test.workspaceViewer.scrollToBp(bp);
    }, seqLen);
    await page.waitForFunction(
      (initial) => {
        const w = window as unknown as { __webglState?: { viewOffset: number } };
        const v = w.__webglState?.viewOffset ?? 0;
        return Math.abs(v - initial) > 0.1;
      },
      before.viewOffset ?? 0,
      { timeout: 5000 }
    );

    const after = await page.evaluate(() => {
      const w = window as unknown as { __webglState?: { viewOffset: number; zoom: number } };
      return { viewOffset: w.__webglState?.viewOffset ?? null, zoom: w.__webglState?.zoom ?? null };
    });
    console.log('[sync-lock] canvas→WebGL: before/after', JSON.stringify({ before, after }));

    expect(
      after.viewOffset,
      `WebGL camera viewOffset must follow the canvas scroll. ` +
        `before=${before.viewOffset}, after=${after.viewOffset}. ` +
        `If the change is < 0.1, sync-lock is broken — the canvas → WebGL ` +
        `setViewCenter call did not propagate. Check shouldSyncViewportCenterToWebGL ` +
        `and the minimapRef.setViewCenter wiring.`
    ).not.toBeNull();
    expect(Math.abs((after.viewOffset ?? 0) - (before.viewOffset ?? 0))).toBeGreaterThan(0.1);
  });

  test('WebGL pan → canvas scrolls to follow', async ({ page, linearFixture }) => {
    test.setTimeout(120_000);
    await openLinear(page, linearFixture);

    await setSyncLock(page, true);

    const beforeScrollTop = await page.evaluate(() => {
      const el = document.querySelector(
        '[data-testid="sequence-scroll-container"]'
      ) as HTMLElement | null;
      return el?.scrollTop ?? null;
    });

    await page.evaluate(() => {
      const w = window as unknown as {
        __webglState?: { viewOffset: number; zoom: number };
        __webglFireCameraChange?: (reason: 'scroll' | 'zoom') => void;
        __webglSetZoom?: (z: number) => void;
      };
      w.__webglSetZoom?.(1);
      if (w.__webglState) w.__webglState.viewOffset = 0.5;
      if (!w.__webglFireCameraChange) {
        throw new Error(
          '__webglFireCameraChange test bridge missing — interaction-adapter not exposing hooks'
        );
      }
      w.__webglFireCameraChange('scroll');
    });
    await expect
      .poll(
        async () => {
          const after = await page.evaluate(() => {
            const el = document.querySelector(
              '[data-testid="sequence-scroll-container"]'
            ) as HTMLElement | null;
            const w = window as unknown as { __webglState?: { viewOffset: number } };
            return {
              scrollTop: el?.scrollTop ?? null,
              viewOffset: w.__webglState?.viewOffset ?? null,
            };
          });
          if ((after.viewOffset ?? 0) <= 0.05) return `viewOffset=${after.viewOffset}`;
          const drift = (after.scrollTop ?? 0) - (beforeScrollTop ?? 0);
          return drift > 500 ? 'ok' : `scrollDrift=${drift}`;
        },
        { timeout: 10_000 }
      )
      .toBe('ok');
  });

  test('sync-lock OFF — WebGL pan does NOT scroll the canvas', async ({ page, linearFixture }) => {
    test.setTimeout(120_000);
    await openLinear(page, linearFixture);

    await setSyncLock(page, false);

    const beforeScrollTop = await page.evaluate(() => {
      const el = document.querySelector(
        '[data-testid="sequence-scroll-container"]'
      ) as HTMLElement | null;
      return el?.scrollTop ?? null;
    });

    await page.evaluate(() => {
      const w = window as unknown as {
        __webglState?: { viewOffset: number; zoom: number };
        __webglFireCameraChange?: (reason: 'scroll' | 'zoom') => void;
        __webglSetZoom?: (z: number) => void;
      };
      w.__webglSetZoom?.(1);
      if (w.__webglState) w.__webglState.viewOffset = 0.5;
      w.__webglFireCameraChange?.('scroll');
    });
    // window: canvas must stay put with sync-lock OFF. Polling
    await page.waitForTimeout(500);

    const after = await page.evaluate(() => {
      const el = document.querySelector(
        '[data-testid="sequence-scroll-container"]'
      ) as HTMLElement | null;
      const w = window as unknown as { __webglState?: { viewOffset: number } };
      return {
        scrollTop: el?.scrollTop ?? null,
        viewOffset: w.__webglState?.viewOffset ?? null,
      };
    });

    expect(
      after.viewOffset,
      'wheel must still pan the WebGL camera regardless of sync-lock'
    ).toBeGreaterThan(0.05);
    expect(
      Math.abs((after.scrollTop ?? 0) - (beforeScrollTop ?? 0)),
      `with sync-lock OFF, canvas scrollTop must NOT follow WebGL. ` +
        `before=${beforeScrollTop}, after=${after.scrollTop}. ` +
        `Drift > 50 px means shouldSyncCanvasCenterFromWebGL fired when it shouldn't have.`
    ).toBeLessThanOrEqual(50);
  });
});
