// @electron-lane linux
import { test, expect } from './helpers/windows-titlebar-fixtures';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

test.describe('Windows consolidated titlebar', () => {
  test.skip(process.platform !== 'win32', 'Windows native titlebar behavior');

  test('opens all five native menus and keeps Settings and keyboard access', async ({
    titlebarPage: page,
    titlebarApp: electronApp,
  }) => {
    test.setTimeout(120_000);
    const menus = page.getByRole('menubar', { name: 'Application menu' });
    await expect(menus.getByRole('menuitem')).toHaveText([
      'File',
      'Edit',
      'View',
      'Help',
      'Options',
    ]);
    expect(
      await electronApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].isMenuBarVisible()
      )
    ).toBe(false);
    await electronApp.evaluate(({ Menu }) => {
      const state = globalThis as unknown as { __titleBarShown: string[] };
      state.__titleBarShown = [];
      const applicationMenu = Menu.getApplicationMenu();
      if (!applicationMenu) throw new Error('Application menu missing');
      for (const item of applicationMenu.items) {
        item.submenu?.on('menu-will-show', () => state.__titleBarShown.push(item.label));
      }
    });
    for (const id of ['File', 'Edit', 'View', 'Help', 'Options']) {
      await menus.getByRole('menuitem', { name: id, exact: true }).click();
      await expect
        .poll(() =>
          electronApp.evaluate(() =>
            (globalThis as unknown as { __titleBarShown: string[] }).__titleBarShown.at(-1)
          )
        )
        .toBe(id);
      await electronApp.evaluate(({ Menu, BrowserWindow }, label) => {
        const submenu = Menu.getApplicationMenu()?.getMenuItemById(`titlebar-${label}`)?.submenu;
        if (!submenu) throw new Error(`Native ${label} menu missing`);
        if (label === 'Options') {
          submenu.items[0].click();
        }
        submenu.closePopup(BrowserWindow.getAllWindows()[0]);
      }, id);
    }
    await expect(page.getByTestId('settings-panel')).toBeVisible();
    await page.keyboard.press('Alt');
    await expect(menus.getByRole('menuitem', { name: 'File', exact: true })).toBeFocused();
    await page.keyboard.press('ArrowRight');
    await expect(menus.getByRole('menuitem', { name: 'Edit', exact: true })).toBeFocused();
    expect(
      await electronApp.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()[0].isMenuBarVisible()
      )
    ).toBe(false);
    const windowCommands = await electronApp.evaluate(({ Menu }) => {
      const submenu = Menu.getApplicationMenu()?.getMenuItemById('titlebar-View')?.submenu;
      if (!submenu) throw new Error('Native View menu missing');
      return submenu.items.map((item) => item.label);
    });
    expect(windowCommands).toEqual(
      expect.arrayContaining(['Close Tab', 'Reopen Closed Tab', 'Close Window'])
    );
  });

  test('keeps actions and native controls in one usable row across themes and sizes', async ({
    titlebarPage: page,
    titlebarApp: electronApp,
  }) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const header = page.getByTestId('application-top-bar');
    await expect(header).toBeVisible();
    await expect(header.getByLabel('DNAForge', { exact: true })).toHaveCount(0);
    await expect(header.getByRole('button', { name: 'Share', exact: true })).toHaveCount(0);
    for (const action of [header.getByRole('button', { name: 'Send feedback' })]) {
      const style = await action.evaluate((button) => ({
        height: button.getBoundingClientRect().height,
        fontWeight: getComputedStyle(button).fontWeight,
        border: getComputedStyle(button).borderTopWidth,
        shadow: getComputedStyle(button).boxShadow,
      }));
      expect(style).toEqual({ height: 24, fontWeight: '400', border: '0px', shadow: 'none' });
    }
    await expect(header.getByTestId('ai-tools-button')).toHaveCount(0);
    const aiTools = page.getByTestId('activity-bar').getByTestId('ai-tools-button');
    await expect(aiTools).toBeVisible();
    await aiTools.click();
    await expect(page.getByTestId('chat-composer').last()).toBeVisible();
    await header.getByRole('button', { name: 'Send feedback' }).click();
    const draft = page.getByPlaceholder('Tell us what you think, or report a bug...');
    await expect(draft).toBeFocused();
    await draft.fill('Native menu focus fixture');
    await header.getByRole('menuitem', { name: 'Edit', exact: true }).click();
    await expect(draft).toBeFocused();
    await electronApp.evaluate(({ Menu, BrowserWindow }) => {
      Menu.getApplicationMenu()
        ?.getMenuItemById('titlebar-Edit')
        ?.submenu?.closePopup(BrowserWindow.getAllWindows()[0]);
    });
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await header.getByRole('button', { name: 'Switch to dark mode' }).click();
    await expect(page.locator('html')).toHaveClass(/dark/);
    for (const { width, zoom } of [800, 1200].flatMap((width) =>
      [1, 1.25, 2].map((zoom) => ({ width, zoom }))
    )) {
      await page.evaluate(async (factor) => window.electronAPI.window.setZoomLevel(factor), zoom);
      await electronApp.evaluate(
        ({ BrowserWindow }, w) => BrowserWindow.getAllWindows()[0].setSize(w, 800),
        width
      );
      const contentWidth = await electronApp.evaluate(
        ({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].getContentSize()[0]
      );
      await expect
        .poll(() => page.evaluate((factor) => Math.round(window.innerWidth * factor), zoom))
        .toBe(contentWidth);
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (
                navigator as unknown as {
                  windowControlsOverlay: { getTitlebarAreaRect(): DOMRect };
                }
              ).windowControlsOverlay.getTitlebarAreaRect().height
          )
        )
        .toBe(32);
      const geometry = await page.evaluate(() => {
        const overlay = (
          navigator as unknown as {
            windowControlsOverlay: { visible: boolean; getTitlebarAreaRect(): DOMRect };
          }
        ).windowControlsOverlay;
        const rect = overlay.getTitlebarAreaRect();
        const barElement = document.querySelector('[data-testid="application-top-bar"]');
        const controlsElement = document.querySelector('[data-testid="appbar-right-controls"]');
        if (!barElement || !controlsElement) throw new Error('Titlebar controls missing');
        const bar = barElement.getBoundingClientRect();
        const controls = controlsElement.getBoundingClientRect();
        return {
          visible: overlay.visible,
          top: bar.top,
          height: bar.height,
          nativeHeight: rect.height,
          controlsRight: controls.right,
          safeRight: rect.right,
        };
      });
      expect(geometry.visible).toBe(true);
      expect(geometry.top).toBe(0);
      expect(geometry.height).toBe(32);
      expect(geometry.nativeHeight).toBe(geometry.height);
      expect(geometry.controlsRight).toBeLessThanOrEqual(geometry.safeRight);
    }
    await page.evaluate(async () => window.electronAPI.window.setZoomLevel(1));
    await electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].maximize());
    await expect
      .poll(() =>
        electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximized())
      )
      .toBe(true);
    await expect(header.getByRole('menuitem', { name: 'Options' })).toBeVisible();
    await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].unmaximize()
    );
    await expect
      .poll(() =>
        electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isMaximized())
      )
      .toBe(false);
    await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setFullScreen(true)
    );
    await expect
      .poll(() =>
        electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen())
      )
      .toBe(true);
    await expect(header).toBeVisible();
    await expect(header.getByRole('menuitem', { name: 'File', exact: true })).toBeVisible();
    await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()[0].setFullScreen(false)
    );
    await expect
      .poll(() =>
        electronApp.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isFullScreen())
      )
      .toBe(false);
    await header.getByRole('button', { name: 'Switch to light mode' }).click();
    await expect(page.locator('html')).not.toHaveClass(/dark/);
    expect(errors).toEqual([]);

    const captureDirectory = process.env.DNAFORGE_TITLEBAR_CAPTURE_DIR;
    if (captureDirectory) {
      mkdirSync(captureDirectory, { recursive: true });
      await page.screenshot({ path: join(captureDirectory, 'windows-titlebar-renderer.png') });
    }
  });

  test('a second press closes each native dropdown and a fresh press reopens it', async ({
    titlebarPage: page,
    titlebarApp: electronApp,
  }) => {
    await electronApp.evaluate(({ Menu }) => {
      const state = globalThis as unknown as {
        __titleBarCounts: Record<string, { shown: number; closed: number }>;
      };
      state.__titleBarCounts = {};
      const applicationMenu = Menu.getApplicationMenu();
      if (!applicationMenu) throw new Error('Application menu missing');
      for (const item of applicationMenu.items) {
        state.__titleBarCounts[item.label] = { shown: 0, closed: 0 };
        item.submenu?.on('menu-will-show', () => state.__titleBarCounts[item.label].shown++);
        item.submenu?.on('menu-will-close', () => state.__titleBarCounts[item.label].closed++);
      }
    });
    const counts = (id: string) =>
      electronApp.evaluate(
        (_, label) =>
          (
            globalThis as unknown as {
              __titleBarCounts: Record<string, { shown: number; closed: number }>;
            }
          ).__titleBarCounts[label],
        id
      );
    for (const id of ['File', 'Edit', 'View', 'Help', 'Options']) {
      const button = page.getByRole('menuitem', { name: id, exact: true });
      await button.click();
      await expect(button).toHaveAttribute('aria-expanded', 'true');
      await expect.poll(() => counts(id)).toEqual({ shown: 1, closed: 0 });
      await button.click();
      await expect(button).toHaveAttribute('aria-expanded', 'false');
      await expect.poll(() => counts(id)).toEqual({ shown: 1, closed: 1 });
      await button.click();
      await expect(button).toHaveAttribute('aria-expanded', 'true');
      await expect.poll(() => counts(id)).toEqual({ shown: 2, closed: 1 });
      await electronApp.evaluate(({ Menu, BrowserWindow }, label) => {
        Menu.getApplicationMenu()
          ?.getMenuItemById(`titlebar-${label}`)
          ?.submenu?.closePopup(BrowserWindow.getAllWindows()[0]);
      }, id);
      await expect(button).toHaveAttribute('aria-expanded', 'false');
    }
  });
});

