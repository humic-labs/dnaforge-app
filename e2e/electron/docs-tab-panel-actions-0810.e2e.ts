// @electron-lane linux
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import { expect, fileTreeItemByName } from './electron-fixtures';
import { test as base, workflowConsent, workflowRows } from './helpers/native-workflow-telemetry';
import { createTestWorkspace } from './fixtures/git-workspace';
import { TextEditorTab } from '../page-objects/components/TextEditorTab';
import { holdImageRead, imageReadControl } from './helpers/native-image-read-boundary';

const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({
      name: 'native-panel-documents',
      fixture: 'sampleImagePng',
      additionalFiles: ['sampleImageJpg', 'sampleImageSvg', 'smallCircular', 'codePlaintext'],
    });
    await use(workspace);
    workspace.cleanup();
  },
});

test('tab menu splits down, guards one-tab panes, and closes only other tabs in its pane', async ({
  page,
  relaunchElectron,
}) => {
  await page.waitForFunction(
    () => !!(window as unknown as { __canvasStore?: unknown }).__canvasStore
  );
  const ids: string[] = [];
  for (const name of ['sample.png', 'sample.jpg', 'sample.svg']) {
    await page.locator('[data-testid="file-tree-item"]').filter({ hasText: name }).dblclick();
    const image = page.getByTestId('image-viewer-img');
    await expect
      .poll(() =>
        image.evaluate((node: HTMLImageElement) => node.complete && node.naturalWidth > 0)
      )
      .toBe(true);
    const id = await page.getByRole('tab', { name: new RegExp(name) }).getAttribute('data-tab-id');
    if (!id) throw new Error('Real decoded image must own a canvas tab');
    ids.push(id);
  }
  const tab = (id: string) => page.locator(`[role="tab"][data-tab-id="${id}"]`);
  const focusTab = async (id: string) => {
    await tab(id).click();
    await expect(tab(id)).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('[data-panel-focused]').filter({ has: tab(id) })).toHaveAttribute(
      'data-panel-focused',
      'true'
    );
  };
  await expect(tab(ids[2])).toBeVisible();
  await tab(ids[2]).click({ button: 'right' });
  let menu = page.getByTestId('tab-context-menu');
  await expect(menu.getByRole('menuitem', { name: 'Split Down' })).toBeEnabled();
  await menu.getByRole('menuitem', { name: 'Split Down' }).click();

  const panels = await page.evaluate(() => {
    const state = (
      window as unknown as {
        __canvasStore: {
          getState: () => { panels: Record<string, { tabs: Array<{ id: string }> }> };
        };
      }
    ).__canvasStore.getState();
    return Object.values(state.panels).map((panel) => panel.tabs.map((item) => item.id));
  });
  expect(panels).toHaveLength(2);
  expect(panels).toContainEqual([ids[0], ids[1]]);
  expect(panels).toContainEqual([ids[2]]);

  await tab(ids[2]).click({ button: 'right' });
  await expect(menu.getByRole('menuitem', { name: 'Split Right' })).toBeDisabled();
  await expect(menu.getByRole('menuitem', { name: 'Split Down' })).toBeDisabled();
  await expect(
    menu.getByRole('menuitem', { name: 'Close other tabs in this pane' })
  ).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();

  await focusTab(ids[0]);
  await page.keyboard.press('Control+Tab');
  await expect(tab(ids[1])).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Control+Tab');
  await expect(tab(ids[0])).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Control+Shift+Tab');
  await expect(tab(ids[1])).toHaveAttribute('aria-selected', 'true');
  await expect(tab(ids[2])).toHaveAttribute('aria-selected', 'true');
  await page.evaluate(() => {
    const consume = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.key === 'Tab') event.preventDefault();
    };
    (window as unknown as { consumeCtrlTab?: typeof consume }).consumeCtrlTab = consume;
    document.addEventListener('keydown', consume, { capture: true });
  });
  await page.keyboard.press('Control+Tab');
  await expect(tab(ids[0])).toHaveAttribute('aria-selected', 'true');
  await page.evaluate(() => {
    const target = window as unknown as { consumeCtrlTab?: (event: KeyboardEvent) => void };
    if (target.consumeCtrlTab)
      document.removeEventListener('keydown', target.consumeCtrlTab, { capture: true });
    delete target.consumeCtrlTab;
  });
  await page.keyboard.press('Control+Tab');
  await expect(tab(ids[1])).toHaveAttribute('aria-selected', 'true');
  await tab(ids[1]).click({ button: 'right' });
  await expect(menu).toBeVisible();
  await page.keyboard.press('Control+Tab');
  await expect(tab(ids[1])).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  const activeTabs = () =>
    page.evaluate(() => {
      const state = (
        window as unknown as {
          __canvasStore: {
            getState(): {
              focusedPanelId: string;
              panels: Record<string, { activeTabId: string | null }>;
            };
          };
        }
      ).__canvasStore.getState();
      return {
        focusedPanelId: state.focusedPanelId,
        active: Object.fromEntries(
          Object.entries(state.panels).map(([id, panel]) => [id, panel.activeTabId])
        ),
      };
    });
  const beforeInput = await activeTabs();
  await page.getByTestId('settings-button').click();
  await page.getByRole('searchbox', { name: 'Search settings' }).focus();
  await page.keyboard.press('Control+Tab');
  expect(await activeTabs()).toEqual(beforeInput);
  page = await relaunchElectron();
  menu = page.getByTestId('tab-context-menu');
  for (const id of ids) await expect(tab(id)).toBeVisible();
  await expect(tab(ids[1])).toHaveAttribute('aria-selected', 'true');
  await expect(tab(ids[2])).toHaveAttribute('aria-selected', 'true');
  await focusTab(ids[2]);
  await page.keyboard.press('Control+Tab');
  await expect(tab(ids[2])).toHaveAttribute('aria-selected', 'true');

  await tab(ids[0]).click({ button: 'right' });
  await expect(menu.getByRole('menuitem', { name: 'Close other tabs in this pane' })).toBeEnabled();
  await menu.getByRole('menuitem', { name: 'Close other tabs in this pane' }).click();
  await expect(tab(ids[1])).toHaveCount(0);
  await expect(tab(ids[0])).toBeVisible();
  await expect(tab(ids[2])).toBeVisible();
});

