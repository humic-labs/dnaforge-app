// @electron-lane linux
import { expect } from './electron-fixtures';
import {
  test as electronTest,
  workflowConsent,
  workflowRows,
  type WorkflowCollector,
} from './helpers/native-workflow-telemetry';
import { createTestWorkspace } from './fixtures/git-workspace';
import { holdImageRead, imageReadControl } from './helpers/native-image-read-boundary';
import type { Page } from '@playwright/test';
import {
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  truncateSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const test = electronTest.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({
      name: 'image-viewer',
      fixture: 'sampleImagePng',
      additionalFiles: ['sampleImageJpg', 'sampleImageSvg'],
    });
    for (const [name, width, height] of [
      ['fit-small.svg', 100, 80],
      ['fit-large.svg', 4000, 2000],
    ] as const) {
      writeFileSync(
        join(ws.dir, name),
        `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="teal"/></svg>`
      );
    }
    await use(ws);
    ws.cleanup();
  },
});

async function openAndAssertDecoded(page: Page, filename: string) {
  const item = page.locator('[data-testid="file-tree-item"]').filter({ hasText: filename });
  await expect(item).toBeVisible({ timeout: 15000 });
  await item.dblclick();

  const img = page.locator('[data-testid="image-viewer-img"]');
  await expect(img).toBeVisible({ timeout: 15000 });

  await expect
    .poll(() => img.evaluate((el: HTMLImageElement) => (el.complete ? el.naturalWidth : 0)), {
      timeout: 15000,
    })
    .toBeGreaterThan(0);

  const src = await img.getAttribute('src');
  expect(src?.startsWith('blob:')).toBe(true);
}

async function imageTerminal(collector: WorkflowCollector, after: number, outcome: string) {
  const terminal = await collector.waitForAcceptedEvent(
    (event) =>
      event.event === 'workflow_action_observed' &&
      event.properties?.workflow === 'image' &&
      event.properties?.outcome_kind === outcome &&
      ['result', 'error', 'cancel'].includes(String(event.properties?.action_phase)),
    { after, timeoutMs: 15_000 }
  );
  const id = terminal.properties?.action_id;
  expect(id).toMatch(/^[a-f0-9-]{36}$/u);
  await collector.expectNoEvent(
    (event) =>
      event.properties?.action_id === id &&
      ['result', 'error', 'cancel'].includes(String(event.properties?.action_phase)),
    { after: collector.cursor(), quietMs: 750 }
  );
  const rows = workflowRows(collector, after, 'image').filter(
    (event) => event.properties?.action_id === id
  );
  expect(rows.filter((event) => event.properties?.action_phase === 'start')).toHaveLength(1);
  expect(
    rows.filter((event) =>
      ['result', 'error', 'cancel'].includes(String(event.properties?.action_phase))
    )
  ).toHaveLength(1);
  expect(terminal.properties?.operation_id).toMatch(/^[a-f0-9-]{36}$/u);
  return terminal;
}

test('loads a real PNG (naturalWidth > 0, blob URL)', async ({ page }) => {
  await openAndAssertDecoded(page, 'sample.png');
});

test('loads a real JPEG', async ({ page }) => {
  await openAndAssertDecoded(page, 'sample.jpg');
});

test('loads an SVG (explicit image/svg+xml MIME)', async ({ page }) => {
  await openAndAssertDecoded(page, 'sample.svg');
});

for (const refusal of ['decode', 'size', 'symlink'] as const) {
  test(`same-tab Retry preserves native ${refusal} authority and decodes restored bytes`, async ({
    page,
    workspace,
    workflowCollector,
  }) => {
    await workflowConsent(page);
    let after = workflowCollector.cursor();
    const path = join(workspace.dir, 'sample.png');
    const original = readFileSync(path);
    const outside = mkdtempSync(join(tmpdir(), 'dnaforge-image-authority-'));
    try {
      writeFileSync(path, 'synthetic invalid PNG');
      await page
        .locator('[data-testid="file-tree-item"]')
        .filter({ hasText: 'sample.png' })
        .dblclick();
      const retry = page.getByTestId('image-viewer-retry');
      await expect(retry).toBeVisible();
      await expect(
        page.getByText('The image could not be decoded.', { exact: false })
      ).toBeVisible();
      const first = await imageTerminal(workflowCollector, after, 'image_decode_failed');
      const tab = page.getByRole('tab', { name: /sample\.png/u });
      const tabId = await tab.getAttribute('data-testid');
      expect(tabId).toBeTruthy();

      if (refusal === 'size') {
        truncateSync(path, 256 * 1024 * 1024 + 1);
      } else if (refusal === 'symlink') {
        const target = join(outside, 'outside.png');
        writeFileSync(target, original);
        unlinkSync(path);
        symlinkSync(target, path);
      }
      after = workflowCollector.cursor();
      await retry.click();
      await expect(retry).toBeVisible();
      await expect(page.getByTestId('image-viewer-img')).toHaveCount(0);
      await expect(page.getByRole('tab', { name: /sample\.png/u })).toHaveAttribute(
        'data-testid',
        tabId!
      );
      await expect(
        page.getByText(
          refusal === 'decode' ? 'The image could not be decoded.' : 'The file could not be read.',
          { exact: false }
        )
      ).toBeVisible();
      const refused = await imageTerminal(
        workflowCollector,
        after,
        refusal === 'decode' ? 'image_decode_failed' : 'image_read_failed'
      );
      expect(refused.properties?.action_id).not.toBe(first.properties?.action_id);
      expect(refused.properties?.operation_id).not.toBe(first.properties?.operation_id);

      if (refusal === 'symlink') unlinkSync(path);
      writeFileSync(path, original);
      await expect(retry).toBeVisible();
      after = workflowCollector.cursor();
      await retry.click();
      const image = page.getByTestId('image-viewer-img');
      await expect
        .poll(() => image.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0))
        .toBe(true);
      await expect(retry).toHaveCount(0);
      await expect(page.getByRole('tab', { name: /sample\.png/u })).toHaveAttribute(
        'data-testid',
        tabId!
      );
      expect(readFileSync(path).equals(original)).toBe(true);
      const recovered = await imageTerminal(workflowCollector, after, 'image_decode_ready');
      expect(recovered.properties?.operation_id).not.toBe(refused.properties?.operation_id);
      const wire = JSON.stringify(workflowRows(workflowCollector, 0, 'image'));
      for (const privateValue of [
        workspace.dir,
        outside,
        'sample.png',
        'blob:',
        'synthetic invalid PNG',
      ])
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
    } finally {
      rmSync(path, { force: true });
      writeFileSync(path, original);
      rmSync(outside, { recursive: true, force: true });
    }
  });
}

