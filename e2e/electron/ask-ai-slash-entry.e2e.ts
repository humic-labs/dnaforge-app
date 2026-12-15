// @electron-lane linux
import { basename } from 'path';
import { expect, fileTreeItemByName, test } from './electron-fixtures';
import type { Page } from '@playwright/test';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

async function openFixture(page: Page, gbFile: string): Promise<void> {
  await fileTreeItemByName(page, basename(gbFile)).dblclick();
  await page.waitForSelector('[data-testid="sequence-viewer-container"]', { timeout: 20_000 });
}

async function sequenceTabEntityId(page: Page): Promise<string> {
  return page.evaluate(() => {
    const store = (window as unknown as DesktopTestWindow).__test.getCanvasStore();
    for (const panel of Object.values(store.panels) as any[]) {
      const tab = panel.tabs.find((t: any) => t.type === 'sequence');
      if (tab) return tab.entityId as string;
    }
    throw new Error('no sequence tab open');
  });
}

async function seedSelectionAndFocus(
  page: Page,
  entityId: string,
  selection: { kind: 'range'; start: number; end: number } | { kind: 'cursor'; position: number }
): Promise<void> {
  await page.getByTestId('sequence-wrap-mode').waitFor({ state: 'visible' });
  await expect(page.getByTestId('sequence-canvas-interactive')).toBeVisible({ timeout: 15_000 });
  await page.evaluate(
    ({ id, sel }) => {
      const bridge = (window as unknown as DesktopTestWindow).__test?.sequenceSelection?.[id];
      if (!bridge) throw new Error(`no sequenceSelection bridge for ${id}`);
      bridge.setSelection(sel);
      (document.activeElement as HTMLElement | null)?.blur?.();
    },
    { id: entityId, sel: selection }
  );
  await expect
    .poll(
      () =>
        page.evaluate(
          (id) =>
            (window as unknown as DesktopTestWindow).__test.sequenceSelection[id].getSelection(),
          entityId
        ),
      { timeout: 10_000 }
    )
    .toMatchObject(selection);
}

test.describe('E2E-1262 `/` opens the Ask-Agent picker (Electron)', () => {
  test('`/` with a RANGE + canvas focus opens the SAME Ask-Agent picker as right-click (no send)', async ({
    page,
    workspace,
  }) => {
    await openFixture(page, workspace.gbFile);
    const entityId = await sequenceTabEntityId(page);
    await seedSelectionAndFocus(page, entityId, { kind: 'range', start: 100, end: 160 });

    await page.keyboard.press('/');
    const picker = page.getByTestId('ask-ai-picker');
    await expect(picker).toBeVisible({ timeout: 10_000 });
    await expect(picker.getByTestId('ask-ai-picker-chip')).toBeVisible();
    await expect(page.getByTestId('user-message')).toHaveCount(0);
    await expect(page.getByTestId('assistant-message')).toHaveCount(0);
  });

  test('Esc closes the picker (cancel path)', async ({ page, workspace }) => {
    await openFixture(page, workspace.gbFile);
    const entityId = await sequenceTabEntityId(page);
    await seedSelectionAndFocus(page, entityId, { kind: 'range', start: 100, end: 160 });

    await page.keyboard.press('/');
    const picker = page.getByTestId('ask-ai-picker');
    await expect(picker).toBeVisible({ timeout: 10_000 });

    await page.getByTestId('ask-ai-picker-input').press('Escape');
    await expect(picker).toBeHidden({ timeout: 10_000 });
    await expect(page.getByTestId('user-message')).toHaveCount(0);
  });

  test('a CARET-only `/` still opens the picker (inferred window, never whole-entity)', async ({
    page,
    workspace,
  }) => {
    await openFixture(page, workspace.gbFile);
    const entityId = await sequenceTabEntityId(page);
    await seedSelectionAndFocus(page, entityId, { kind: 'cursor', position: 800 });

    await page.keyboard.press('/');
    const picker = page.getByTestId('ask-ai-picker');
    await expect(picker).toBeVisible({ timeout: 10_000 });
    await expect(picker.getByTestId('ask-ai-picker-chip')).toBeVisible();
  });
});
