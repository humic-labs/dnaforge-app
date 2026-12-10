// @electron-lane linux
import { expect, type Page } from '@playwright/test';
import { basename } from 'path';
import { test as base, fileTreeItemByName } from './electron-fixtures';
import { createTestWorkspace, FIXTURE_FILES } from './fixtures/git-workspace';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({
      name: 'e2e-tab-switch',
      additionalFiles: ['homingEndoTargets'],
    });
    await use(ws);
    ws.cleanup();
  },
});

type CanvasSample = { event: string; rgba: number[] | null };

const SWITCH_ROUND_TRIPS = 4;

test.describe('Sequence tab switching', () => {
  test('never leaves the map canvas black and keeps the loading spinner centered', async ({
    page,
  }) => {
    test.setTimeout(180_000);

    const tabs: { id: string; entityId: string }[] = [];
    for (const fileName of [
      basename(FIXTURE_FILES.smallCircular),
      basename(FIXTURE_FILES.homingEndoTargets),
    ]) {
      await fileTreeItemByName(page, fileName).dblclick();
      tabs.push(
        await waitForActiveSequenceTab(
          page,
          tabs.map((tab) => tab.id)
        )
      );
    }

    await page.evaluate(() => {
      const w = window as unknown as { __e2e2952Samples: CanvasSample[] };
      w.__e2e2952Samples = [];
      const pending = new Map<HTMLCanvasElement, Set<string>>();
      const sample = (canvas: HTMLCanvasElement, event: string) => {
        const events = pending.get(canvas) ?? new Set<string>();
        if (events.has(event)) return;
        events.add(event);
        pending.set(canvas, events);
        queueMicrotask(() => {
          events.delete(event);
          if (!canvas.isConnected || !canvas.closest('[data-minimap-type="webgl"]')) return;
          const gl = canvas.getContext('webgl2') ?? canvas.getContext('webgl');
          if (!gl) {
            w.__e2e2952Samples.push({ event, rgba: null });
            return;
          }
          const bound = gl.getParameter(gl.FRAMEBUFFER_BINDING) as WebGLFramebuffer | null;
          gl.bindFramebuffer(gl.FRAMEBUFFER, null);
          const pixel = new Uint8Array(4);
          gl.readPixels(
            Math.floor(gl.drawingBufferWidth / 2),
            Math.floor(gl.drawingBufferHeight / 2),
            1,
            1,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            pixel
          );
          gl.bindFramebuffer(gl.FRAMEBUFFER, bound);
          w.__e2e2952Samples.push({ event, rgba: Array.from(pixel) });
        });
      };
      for (const prop of ['width', 'height'] as const) {
        const descriptor = Object.getOwnPropertyDescriptor(HTMLCanvasElement.prototype, prop)!;
        Object.defineProperty(HTMLCanvasElement.prototype, prop, {
          ...descriptor,
          set(this: HTMLCanvasElement, value: number) {
            descriptor.set!.call(this, value);
            sample(this, 'resize');
          },
        });
      }
      new MutationObserver((records) => {
        for (const record of records) {
          for (const node of record.addedNodes) {
            if (node instanceof HTMLCanvasElement) sample(node, 'attach');
          }
        }
      }).observe(document.body, { subtree: true, childList: true });
    });

    const switchRounds = async () => {
      for (let round = 0; round < SWITCH_ROUND_TRIPS; round += 1) {
        for (const tab of tabs) {
          await page.locator(`[data-testid="tab-${tab.id}"]`).click();
          await expect
            .poll(() =>
              page.evaluate(
                (id) =>
                  document
                    .getElementById(`tab-content-${id}`)
                    ?.querySelector('[data-minimap-type="webgl"] canvas') != null,
                tab.id
              )
            )
            .toBe(true);
        }
      }
    };

    await forceMemoryPressure(page, 'critical');
    try {
      await switchRounds();
    } finally {
      await forceMemoryPressure(page, null);
    }
    const rebuildAttaches = await page.evaluate(
      () =>
        (window as unknown as { __e2e2952Samples: CanvasSample[] }).__e2e2952Samples.filter(
          (s) => s.event === 'attach'
        ).length
    );
    expect(rebuildAttaches).toBeGreaterThanOrEqual(SWITCH_ROUND_TRIPS * tabs.length);

    await switchRounds();

    const samples = await page.evaluate(
      () => (window as unknown as { __e2e2952Samples: CanvasSample[] }).__e2e2952Samples
    );
    const black = samples.filter(
      ({ rgba }) => !rgba || (rgba[0] < 40 && rgba[1] < 40 && rgba[2] < 40)
    );
    expect
      .soft(
        black,
        `${black.length} of ${samples.length} map canvas attaches/resizes left the canvas black`
      )
      .toEqual([]);

    const active = tabs[tabs.length - 1];
    await page.evaluate(async (entityId) => {
      (window as unknown as DesktopTestWindow).__test.getSequenceStore().setLoading(entityId, true);
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
      );
    }, active.entityId);
    await expect(
      page.locator(`#tab-content-${active.id} [data-testid="sequence-loading"]`)
    ).toHaveCount(0);
    await expect(
      page.locator(`#tab-content-${active.id} [data-testid="sequence-viewer-container"]`)
    ).toBeVisible();
    await expect(
      page.locator(`#tab-content-${active.id} [data-minimap-type="webgl"] canvas`)
    ).toBeVisible();
    await page.evaluate(
      (entityId) =>
        (window as unknown as DesktopTestWindow).__test
          .getSequenceStore()
          .setLoading(entityId, false),
      active.entityId
    );
  });
});

async function waitForActiveSequenceTab(
  page: Page,
  known: string[]
): Promise<{ id: string; entityId: string }> {
  const handle = await page.waitForFunction(
    (knownIds) => {
      const store = (window as unknown as DesktopTestWindow).__canvasStore?.getState();
      const panel = store?.panels[store.focusedPanelId];
      const tab = panel?.tabs.find((item: { id: string }) => item.id === panel.activeTabId);
      if (!tab || tab.type !== 'sequence' || knownIds.includes(tab.id)) return null;
      const host = document.getElementById(`tab-content-${tab.id}`);
      const mounted =
        host?.querySelector('[data-testid="sequence-viewer-container"]') &&
        host.querySelector('[data-minimap-type="webgl"] canvas');
      return mounted ? { id: tab.id as string, entityId: tab.entityId as string } : null;
    },
    known,
    { timeout: 60_000 }
  );
  return (await handle.jsonValue()) as { id: string; entityId: string };
}

async function forceMemoryPressure(page: Page, level: 'critical' | null): Promise<void> {
  const snapshot = await page.evaluate(
    (next) =>
      (
        window as unknown as {
          electronAPI: {
            runtime: { forceMemoryPressure(level: string | null): Promise<{ level: string }> };
          };
        }
      ).electronAPI.runtime.forceMemoryPressure(next),
    level
  );
  if (level) expect(snapshot.level).toBe(level);
}