const renderedScale = (page: Page) =>
  page
    .getByTestId('image-viewer-img')
    .evaluate(
      (image: HTMLImageElement) => image.getBoundingClientRect().width / image.naturalWidth
    );

for (const size of ['small', 'large'] as const) {
  test(`real ${size} image Fit and zoom buttons step the rendered scale monotonically`, async ({
    page,
    electronApp,
  }) => {
    const native = await electronApp.browserWindow(page);
    try {
      await native.evaluate((window) => window.setContentSize(850, 650));
    } finally {
      await native.dispose();
    }
    await openAndAssertDecoded(page, `fit-${size}.svg`);
    const fit = await renderedScale(page);
    if (size === 'small') expect(fit).toBeCloseTo(1, 6);
    else expect(fit).toBeLessThan(0.25);
    if (size === 'large') await expect(page.getByTitle('Zoom out', { exact: true })).toBeDisabled();
    else await expect(page.getByTitle('Zoom out', { exact: true })).toBeEnabled();
    await page.getByTitle('Zoom in', { exact: true }).click();
    await expect.poll(() => renderedScale(page)).toBeGreaterThan(fit);
    const enlarged = await renderedScale(page);
    if (size === 'small') {
      await page.getByTitle('Zoom out', { exact: true }).click();
      await expect.poll(() => renderedScale(page)).toBeLessThan(enlarged);
    } else await expect(page.getByTitle('Zoom out', { exact: true })).toBeDisabled();
    await page.getByRole('button', { name: 'Fit', exact: true }).click();
    await expect.poll(() => renderedScale(page)).toBeCloseTo(fit, 6);
    await page.getByRole('button', { name: '100%', exact: true }).click();
    await expect.poll(() => renderedScale(page)).toBeCloseTo(1, 6);
    await page.getByRole('button', { name: '25%', exact: true }).click();
    await expect(page.getByTitle('Zoom out', { exact: true })).toBeDisabled();
    await expect.poll(() => renderedScale(page)).toBeCloseTo(0.25, 6);
    await page.getByRole('button', { name: '200%', exact: true }).click();
    await expect(page.getByTitle('Zoom in', { exact: true })).toBeDisabled();
    await expect.poll(() => renderedScale(page)).toBeCloseTo(2, 6);
  });
}

