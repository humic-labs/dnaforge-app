// @electron-lane linux
import { basename } from 'node:path';
import { expect, type Page } from '@playwright/test';
import { fileTreeItemByName, test as base } from './electron-fixtures';
import { createTestWorkspace, FIXTURE_FILES } from './fixtures/git-workspace';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const test = base.extend({
  workspace: async ({ browserName: _browserName }, use) => {
    const workspace = createTestWorkspace({
      name: 'dnaforge-scheduling-preference',
      additionalFiles: ['homingEndoTargets', 'circularOriginSpanningCDS'],
    });
    await use(workspace);
    workspace.cleanup();
  },
});

test.use({ sidecarOwnership: 'electron' });

test('DNAForge keeps compute priority and memory-cache protection', async ({
  page,
  electronApp,
  workspace,
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (response.status() >= 500 && url.hostname === '127.0.0.1')
      errors.push(`HTTP ${response.status()} ${url.pathname}`);
  });
  const original = workspace.readFile();
  const tabs: string[] = [];
  for (const fixture of [
    FIXTURE_FILES.smallCircular,
    FIXTURE_FILES.homingEndoTargets,
    FIXTURE_FILES.circularOriginSpanningCDS,
  ]) {
    await fileTreeItemByName(page, basename(fixture)).dblclick();
    await expect
      .poll(async () => {
        const active = await activeTab(page);
        return active !== null && !tabs.includes(active);
      })
      .toBe(true);
    const tab = await activeTab(page);
    if (tab === null) throw new Error('Opened sequence document lost its active identity');
    await expect(
      page.locator(`#tab-content-${tab} [data-minimap-type="webgl"] canvas`)
    ).toBeVisible();
    tabs.push(tab);
  }
  expect(new Set(tabs).size).toBe(3);
  const scheduling = await electronApp.evaluate(() => {
    const os = process.getBuiltinModule('node:os');
    const bridge = (globalThis as any).__waypointTest;
    const child = bridge.getOwnedSidecarScheduling();
    return { child, mainPriority: os.getPriority(), platform: process.platform };
  });
  expect(scheduling.child.pid).toBeGreaterThan(0);
  expect(scheduling.child.priority).toBeLessThanOrEqual(scheduling.mainPriority);
  await expect
    .poll(async () => {
      const reply = await electronApp.evaluate(() =>
        (globalThis as any).__waypointTest.sidecarRequest('/sidecar/status')
      );
      return reply.status;
    })
    .toBe(200);
  const status = await electronApp.evaluate(async () => {
    const reply = await (globalThis as any).__waypointTest.sidecarRequest('/sidecar/status');
    return JSON.parse(reply.body);
  });
  expect(status.scheduling.eventLoop.pid).toBeGreaterThan(0);
  expect(status.scheduling.defaultExecutor.pid).toBe(status.scheduling.eventLoop.pid);
  if (scheduling.platform === 'darwin') {
    expect(status.scheduling.eventLoop.requestedQos).toBeGreaterThanOrEqual(25);
    expect(status.scheduling.defaultExecutor.requestedQos).toBeGreaterThanOrEqual(25);
    expect(status.scheduling.defaultExecutor.nativeThreadId).not.toBe(
      status.scheduling.eventLoop.nativeThreadId
    );
  } else {
    expect(status.scheduling.eventLoop.status).toBe('unsupported');
    expect(status.scheduling.defaultExecutor.status).toBe('unsupported');
  }
  await test.info().attach('worker-scheduling', {
    body: Buffer.from(JSON.stringify({ scheduling, workerObservations: status.scheduling })),
    contentType: 'application/json',
  });
  await test
    .info()
    .attach('before-pressure', { body: await page.screenshot(), contentType: 'image/png' });
  await pressure(page, 'critical');
  try {
    await expect
      .poll(() => resources(page))
      .toMatchObject({
        schemaVersion: 2,
        memoryPressure: 'critical',
        automaticWork: { admission: 'owner-managed', cpuThrottling: false },
      });
    expect(await activeTab(page)).toBe(tabs[2]);
    await expect(
      page.locator(`#tab-content-${tabs[2]} [data-minimap-type="webgl"] canvas`)
    ).toBeVisible();
    await expect
      .poll(() =>
        page.locator(`#tab-content-${tabs[0]} [data-minimap-type="webgl"] canvas`).count()
      )
      .toBe(0);
    await page.getByTestId(`tab-${tabs[0]}`).click();
    await expect(
      page.locator(`#tab-content-${tabs[0]} [data-minimap-type="webgl"] canvas`)
    ).toBeVisible();
    expect(await activeTab(page)).toBe(tabs[0]);
    expect(workspace.readFile()).toBe(original);
    expect(errors).toEqual([]);
    await test.info().attach('scheduling-policy', {
      body: Buffer.from(JSON.stringify(await resources(page))),
      contentType: 'application/json',
    });
    await test.info().attach('navigation-under-pressure', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  } finally {
    await pressure(page, null);
  }
  await expect.poll(async () => (await resources(page)).memoryPressure).not.toBe('critical');
  expect(errors).toEqual([]);
});

function activeTab(page: Page): Promise<string | null> {
  return page.evaluate(() => {
    const state = (window as unknown as DesktopTestWindow).__canvasStore.getState();
    return state.panels[state.focusedPanelId].activeTabId;
  });
}

function resources(page: Page) {
  return page.evaluate(() => window.electronAPI.runtime.sampleResourcePressure());
}

function pressure(page: Page, level: 'critical' | null) {
  return page.evaluate((next) => window.electronAPI.runtime.forceMemoryPressure(next), level);
}