test('preserves native menus and chrome when Windows-only window operations run on other platforms', async ({
  titlebarPage: page,
  titlebarApp: electronApp,
}) => {
  test.skip(process.platform === 'win32', 'The Windows scenarios exercise its native overlay');
  const nativeState = () =>
    electronApp.evaluate(({ BrowserWindow, Menu }) => ({
      labels: Menu.getApplicationMenu()?.items.map((item) => item.label),
      menuVisible: BrowserWindow.getAllWindows()[0].isMenuBarVisible(),
    }));
  const before = await nativeState();
  expect(before.labels).toEqual(expect.arrayContaining(['File', 'Edit', 'View', 'Help']));
  await expect(page.getByRole('menubar', { name: 'Application menu' })).toHaveCount(0);
  await expect(
    page.getByTestId('application-top-bar').getByLabel('DNAForge', { exact: true })
  ).toBeVisible();
  const zoom = await electronApp.evaluate(({ BrowserWindow }) =>
    BrowserWindow.getAllWindows()[0].webContents.getZoomFactor()
  );
  await page.evaluate(async (originalZoom) => {
    await window.electronAPI.window.setTitleBarTheme(true);
    await window.electronAPI.window.showMenu('File', { x: 0, y: 32 });
    await window.electronAPI.window.setZoomLevel(1.25);
    await window.electronAPI.window.setZoomLevel(originalZoom);
  }, zoom);
  expect(await nativeState()).toEqual(before);
});