function canvasState(page: Page) {
  return page.evaluate(() => {
    const state = (
      window as unknown as {
        __canvasStore: {
          getState(): {
            focusedPanelId: string;
            panels: Record<
              string,
              {
                activeTabId: string | null;
                tabs: Array<{ id: string; type: string; entityId: string; isDirty?: boolean }>;
              }
            >;
          };
        };
      }
    ).__canvasStore.getState();
    return { focusedPanelId: state.focusedPanelId, panels: state.panels };
  });
}
async function openCanvasFile(page: Page, name: string) {
  await fileTreeItemByName(page, name).dblclick();
}
async function dragCanvasTab(page: Page, source: Locator, target: Locator, edge: 'left' | 'right') {
  const from = await source.boundingBox();
  const to = await target.boundingBox();
  if (!from || !to) throw new Error('Native tab drag targets have no rendered bounds');
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  try {
    await page.mouse.move(from.x + from.width / 2 + 12, from.y + from.height / 2, { steps: 3 });
    await page.mouse.move(to.x + (edge === 'left' ? 4 : to.width - 4), to.y + to.height / 2, {
      steps: 12,
    });
  } finally {
    await page.mouse.up();
  }
}
async function canvasMenu(app: ElectronApplication, label: string) {
  await app.evaluate(({ Menu }, label) => {
    const menu = Menu.getApplicationMenu();
    if (!menu) throw new Error('Native application menu unavailable');
    const pending = [...menu.items];
    while (pending.length) {
      const item = pending.shift();
      if (!item) continue;
      if (item.label === label) {
        setTimeout(() => item.click(), 0);
        return;
      }
      if (item.submenu) pending.push(...item.submenu.items);
    }
    throw new Error(`Native menu item unavailable: ${label}`);
  }, label);
}

