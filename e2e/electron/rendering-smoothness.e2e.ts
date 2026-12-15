// @electron-lane linux
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import type { Locator, Page } from '@playwright/test';
import sharp from 'sharp';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';
import { expect, fileTreeItemByName, test as base } from './electron-fixtures';
import { createTestWorkspace, FIXTURE_FILES } from './fixtures/git-workspace';

const recordingDir = join(homedir(), '.waypoint-test', 'e2e-4135-video');
const inheritedRecordingDir = process.env.DNAFORGE_E2E_RECORD_VIDEO_DIR;

const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'rendering-smoothness' });
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

test.use({ sidecarOwnership: 'electron' });

test.beforeAll(() => {
  if (inheritedRecordingDir) return;
  rmSync(recordingDir, { recursive: true, force: true });
  mkdirSync(recordingDir, { recursive: true });
  process.env.DNAFORGE_E2E_RECORD_VIDEO_DIR = recordingDir;
});

test.afterAll(() => {
  if (inheritedRecordingDir === undefined) delete process.env.DNAFORGE_E2E_RECORD_VIDEO_DIR;
});

test('Files resize and topology gestures preserve sharp sequence rendering', async ({
  page,
  workspace,
}, info) => {
  test.setTimeout(120_000);
  const video = page.video();
  expect(video, 'Run this motion journey with --record-feature-evidence true').not.toBeNull();
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('crash', () => errors.push('Renderer crashed'));
  page.on('console', (message) => {
    if (message.type() === 'error' && /renderer|webgl|canvas|pixi|sequence/iu.test(message.text()))
      errors.push(message.text());
  });
  page.on('response', (response) => {
    const url = new URL(response.url());
    if (
      ['127.0.0.1', 'localhost'].includes(url.hostname) &&
      (response.status() >= 500 ||
        (response.status() >= 400 &&
          /sequence|genome|workspace|\.js$|\.css$|\.wasm$/u.test(url.pathname)))
    )
      errors.push(`HTTP ${response.status()} ${url.pathname}`);
  });
  page.on('requestfailed', (request) => {
    const url = new URL(request.url());
    if (
      ['127.0.0.1', 'localhost'].includes(url.hostname) &&
      /sequence|genome|workspace|\.js$|\.css$|\.wasm$/u.test(url.pathname)
    )
      errors.push(`Request failed ${url.pathname}: ${request.failure()?.errorText}`);
  });
  const originalText = workspace.readFile();
  const originalBytes = readFileSync(workspace.gbFile);
  const originalSha256 = createHash('sha256').update(originalBytes).digest('hex');
  if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true')
    await page.getByTestId('files-button').click();
  await fileTreeItemByName(page, basename(FIXTURE_FILES.smallCircular)).dblclick();
  await expect
    .poll(() => activeDocument(page))
    .toMatchObject({ type: 'sequence', label: expect.stringMatching(/pUC19/u) });
  const identity = await activeDocument(page);
  if (!identity) throw new Error('pUC19 has no active document identity');
  expect(identity.documentId).toBe(identity.entityId);
  expect(identity.isDirty).toBe(false);
  const root = page.locator(`#tab-content-${identity.tabId}`);
  const map = root.getByTestId('sequence-minimap');
  const canvas = map.locator('canvas');
  const slider = root.getByTestId('sequence-map-topology-slider');
  await expect(map).toHaveAttribute('data-minimap-type', 'webgl');
  await expect(canvas).toBeVisible();
  await expect(root.getByTestId('sequence-canvas-main')).toBeVisible();
  await expect(slider).toBeVisible();
  await slider.press('Home');
  await expect(slider).toHaveAttribute('aria-valuenow', '0');
  await expect.poll(() => sidebarWidth(page)).toBeCloseTo(260, 0);

  const checkpoints: unknown[] = [];
  const checkpoint = async (name: string) => {
    await expect.poll(() => activeDocument(page)).toEqual(identity);
    await expect(root.getByTestId('sequence-render-error')).toHaveCount(0);
    let lastGeometry: unknown = null;
    await expect
      .poll(async () => {
        const geometry = await renderingGeometry(page, identity.tabId);
        lastGeometry = geometry;
        return (
          geometry.canvases.length === 3 &&
          geometry.canvases.every(
            (item) =>
              item.cssWidth > 0 &&
              item.cssHeight > 0 &&
              Math.abs(item.displayedWidth - Math.round(item.cssWidth * geometry.dpr)) <= 1 &&
              Math.abs(item.displayedHeight - Math.round(item.cssHeight * geometry.dpr)) <= 1
          )
        );
      })
      .toBe(true)
      .catch(async (error: unknown) => {
        await info.attach(`${name}-unsettled-geometry`, {
          body: Buffer.from(JSON.stringify(lastGeometry)),
          contentType: 'application/json',
        });
        throw error;
      });
    let image: Buffer = Buffer.alloc(0);
    let coloredPixels = 0;
    await expect
      .poll(async () => {
        image = await canvas.screenshot();
        const { data, info: pixels } = await sharp(image)
          .removeAlpha()
          .raw()
          .toBuffer({ resolveWithObject: true });
        coloredPixels = 0;
        for (let offset = 0; offset < data.length; offset += pixels.channels) {
          const r = data[offset];
          const g = data[offset + 1];
          const b = data[offset + 2];
          if (Math.max(r, g, b) - Math.min(r, g, b) > 30) coloredPixels++;
        }
        return coloredPixels;
      })
      .toBeGreaterThan(1_000);
    expect(workspace.readFile()).toBe(originalText);
    expect(readFileSync(workspace.gbFile)).toEqual(originalBytes);
    expect(errors).toEqual([]);
    const geometry = await renderingGeometry(page, identity.tabId);
    const sequencePixels = await assertCanvasHasContentEventually(page, 'sequence-canvas-main');
    const horizontalOverlap =
      Math.min(geometry.map.right, geometry.sequence.right) -
      Math.max(geometry.map.x, geometry.sequence.x);
    const verticalOverlap =
      Math.min(geometry.map.bottom, geometry.sequence.bottom) -
      Math.max(geometry.map.y, geometry.sequence.y);
    expect(horizontalOverlap <= 1 || verticalOverlap <= 1).toBe(true);
    const observation = {
      name,
      identity,
      geometry,
      coloredPixels,
      sequencePixels,
      workspaceSha256: originalSha256,
    };
    checkpoints.push(observation);
    await info.attach(`${name}-canvas`, { body: image, contentType: 'image/png' });
    await info.attach(`${name}-window`, {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await info.attach(`${name}-state`, {
      body: Buffer.from(JSON.stringify(observation)),
      contentType: 'application/json',
    });
    return geometry;
  };

  const initial = await checkpoint('sidebar-260-topology-0');
  expect(initial.map).toMatchObject({ shape: 'circular', morph: 1 });
  await dragSidebar(page, 360);
  const wide = await checkpoint('sidebar-360');
  expect(wide.sidebarWidth).toBeCloseTo(360, 0);
  expect(initial.layout.width - wide.layout.width).toBeCloseTo(100, 0);
  expect(wide.map.width).toBeLessThan(initial.map.width);
  expect(wide.sequence.width).toBeLessThan(initial.sequence.width);
  await dragSidebar(page, 260);
  const returned = await checkpoint('sidebar-return-260');
  expect(returned.sidebarWidth).toBeCloseTo(260, 0);
  expect(returned.map.width).toBeCloseTo(initial.map.width, 0);
  expect(returned.map.height).toBeCloseTo(initial.map.height, 0);
  expect(returned.sequence.width).toBeCloseTo(initial.sequence.width, 0);
  expect(returned.layout.width).toBeCloseTo(initial.layout.width, 0);

  const rail = await requiredBox(slider);
  const thumb = await requiredBox(root.getByTestId('sequence-map-topology-thumb'));
  const x = rail.x + rail.width / 2;
  await page.mouse.move(thumb.x + thumb.width / 2, thumb.y + thumb.height / 2);
  await page.mouse.down();
  try {
    await page.mouse.move(x, rail.y + rail.height + 1, { steps: 24 });
  } finally {
    await page.mouse.up();
  }
  await expect(slider).toHaveAttribute('aria-valuenow', '100');
  await expect
    .poll(async () => (await renderingGeometry(page, identity.tabId)).map)
    .toMatchObject({ shape: 'linear', morph: 0 });
  const linear = await checkpoint('topology-100');
  expect(linear.map).toMatchObject({ shape: 'linear', morph: 0 });
  const finalRail = await requiredBox(slider);
  const finalThumb = await requiredBox(root.getByTestId('sequence-map-topology-thumb'));
  await page.mouse.move(finalThumb.x + finalThumb.width / 2, finalThumb.y + finalThumb.height / 2);
  await page.mouse.down();
  try {
    await page.mouse.move(finalRail.x + finalRail.width / 2, finalRail.y - 1, { steps: 24 });
  } finally {
    await page.mouse.up();
  }
  await expect(slider).toHaveAttribute('aria-valuenow', '0');
  await expect
    .poll(async () => (await renderingGeometry(page, identity.tabId)).map)
    .toMatchObject({ shape: 'circular', morph: 1 });
  const final = await checkpoint('topology-return-0');
  expect(final.map).toMatchObject({ shape: 'circular', morph: 1 });
  expect(final.map.geometryHeight).toBeCloseTo(initial.map.geometryHeight, 0);
  expect(final.map.width).toBeCloseTo(initial.map.width, 0);
  expect(final.map.height).toBeCloseTo(initial.map.height, 0);
  await info.attach('rendering-journey', {
    body: Buffer.from(
      JSON.stringify({
        scope: 'Electron gesture, geometry, pixel and document integrity',
        hardwareFrameTimingQualified: false,
        recordingPath: await video!.path(),
        originalSha256,
        checkpoints,
        errors,
      })
    ),
    contentType: 'application/json',
  });
  await expect(root.getByTestId('sequence-render-error')).toHaveCount(0);
  expect(errors).toEqual([]);
});

function activeDocument(page: Page) {
  return page.evaluate(() => {
    const state = window.__test!.getCanvasStore();
    const panel = state.focusedPanelId ? state.panels[state.focusedPanelId] : null;
    const tab = panel?.tabs.find((item) => item.id === panel.activeTabId);
    return tab
      ? {
          tabId: tab.id,
          type: tab.type,
          label: tab.label,
          entityId: tab.entityId,
          documentId: window.__test!.getLoadedSequences().activeDocumentId,
          sequenceDocument: tab.sequenceDocument,
          isDirty: tab.isDirty ?? false,
        }
      : null;
  });
}

function sidebarWidth(page: Page) {
  return page
    .getByTestId('files-sidebar')
    .evaluate((element) => element.getBoundingClientRect().width);
}

async function requiredBox(locator: Locator) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('Gesture control has no visible geometry');
  return box;
}

async function dragSidebar(page: Page, width: number) {
  const before = await sidebarWidth(page);
  const handle = await requiredBox(page.getByTestId('files-sidebar-resize-handle'));
  const x = handle.x + handle.width / 2;
  const y = handle.y + Math.min(200, handle.height / 2);
  await page.mouse.move(x, y);
  await page.mouse.down();
  try {
    await page.mouse.move(x + width - before, y, { steps: 24 });
  } finally {
    await page.mouse.up();
  }
  await expect.poll(() => sidebarWidth(page)).toBeCloseTo(width, 0);
}

function renderingGeometry(page: Page, tabId: string) {
  return page.evaluate((id) => {
    const root = document.getElementById(`tab-content-${id}`);
    const map = root?.querySelector<HTMLElement>('[data-testid="sequence-minimap"]');
    const sidebar = document.querySelector('[data-testid="files-sidebar"]');
    const sequence = root?.querySelector('[data-testid="sequence-viewer-container"]');
    const layout = root?.querySelector('[data-testid="sequence-map-surface-layout"]');
    if (!map || !sidebar || !sequence || !layout)
      throw new Error('Active document lost its map, sequence surface, layout or Files sidebar');
    const rect = map.getBoundingClientRect();
    const sequenceRect = sequence.getBoundingClientRect();
    return {
      dpr: window.devicePixelRatio,
      sidebarWidth: sidebar.getBoundingClientRect().width,
      layout: { width: layout.getBoundingClientRect().width },
      sequence: {
        x: sequenceRect.x,
        y: sequenceRect.y,
        width: sequenceRect.width,
        right: sequenceRect.right,
        bottom: sequenceRect.bottom,
      },
      map: {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        right: rect.right,
        bottom: rect.bottom,
        shape: map.dataset.mapShape,
        morph: Number(map.dataset.morphToCircle),
        geometryHeight: Number(map.dataset.webglGeometryHeight),
      },
      canvases: Array.from(
        root!.querySelectorAll<HTMLCanvasElement>(
          '[data-testid="sequence-minimap"] canvas, [data-testid="sequence-canvas-main"], [data-testid="sequence-canvas-interactive"]'
        )
      ).map((canvas) => {
        const viewBox = getComputedStyle(canvas).getPropertyValue('object-view-box').trim();
        const insets =
          /^inset\(([^)]*)\)$/u
            .exec(viewBox)?.[1]
            .trim()
            .split(/\s+/u)
            .map((value) => Number.parseFloat(value)) ?? [];
        const [top = 0, right = top, bottom = top, left = right] = insets;
        return {
          testId: canvas.dataset.testid ?? 'sequence-map-canvas',
          cssWidth: canvas.clientWidth,
          cssHeight: canvas.clientHeight,
          backingWidth: canvas.width,
          backingHeight: canvas.height,
          objectViewBox: viewBox,
          displayedWidth: canvas.width - left - right,
          displayedHeight: canvas.height - top - bottom,
        };
      }),
    };
  }, tabId);
}
