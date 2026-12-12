// @electron-lane linux
import type { RendererTestWindow } from '../../apps/desktop/src/test/renderer-test-bridge';
import { test, expect } from './electron-fixtures';
import { join } from 'node:path';
import { closeSync, ftruncateSync, openSync } from 'node:fs';

test.use({ startupMode: 'empty-e2e' });

const HARD_CAP = 256 * 1024 * 1024;
const FIXTURE_SIZE = 300 * 1024 * 1024;

function createSparseFile(path: string, size: number): void {
  const fd = openSync(path, 'w');
  try {
    ftruncateSync(fd, size);
  } finally {
    closeSync(fd);
  }
}

test('persisted oversized tab is deferred on startup', async ({
  electronApp,
  relaunchElectron,
  workspace,
}) => {
  expect(FIXTURE_SIZE).toBeGreaterThan(HARD_CAP);

  const fixturePath = join(workspace.dir, 'oversize.gb');
  createSparseFile(fixturePath, FIXTURE_SIZE);
  const phase1Page = await electronApp.firstWindow();
  await phase1Page.waitForLoadState('domcontentloaded');
  await phase1Page.waitForSelector('body', { timeout: 20_000 });

  await phase1Page.evaluate(
    ({ fixture }) => {
      const state = {
        state: {
          panels: {
            main: {
              id: 'main',
              tabs: [
                {
                  id: 'phase1-tab',
                  type: 'sequence',
                  entityId: fixture,
                  label: fixture.split('/').pop() ?? 'oversize.gb',
                },
              ],
              activeTabId: 'phase1-tab',
            },
          },
          layout: { type: 'panel', panelId: 'main' },
          focusedPanelId: 'main',
        },
        version: 1,
      };
      localStorage.setItem('waypoint-desktop-canvas', JSON.stringify(state));
    },
    { fixture: fixturePath }
  );
  const phase2 = await relaunchElectron(undefined, 'app');
  const phase2Page = await phase2.firstWindow();
  await phase2Page.waitForLoadState('domcontentloaded');

  const pageErrors: string[] = [];
  phase2Page.on('pageerror', (err) => pageErrors.push(err.message));
  phase2Page.on('crash', () => pageErrors.push('renderer crashed'));

  await phase2Page.waitForSelector('[data-testid="files-button"]', {
    timeout: 20_000,
  });

  await phase2Page.waitForFunction(() => {
    const ts = (window as unknown as RendererTestWindow).__test;
    return ts?.getCanvasStore?.()?.oversizeScanComplete === true;
  });

  const targetTabLoadStatus = await phase2Page.evaluate((target) => {
    const ts = (window as unknown as RendererTestWindow).__test;
    const store = ts?.getCanvasStore?.();
    if (!store) return null;
    for (const panel of Object.values(store.panels)) {
      const tab = panel.tabs.find((t) => t.entityId === target);
      if (tab) return tab.loadStatus ?? null;
    }
    return null;
  }, fixturePath);
  expect(targetTabLoadStatus).toBe('deferred-oversized');

  expect(pageErrors).toEqual([]);
});