test('native canvas wire separates accepted pointer and keyboard navigation, placement, readiness and active-tab noop', async ({
  page,
  workspace,
  workflowCollector,
}) => {
  await openCanvasFile(page, 'sample.png');
  await expect
    .poll(() =>
      page
        .getByTestId('image-viewer-img')
        .evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)
    )
    .toBe(true);
  await openCanvasFile(page, 'sample.jpg');
  await expect
    .poll(() =>
      page
        .getByTestId('image-viewer-img')
        .evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)
    )
    .toBe(true);
  await workflowConsent(page);
  const png = page.getByRole('tab', { name: /sample\.png/u });
  const jpg = page.getByRole('tab', { name: /sample\.jpg/u });
  let after = workflowCollector.cursor();
  await png.click();
  await expect(png).toHaveAttribute('aria-selected', 'true');
  const selected = await workflowCollector.waitForAcceptedEvent(
    (event) =>
      event.event === 'workflow_action_observed' &&
      event.properties?.workflow === 'navigation' &&
      event.properties?.workflow_action === 'select' &&
      event.properties?.workflow_status === 'selected',
    { after, timeoutMs: 15_000 }
  );
  const operation = selected.properties?.operation_id;
  expect(operation).toMatch(/^[a-f0-9-]{36}$/u);
  await workflowCollector.waitForAcceptedEvent(
    (event) =>
      event.properties?.workflow === 'navigation' &&
      event.properties?.operation_id === operation &&
      event.properties?.workflow_action === 'switch_tab',
    { after, timeoutMs: 15_000 }
  );
  await workflowCollector.waitForAcceptedEvent(
    (event) =>
      event.properties?.workflow === 'content' &&
      event.properties?.operation_id === operation &&
      event.properties?.workflow_status === 'viewed',
    { after, timeoutMs: 15_000 }
  );
  const pointerRows = workflowRows(workflowCollector, after, 'navigation').filter(
    (event) => event.properties?.operation_id === operation
  );
  expect(
    pointerRows.filter(
      (event) =>
        event.properties?.workflow_action === 'select' &&
        event.properties?.workflow_status === 'selected'
    )
  ).toHaveLength(1);
  expect(
    pointerRows.filter((event) => event.properties?.workflow_action === 'switch_tab')
  ).toHaveLength(1);
  after = workflowCollector.cursor();
  await png.click();
  const noop = await workflowCollector.waitForAcceptedEvent(
    (event) =>
      event.properties?.workflow === 'navigation' &&
      event.properties?.workflow_action === 'select' &&
      event.properties?.cached === true,
    { after, timeoutMs: 15_000 }
  );
  expect(noop.properties?.result_count).toBe(0);
  expect(
    workflowRows(workflowCollector, after, 'navigation').filter(
      (event) => event.properties?.workflow_action === 'switch_tab'
    )
  ).toHaveLength(0);
  after = workflowCollector.cursor();
  await page.keyboard.press('Control+Tab');
  await expect(jpg).toHaveAttribute('aria-selected', 'true');
  const keyboard = await workflowCollector.waitForAcceptedEvent(
    (event) =>
      event.properties?.workflow === 'navigation' &&
      event.properties?.workflow_action === 'select' &&
      event.properties?.workflow_status === 'selected',
    { after, timeoutMs: 15_000 }
  );
  expect(keyboard.properties?.operation_id).not.toBe(operation);
  await workflowCollector.waitForAcceptedEvent(
    (event) =>
      event.properties?.workflow === 'content' &&
      event.properties?.operation_id === keyboard.properties?.operation_id &&
      event.properties?.workflow_status === 'viewed',
    { after, timeoutMs: 15_000 }
  );
  await workflowConsent(page, false);
  after = workflowCollector.cursor();
  await png.click();
  await expect(png).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByTestId('image-viewer-img')).toHaveAttribute('alt', 'sample.png');
  await workflowCollector.expectNoEvent(
    (event) => ['navigation', 'content'].includes(String(event.properties?.workflow)),
    { after, quietMs: 750 }
  );
  const wire = JSON.stringify(
    workflowCollector
      .eventsSince(0)
      .filter((event) => ['navigation', 'content'].includes(String(event.properties?.workflow)))
  );
  for (const privateValue of [workspace.dir, 'sample.png', 'sample.jpg', 'blob:'])
    expect(wire).not.toContain(privateValue);
  expect(
    workflowCollector
      .eventsSince(0)
      .filter(
        (event) =>
          event.event === 'telemetry_payload_rejected' &&
          event.properties?.rejected_event === 'workflow_action_observed'
      )
  ).toEqual([]);
});

