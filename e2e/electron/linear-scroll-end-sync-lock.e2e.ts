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
import { waitForPaintFlush } from '../helpers/wait-for-settled';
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
    const workspace = createTestWorkspace({ name: 'linear-end-center', empty: true });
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
      `electron-userdata-linear-end-center-${process.pid}-${testInfo.workerIndex}`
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

test.describe('linear sequence — last bp must be reachable at viewport center', () => {
  test('2D viewer: scrollToBiologicalPosition(genomeLength) lands the last bp at viewport center, not at the bottom edge', async ({
    page,
    linearFixture,
  }) => {
    test.setTimeout(120_000);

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
      () =>
        typeof (
          window as unknown as {
            __test?: { workspaceViewer?: { scrollToBp?: (bp: number) => void } };
          }
        ).__test?.workspaceViewer?.scrollToBp === 'function',
      null,
      { timeout: 30_000 }
    );

    const meta = await page.evaluate(() => {
      const w = window as unknown as {
        __test: {
          workspaceViewer: { getSequenceLength: () => number; getCircular: () => boolean };
        };
      };
      return {
        seqLen: w.__test.workspaceViewer.getSequenceLength(),
        circular: w.__test.workspaceViewer.getCircular(),
      };
    });
    expect(
      meta.circular,
      'fixture must be linear — otherwise the bug surface under test is not exercised'
    ).toBe(false);
    expect(meta.seqLen).toBeGreaterThan(1000);

    const lastBp = meta.seqLen;
    const scrollToEnd = async () =>
      page.evaluate((bp) => {
        const w = window as unknown as {
          __test: { workspaceViewer: { scrollToBp: (bp: number) => void } };
        };
        w.__test.workspaceViewer.scrollToBp(bp);
      }, lastBp);

    await scrollToEnd();
    await waitForPaintFlush(page, 2);
    await scrollToEnd();
    // window: layout must finish growing after the second scroll-to-end.
    await page.waitForTimeout(400);

    const result = await page.evaluate(() => {
      const el = document.querySelector(
        '[data-testid="sequence-scroll-container"]'
      ) as HTMLElement | null;
      const headroom = document.querySelector(
        '[data-testid="sequence-scroll-end-headroom"]'
      ) as HTMLElement | null;
      const attrNum = (el: HTMLElement | null, name: string): number | null =>
        el ? Number(el.getAttribute(name)) : null;
      return {
        scrollTop: el?.scrollTop ?? null,
        scrollHeight: el?.scrollHeight ?? null,
        clientHeight: el?.clientHeight ?? null,
        maxScrollTop: el ? el.scrollHeight - el.clientHeight : null,
        headroomExists: !!headroom,
        headroomHeight: headroom?.offsetHeight ?? null,
        headroomTop: headroom?.offsetTop ?? null,
        lastRowHeightAttr: attrNum(headroom, 'data-last-row-height-px'),
        lastRowTopAttr: attrNum(headroom, 'data-last-row-top-y'),
        layoutTotalHeightAttr: attrNum(headroom, 'data-layout-total-height'),
        viewportHeightAttr: attrNum(headroom, 'data-viewport-height'),
      };
    });
    console.log('[probe] result:', JSON.stringify(result, null, 2));

    expect(
      result.headroomExists,
      'sequence-scroll-end-headroom spacer must be in the DOM for linear sequences. ' +
        'Pre-fix this element does not exist; the canvas content ends exactly at the ' +
        'last row, so scrollTop maxes out with the last bp at the BOTTOM of the viewport ' +
        'instead of the center.'
    ).toBe(true);

    const lastRowH = result.lastRowHeightAttr ?? 0;
    expect(lastRowH, 'data-last-row-height-px must report a positive number').toBeGreaterThan(0);

    const lastRowTop = result.lastRowTopAttr ?? 0;
    expect(lastRowTop, 'data-last-row-top-y must report a positive number').toBeGreaterThan(0);
    const lastRowCenter = lastRowTop + lastRowH / 2;
    const visualCenterY = result.scrollTop! + result.clientHeight! / 2;
    expect(
      Math.abs(visualCenterY - lastRowCenter),
      `at max scroll, visual viewport center (Y=${visualCenterY}) must equal the last ` +
        `row's CENTER (Y=${lastRowCenter}, lastRowTop=${lastRowTop}, lastRowHeight=${lastRowH}). ` +
        `Above-center means the row is below the screen center (still buggy); ` +
        `below-center means the row is above the screen center ` +
        `(the user's "off the top of the screen" complaint).`
    ).toBeLessThanOrEqual(2);

    const resized = await page.evaluate((bp) => {
      const el = document.querySelector('[data-testid="sequence-scroll-container"]') as HTMLElement;
      const viewer = el.parentElement!;
      const beforeHeight = el.clientHeight;
      viewer.style.height = `${beforeHeight + 29}px`;
      const w = window as unknown as {
        __test: { workspaceViewer: { scrollToBp: (bp: number) => void } };
      };
      w.__test.workspaceViewer.scrollToBp(bp);
      const headroom = document.querySelector('[data-testid="sequence-scroll-end-headroom"]')!;
      const lastRowCenter =
        Number(headroom.getAttribute('data-last-row-top-y')) +
        Number(headroom.getAttribute('data-last-row-height-px')) / 2;
      return {
        beforeHeight,
        actualHeight: el.clientHeight,
        headroomHeight: (headroom as HTMLElement).offsetHeight,
        centerError: Math.abs(el.scrollTop + el.clientHeight / 2 - lastRowCenter),
      };
    }, lastBp);
    console.log('[probe] before resize observer:', JSON.stringify(resized));
    expect(resized.actualHeight - resized.beforeHeight).toBe(29);
    expect(
      resized.centerError,
      'last row must stay centerable before the resize observer catches up'
    ).toBeLessThanOrEqual(2);
  });
});
