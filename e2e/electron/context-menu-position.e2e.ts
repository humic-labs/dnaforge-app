// @electron-lane linux
import {
  test as base,
  expect,
  _electron,
  type ElectronApplication,
  type Page,
} from '@playwright/test';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { mountWorkspaceSequence } from './helpers/openable-workspace-sequence';
import { waitForCanvasContent, waitForPaintFlush } from '../helpers/wait-for-settled';
import {
  cleanupWebGLElectron,
  createWebGLElectronEnv,
  createWebGLUserData,
  ELECTRON_MAIN,
  prepareWebGLPage,
} from './fixtures/webgl-electron';

const test = base.extend<{
  electronApp: ElectronApplication;
  page: Page;
  workspace: TestWorkspace;
}>({
  // eslint-disable-next-line no-empty-pattern
  electronApp: async ({}, use, testInfo) => {
    const userData = createWebGLUserData(
      `electron-userdata-ctxmenu-pos-${process.pid}-${testInfo.workerIndex}`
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
    }
  },
  page: async ({ electronApp }, use) => {
    const page = await electronApp.firstWindow();
    await prepareWebGLPage(page);
    await use(page);
  }, // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'ctxmenu-pos', fixture: 'smallCircular' });
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

const MENU = '[data-testid="sequence-context-menu"]';
const SCROLL = '[data-testid="sequence-scroll-container"]';

const CONTAINING_BLOCK_PROPS = [
  'contain',
  'transform',
  'translate',
  'rotate',
  'scale',
  'filter',
  'backdropFilter',
  'perspective',
  'willChange',
] as const;

async function openSequence(page: Page, workspace: TestWorkspace): Promise<void> {
  await page.waitForFunction(() => !!(window as never as { __test?: unknown }).__test, null, {
    timeout: 30_000,
  });
  await page.evaluate(() => {
    (window as never as { __skipWelcome?: boolean }).__skipWelcome = true;
  });
  const path = await mountWorkspaceSequence(page, workspace.dir, workspace.gbFile);
  const open = await page.evaluate(async (p) => {
    try {
      await (
        window as never as { __test?: { openSequenceTab?: (x: string) => Promise<void> } }
      ).__test?.openSequenceTab?.(p);
      return { ok: true as const };
    } catch (err: unknown) {
      return { ok: false as const, error: err instanceof Error ? err.message : String(err) };
    }
  }, path);
  if (!open.ok) throw new Error(`openSequenceTab failed: ${open.error}`);
  await expect(page.locator('[data-testid="sequence-viewer-container"]')).toBeVisible({
    timeout: 60_000,
  });
  await waitForCanvasContent(page, { timeout: 15_000 }).catch(() => waitForPaintFlush(page, 2));
}

test.describe('sequence context menu opens at the pointer', () => {
  test('right-click lands the menu at the click point, in every split placement', async ({
    page,
    workspace,
  }) => {
    await openSequence(page, workspace);

    const scroll = page.locator(SCROLL);
    await expect(scroll).toBeVisible({ timeout: 30_000 });

    const placements: Array<'horizontal' | 'vertical' | null> = (await page
      .locator('[data-testid="sequence-map-placement-horizontal"]')
      .count())
      ? ['horizontal', 'vertical']
      : [null];

    for (const axis of placements) {
      if (axis) {
        const btn = page.locator(`[data-testid="sequence-map-placement-${axis}"]`);
        if (await btn.count()) {
          await btn.click();
          await expect(btn)
            .toHaveAttribute('data-active', 'true', { timeout: 3_000 })
            .catch(() => undefined);
          await waitForPaintFlush(page, 3);
        }
      }

      const box = await scroll.boundingBox();
      expect(box, 'sequence scroll container must be measurable').not.toBeNull();
      const clickX = Math.round(box!.x + Math.min(160, box!.width * 0.3));
      const clickY = Math.round(box!.y + Math.min(140, box!.height * 0.3));

      await page.mouse.click(clickX, clickY, { button: 'right' });
      const menu = page.locator(MENU);
      await expect(menu, `menu should open for placement=${axis ?? 'single-pane'}`).toBeVisible({
        timeout: 10_000,
      });

      const rect = await menu.boundingBox();
      expect(rect, 'menu must be measurable').not.toBeNull();

      const dx = rect!.x - clickX;
      const dy = rect!.y - clickY;
      const diag = `placement=${axis ?? 'single-pane'} click=(${clickX},${clickY}) menu=(${Math.round(rect!.x)},${Math.round(rect!.y)}) offset=(${Math.round(dx)},${Math.round(dy)})`;

      expect(
        Math.abs(dx),
        `context menu is horizontally offset from the pointer. ${diag}`
      ).toBeLessThanOrEqual(2);
      expect(
        Math.abs(dy),
        `context menu is vertically offset from the pointer. ${diag}`
      ).toBeLessThanOrEqual(2);

      await page.keyboard.press('Escape');
      await expect(menu).toHaveCount(0, { timeout: 5_000 });
    }
  });

  test('no ancestor of the context menu establishes a fixed-position containing block', async ({
    page,
    workspace,
  }) => {
    await openSequence(page, workspace);
    const scroll = page.locator(SCROLL);
    const box = await scroll.boundingBox();
    await page.mouse.click(Math.round(box!.x + 120), Math.round(box!.y + 120), { button: 'right' });
    await expect(page.locator(MENU)).toBeVisible({ timeout: 10_000 });

    const offenders = await page.evaluate(
      (props) => {
        const menu = document.querySelector('[data-testid="sequence-context-menu"]');
        if (!menu) return [{ tag: 'MISSING-MENU', prop: '', value: '' }];
        const bad: Array<{ tag: string; prop: string; value: string }> = [];
        const willChangeTraps = ['transform', 'filter', 'perspective', 'contain'];
        let el: Element | null = menu.parentElement;
        while (el && el !== document.documentElement) {
          const cs = getComputedStyle(el);
          for (const prop of props) {
            const value = cs[prop as keyof CSSStyleDeclaration] as unknown as string;
            if (!value || value === 'none' || value === 'normal' || value === 'auto') continue;
            if (prop === 'willChange' && !willChangeTraps.some((t) => value.includes(t))) continue;
            const id = `${el.tagName.toLowerCase()}${el.getAttribute('data-testid') ? `[${el.getAttribute('data-testid')}]` : ''}`;
            bad.push({ tag: id, prop, value });
          }
          el = el.parentElement;
        }
        return bad;
      },
      CONTAINING_BLOCK_PROPS as unknown as string[]
    );

    expect(
      offenders,
      'An ancestor of the context menu establishes a containing block for `position: fixed`, ' +
        'so the menu will render offset from the pointer. Portal the menu to <body> instead of ' +
        'removing the ancestor style (the panes need `contain: layout` for resize perf). ' +
        `Offenders: ${JSON.stringify(offenders)}`
    ).toEqual([]);
  });
});