test('real image Fit follows resize while numeric zoom, pan and outside mouseup remain predictable', async ({
  page,
  electronApp,
}) => {
  await openAndAssertDecoded(page, 'fit-large.svg');
  const native = await electronApp.browserWindow(page);
  const original = await native.evaluate((window) => window.getContentSize());
  const transform = () =>
    page.getByTestId('image-viewer-img').evaluate((image) => getComputedStyle(image).transform);
  try {
    await native.evaluate((window) => window.setContentSize(1100, 800));
    const before = await renderedScale(page);
    await native.evaluate((window) => window.setContentSize(850, 650));
    await expect.poll(() => renderedScale(page)).toBeLessThan(before);
    await page.getByRole('button', { name: '100%', exact: true }).click();
    await native.evaluate((window) => window.setContentSize(1100, 800));
    await expect.poll(() => renderedScale(page)).toBeCloseTo(1, 6);
    const surface = await page.getByTestId('image-viewer-surface').boundingBox();
    const sidebar = await page.getByTestId('files-button').boundingBox();
    if (!surface || !sidebar) throw new Error('Image pan targets are unavailable');
    const start = { x: surface.x + surface.width / 2, y: surface.y + surface.height / 2 };
    const initial = await transform();
    await page.mouse.move(start.x, start.y);
    await page.mouse.down();
    await page.mouse.move(start.x + 45, start.y + 35, { steps: 5 });
    await expect.poll(transform).not.toBe(initial);
    await page.mouse.move(sidebar.x + sidebar.width / 2, sidebar.y + sidebar.height / 2, {
      steps: 5,
    });
    await page.mouse.up();
    const stopped = await transform();
    await page.mouse.move(start.x - 35, start.y - 25, { steps: 5 });
    expect(await transform()).toBe(stopped);
    await page
      .getByTestId('image-viewer-surface')
      .dblclick({ position: { x: surface.width / 2, y: surface.height / 2 } });
    await expect.poll(() => renderedScale(page)).toBeLessThan(0.25);
    await expect.poll(transform).toBe(initial);
    await page.getByTestId('image-viewer-surface').dblclick();
    await expect.poll(() => renderedScale(page)).toBeCloseTo(1, 6);
    await page.getByRole('button', { name: 'Fit', exact: true }).click();
    await expect.poll(() => renderedScale(page)).toBeLessThan(0.25);
  } finally {
    await native.evaluate(
      (window, [width, height]) => window.setContentSize(width, height),
      original
    );
    await native.dispose();
  }
});

test('native image generations distinguish readable reuse, closed reads, restored mounts and consent refusal', async ({
  page,
  electronApp,
  relaunchElectron,
  workspace,
  workflowCollector,
}) => {
  await workflowConsent(page);
  let after = workflowCollector.cursor();
  await openAndAssertDecoded(page, 'sample.png');
  const first = await imageTerminal(workflowCollector, after, 'image_decode_ready');
  after = workflowCollector.cursor();
  await openAndAssertDecoded(page, 'sample.png');
  const reused = await imageTerminal(workflowCollector, after, 'image_reuse_ready');
  expect(reused.properties?.action_id).not.toBe(first.properties?.action_id);
  expect(reused.properties?.operation_id).toBe(first.properties?.operation_id);
  await holdImageRead(electronApp, join(workspace.dir, 'sample.jpg'));
  try {
    after = workflowCollector.cursor();
    await page
      .locator('[data-testid="file-tree-item"]')
      .filter({ hasText: 'sample.jpg' })
      .dblclick();
    await expect.poll(() => imageReadControl(electronApp, 'seen')).toBe(true);
    const tab = page.getByRole('tab', { name: /sample\.jpg/u });
    await tab.hover();
    await tab.locator('[data-testid^="tab-close-"]').click();
    await expect(tab).toHaveCount(0);
    const cancelled = await imageTerminal(workflowCollector, after, 'image_cancelled');
    expect(cancelled.properties?.operation_id).not.toBe(first.properties?.operation_id);
    await openAndAssertDecoded(page, 'sample.svg');
    const newer = await imageTerminal(workflowCollector, after, 'image_decode_ready');
    expect(newer.properties?.operation_id).not.toBe(cancelled.properties?.operation_id);
    await imageReadControl(electronApp, 'release');
    await collectorNoImageTerminal(workflowCollector, cancelled.properties?.action_id);
    await collectorNoImageTerminal(workflowCollector, newer.properties?.action_id);
    await expect(page.getByRole('tab', { name: /sample\.jpg/u })).toHaveCount(0);
    await expect(page.getByTestId('image-viewer-img')).toHaveAttribute('alt', 'sample.svg');
  } finally {
    await imageReadControl(electronApp, 'restore');
  }
  after = workflowCollector.cursor();
  page = await relaunchElectron();
  await expect
    .poll(() =>
      page
        .getByTestId('image-viewer-img')
        .evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)
    )
    .toBe(true);
  await workflowCollector.expectNoEvent((event) => event.properties?.workflow === 'image', {
    after,
    quietMs: 750,
  });
  await workflowConsent(page, false);
  after = workflowCollector.cursor();
  await openAndAssertDecoded(page, 'sample.jpg');
  await workflowCollector.expectNoEvent((event) => event.properties?.workflow === 'image', {
    after,
    quietMs: 750,
  });
  const wire = JSON.stringify(workflowRows(workflowCollector, 0, 'image'));
  for (const value of [
    workspace.dir,
    'sample.png',
    'sample.jpg',
    'sample.svg',
    'blob:',
    'naturalWidth',
  ])
    expect(wire).not.toContain(value);
});

async function collectorNoImageTerminal(collector: WorkflowCollector, actionId: unknown) {
  await collector.expectNoEvent(
    (event) =>
      event.properties?.action_id === actionId &&
      ['result', 'error', 'cancel'].includes(String(event.properties?.action_phase)),
    { after: collector.cursor(), quietMs: 750 }
  );
  expect(
    workflowRows(collector, 0, 'image').filter(
      (event) =>
        event.properties?.action_id === actionId &&
        ['result', 'error', 'cancel'].includes(String(event.properties?.action_phase))
    )
  ).toHaveLength(1);
}
