import { basename } from 'path';
import { expect, type Page } from '@playwright/test';
import { fileTreeItemByName } from '../electron-fixtures';

export const ASK_AI_LABEL = 'Ask Agent';

export type RangeSelection = { kind: 'range'; start: number; end: number; wraps?: boolean };

export async function openFixture(page: Page, gbFile: string): Promise<void> {
  const fileName = basename(gbFile);
  await fileTreeItemByName(page, fileName).dblclick();
  await page.waitForSelector('[data-testid="sequence-viewer-container"]', { timeout: 20_000 });
}

export async function sequenceTabEntityId(page: Page): Promise<string> {
  return page.evaluate(() => {
    const store = (
      window as unknown as {
        __test: {
          getCanvasStore: () => {
            panels: Record<string, { tabs: Array<{ type: string; entityId: string }> }>;
          };
        };
      }
    ).__test.getCanvasStore();
    for (const panel of Object.values(store.panels)) {
      const tab = panel.tabs.find((t) => t.type === 'sequence');
      if (tab) return tab.entityId;
    }
    throw new Error('no sequence tab open');
  });
}

export async function currentSelection(page: Page, entityId: string): Promise<unknown> {
  return page.evaluate(
    (id) =>
      (
        window as unknown as {
          __test: { workspaceSelection?: Record<string, { selection?: unknown }> };
        }
      ).__test.workspaceSelection?.[id]?.selection ?? null,
    entityId
  );
}

export async function seedSelection(
  page: Page,
  entityId: string,
  range: { start: number; end: number; wraps?: boolean }
): Promise<RangeSelection> {
  await page.getByTestId('sequence-wrap-mode').waitFor({ state: 'visible' });
  await expect(page.getByTestId('sequence-canvas-interactive')).toBeVisible({ timeout: 15_000 });
  await page.evaluate(
    ({ id, range }) => {
      const bridge = (
        window as unknown as {
          __test?: {
            sequenceSelection?: Record<
              string,
              {
                setSelection: (s: {
                  kind: 'range';
                  start: number;
                  end: number;
                  wraps?: boolean;
                }) => void;
              }
            >;
          };
        }
      ).__test?.sequenceSelection?.[id];
      if (!bridge) throw new Error(`no sequenceSelection bridge for ${id}`);
      bridge.setSelection({
        kind: 'range',
        start: range.start,
        end: range.end,
        ...(range.wraps ? { wraps: true } : {}),
      });
    },
    { id: entityId, range }
  );
  await expect
    .poll(() => currentSelection(page, entityId), { timeout: 5_000 })
    .toMatchObject({ kind: 'range' });
  return (await currentSelection(page, entityId)) as RangeSelection;
}

export async function menuLabels(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const menus = Array.from(document.querySelectorAll('div')).filter((el) => {
      const s = getComputedStyle(el);
      return s.position === 'fixed' && s.zIndex === '10000';
    });
    return menus.flatMap((el) =>
      Array.from(el.querySelectorAll('button')).map((b) => b.textContent?.trim() ?? '')
    );
  });
}

export async function rightClickInsideSelection(
  page: Page,
  entityId: string,
  range: { start: number; end: number; wraps?: boolean },
  wantLabel: string
): Promise<boolean> {
  const canvas = page.getByTestId('sequence-canvas-interactive');
  const inSel = (bp: number): boolean =>
    range.wraps || range.end < range.start
      ? bp >= range.start || bp <= range.end
      : bp >= range.start && bp <= range.end;

  await page.evaluate(
    (bp) =>
      (
        window as unknown as {
          __test?: { workspaceViewer?: { scrollToBp?: (bp: number) => void } };
        }
      ).__test?.workspaceViewer?.scrollToBp?.(bp),
    range.start
  );
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              __test?: { workspaceViewer?: { getLastViewportCenterBp?: () => number | null } };
            }
          ).__test?.workspaceViewer?.getLastViewportCenterBp?.() ?? null
      )
    )
    .not.toBeNull();

  const box = await canvas.boundingBox();
  if (!box) throw new Error('sequence-canvas-interactive has no bounding box');

  for (let y = 8; y < box.height; y += 10) {
    for (const xf of [0.25, 0.5, 0.75]) {
      const bp = await page.evaluate(
        ({ cx, cy }) =>
          (
            window as unknown as {
              __harnessAnchor?: { bpAt?: (x: number, y: number) => number | null };
            }
          ).__harnessAnchor?.bpAt?.(cx, cy) ?? null,
        { cx: box.x + box.width * xf, cy: box.y + y }
      );
      if (bp == null || !inSel(bp)) continue;
      await seedSelection(page, entityId, range);
      await canvas.click({ button: 'right', position: { x: box.width * xf, y }, force: true });
      await expect
        .poll(() => menuLabels(page), { timeout: 500, intervals: [50, 100] })
        .not.toEqual([])
        .catch(() => undefined);
      if ((await menuLabels(page)).some((l) => l.startsWith(wantLabel))) return true;
      await page.keyboard.press('Escape').catch(() => undefined);
    }
  }
  return false;
}

export async function stageAskAiChipViaGesture(
  page: Page,
  entityId: string,
  range: { start: number; end: number; wraps?: boolean }
): Promise<{ refId: string; selection: RangeSelection }> {
  const opened = await rightClickInsideSelection(page, entityId, range, ASK_AI_LABEL);
  expect(opened, `menu with "${ASK_AI_LABEL}" opened inside the selection`).toBe(true);
  const selection = (await currentSelection(page, entityId)) as RangeSelection;

  await page.locator('button', { hasText: ASK_AI_LABEL }).click();

  const picker = page.getByTestId('ask-ai-picker');
  await expect(picker).toBeVisible({ timeout: 10_000 });
  await expect(page.getByTestId('ask-ai-picker-new-badge')).toHaveAttribute('data-active', 'true');
  await page.keyboard.press('Enter');
  await expect(picker).toBeHidden({ timeout: 10_000 });

  const chip = page.locator('[data-testid^="ref-chip-"]').first();
  await expect(chip).toBeVisible({ timeout: 10_000 });
  const testId = (await chip.getAttribute('data-testid')) ?? '';
  const refId = testId.replace(/^ref-chip-/, '');
  expect(refId, `ref chip testid "${testId}" must carry a refId`).not.toBe('');

  return { refId, selection: selection as RangeSelection };
}