test('native late image decode cannot settle a superseded canvas navigation', async ({
  page,
  electronApp,
  workspace,
  workflowCollector,
}) => {
  await workflowConsent(page);
  for (const name of ['sample.png', 'sample.jpg']) {
    await openCanvasFile(page, name);
    await expect
      .poll(() =>
        page
          .getByTestId('image-viewer-img')
          .evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)
      )
      .toBe(true);
  }
  const tab = (name: string) =>
    page.getByRole('tab', { name: new RegExp(name.replace('.', '\\.')) });
  const navigation = (after: number) =>
    workflowCollector.waitForAcceptedEvent(
      (event) =>
        event.properties?.workflow === 'navigation' &&
        event.properties?.workflow_action === 'select' &&
        event.properties?.workflow_status === 'selected',
      { after, timeoutMs: 15_000 }
    );
  const readable = (after: number, operation: unknown) =>
    workflowCollector.waitForAcceptedEvent(
      (event) =>
        event.properties?.workflow === 'content' &&
        event.properties?.operation_id === operation &&
        event.properties?.workflow_status === 'viewed',
      { after, timeoutMs: 15_000 }
    );
  await holdImageRead(electronApp, join(workspace.dir, 'sample.svg'));
  try {
    await openCanvasFile(page, 'sample.svg');
    await expect.poll(() => imageReadControl(electronApp, 'seen')).toBe(true);
    let after = workflowCollector.cursor();
    await tab('sample.png').click();
    const png = await navigation(after);
    await readable(after, png.properties?.operation_id);
    after = workflowCollector.cursor();
    await tab('sample.svg').click();
    const pending = await navigation(after);
    const pendingOperation = pending.properties?.operation_id;
    expect(pendingOperation).toMatch(/^[a-f0-9-]{36}$/u);
    await workflowCollector.waitForAcceptedEvent(
      (event) =>
        event.properties?.workflow === 'navigation' &&
        event.properties?.operation_id === pendingOperation &&
        event.properties?.workflow_action === 'switch_tab',
      { after, timeoutMs: 15_000 }
    );
    const pendingCursor = after;
    after = workflowCollector.cursor();
    await tab('sample.jpg').click();
    const jpg = await navigation(after);
    await readable(after, jpg.properties?.operation_id);
    await imageReadControl(electronApp, 'release');
    after = workflowCollector.cursor();
    await tab('sample.svg').click();
    const latest = await navigation(after);
    expect(latest.properties?.operation_id).not.toBe(pendingOperation);
    await readable(after, latest.properties?.operation_id);
    await expect
      .poll(() =>
        page
          .getByTestId('image-viewer-img')
          .evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)
      )
      .toBe(true);
    await expect(page.getByTestId('image-viewer-img')).toHaveAttribute('alt', 'sample.svg');
    await workflowCollector.expectNoEvent(
      (event) =>
        event.properties?.workflow === 'content' &&
        event.properties?.operation_id === pendingOperation,
      { after: workflowCollector.cursor(), quietMs: 750 }
    );
    expect(
      workflowRows(workflowCollector, pendingCursor, 'content').filter(
        (event) => event.properties?.operation_id === pendingOperation
      )
    ).toHaveLength(0);
  } finally {
    await imageReadControl(electronApp, 'restore');
  }
});

for (const resolution of ['Save', "Don't Save"] as const) {
  test(`native mixed documents reorder, move, split, merge and dirty Close All keeps Cancel and ${resolution} authority`, async ({
    page,
    electronApp,
    workspace,
    relaunchElectron,
  }) => {
    await openCanvasFile(page, 'sample.png');
    await expect
      .poll(() =>
        page
          .getByTestId('image-viewer-img')
          .evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)
      )
      .toBe(true);
    await openCanvasFile(page, 'pUC19.gb');
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
    await openCanvasFile(page, 'notes.txt');
    const editor = new TextEditorTab(page);
    await editor.waitForLoad();
    const text = page.getByRole('tab', { name: /notes\.txt/u });
    const image = page.getByRole('tab', { name: /sample\.png/u });
    const sequence = page.locator('[role="tab"][data-tab-type="sequence"]');
    const textId = await text.getAttribute('data-tab-id');
    const imageId = await image.getAttribute('data-tab-id');
    const sequenceId = await sequence.getAttribute('data-tab-id');
    expect([textId, imageId, sequenceId].every(Boolean)).toBe(true);
    await dragCanvasTab(page, text, image, 'left');
    await expect
      .poll(
        async () =>
          Object.values((await canvasState(page)).panels).find((panel) =>
            panel.tabs.some((tab) => tab.id === textId)
          )?.tabs[0].id
      )
      .toBe(textId);
    await sequence.click({ button: 'right' });
    await page
      .getByTestId('tab-context-menu')
      .getByRole('menuitem', { name: 'Split Right', exact: true })
      .click();
    await expect.poll(async () => Object.keys((await canvasState(page)).panels).length).toBe(2);
    await dragCanvasTab(page, image, sequence, 'right');
    await expect
      .poll(async () =>
        Object.values((await canvasState(page)).panels)
          .find((panel) => panel.tabs.some((tab) => tab.id === sequenceId))
          ?.tabs.map((tab) => tab.id)
      )
      .toEqual([sequenceId, imageId]);
    await image.click({ button: 'right' });
    await page
      .getByTestId('tab-context-menu')
      .getByRole('menuitem', { name: 'Join All Panes', exact: true })
      .click();
    await expect.poll(async () => Object.keys((await canvasState(page)).panels).length).toBe(1);
    const firstId = Object.values((await canvasState(page)).panels)[0].tabs[0].id;
    if (firstId !== textId)
      await dragCanvasTab(
        page,
        text,
        page.locator(`[role="tab"][data-tab-id="${firstId}"]`),
        'left'
      );
    await text.click();
    const path = join(workspace.dir, 'notes.txt');
    const original = readFileSync(path, 'utf8');
    const changed = `Native canvas close authority\n${original}`;
    await editor.setContent(changed);
    await editor.expectModified();
    const closeAll = async () => {
      await text.click({ button: 'right' });
      await page
        .getByTestId('tab-context-menu')
        .getByRole('menuitem', { name: 'Close All', exact: true })
        .click();
      await expect(
        page.getByRole('dialog', { name: 'Do you want to save changes?' })
      ).toBeVisible();
    };
    await closeAll();
    const pending = await canvasState(page);
    await page.keyboard.press('Control+Tab');
    await page.keyboard.press('Control+Shift+Tab');
    expect(await canvasState(page)).toEqual(pending);
    await page.getByRole('dialog').getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(page.getByRole('tab')).toHaveCount(3);
    await editor.expectContentContains('Native canvas close authority');
    expect(readFileSync(path, 'utf8')).toBe(original);
    await closeAll();
    await page.getByRole('dialog').getByRole('button', { name: resolution, exact: true }).click();
    await expect(page.getByRole('tab')).toHaveCount(0);
    expect(readFileSync(path, 'utf8')).toBe(resolution === 'Save' ? changed : original);
    await canvasMenu(electronApp, 'Reopen Closed Tab');
    await expect(page.getByRole('tab')).toHaveCount(1);
    await canvasMenu(electronApp, 'Reopen Closed Tab');
    await canvasMenu(electronApp, 'Reopen Closed Tab');
    await expect(page.getByRole('tab')).toHaveCount(3);
    await canvasMenu(electronApp, 'Reopen Closed Tab');
    await expect(page.getByRole('tab')).toHaveCount(3);
    await text.click();
    await editor.waitForLoad();
    await editor.expectContentContains((resolution === 'Save' ? changed : original).trimEnd());
    const reopenedTextId = await text.getAttribute('data-tab-id');
    if (!reopenedTextId) throw new Error('Reopened native text document has no tab identity');
    expect(reopenedTextId).not.toBe(textId);
    const restored = await canvasState(page);
    expect(Object.values(restored.panels)[0].tabs.every((tab) => !tab.isDirty)).toBe(true);
    const tabIds = Object.values(restored.panels)[0].tabs.map((tab) => tab.id);
    page = await relaunchElectron();
    await expect(page.getByRole('tab')).toHaveCount(3);
    expect(Object.values((await canvasState(page)).panels)[0].tabs.map((tab) => tab.id)).toEqual(
      tabIds
    );
    await page.locator(`[role="tab"][data-tab-id="${reopenedTextId}"]`).click();
    const reopenedEditor = new TextEditorTab(page);
    await reopenedEditor.waitForLoad();
    await reopenedEditor.expectContentContains(
      (resolution === 'Save' ? changed : original).trimEnd()
    );
    expect(readFileSync(path, 'utf8')).toBe(resolution === 'Save' ? changed : original);
  });
}
