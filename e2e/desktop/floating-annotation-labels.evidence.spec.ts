import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { test, expect } from './scenario-fixtures';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { withSequenceFile } from '../../apps/desktop/src/test/scenarios/sequence-files';
import { withSequenceTab } from '../../apps/desktop/src/test/scenarios/canvas';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';
import { sequenceViewMemoryKey } from '../../apps/desktop/src/features/sequence/view-state/sequence-view-state';

const REPO_ROOT = resolve(__dirname, '../..');
const PUC19_FIXTURE = join(REPO_ROOT, 'test-fixtures/sequences/circular/pUC19.gb');
const MOCK_PATH = '/workspace/E2E-2828-pUC19.gb';
const DOCUMENT_ID = 'fixture:sequence:e2e2828-puc19';
const MINIMAP_CANVAS_SELECTOR = '[data-testid="sequence-minimap"] canvas';

type PlacedDecision = {
  status: 'placed';
  featureId: number;
  text: string;
  bounds: { xMin: number; xMax: number; yMin: number; yMax: number };
  leader: {
    attachment: 'left' | 'right' | 'top' | 'bottom';
    start: { x: number; y: number };
    elbow: { x: number; y: number };
    end: { x: number; y: number };
    length: number;
  };
};
type Decision = PlacedDecision | { status: 'rejected'; featureId: number };
type LabelReceipt = {
  candidateCount: number;
  decisionCount: number;
  placedCount: number;
  assignmentSubstituted: boolean;
  decisions: Decision[];
};

function puc19Scenario(): AppScenario {
  const text = readFileSync(PUC19_FIXTURE, 'utf-8');
  const sequence = parseGenBankFull(text);
  return withSequenceTab(
    withSequenceFile(
      {},
      { documentId: DOCUMENT_ID, sourcePath: MOCK_PATH, sequence, fileContent: text }
    ),
    { documentId: DOCUMENT_ID, sourcePath: MOCK_PATH, label: 'pUC19.gb' }
  );
}

function sparsePuc19Scenario(): AppScenario {
  const text = readFileSync(PUC19_FIXTURE, 'utf-8');
  const sequence = parseGenBankFull(text);
  const documentId = 'fixture:sequence:e2e3005-sparse-puc19';
  const sourcePath = '/workspace/E2E-3005-sparse-pUC19.gb';
  return withSequenceTab(
    withSequenceFile(
      {},
      { documentId, sourcePath, sequence: { ...sequence, annotations: [] }, fileContent: text }
    ),
    { documentId, sourcePath, label: 'Sparse pUC19.gb' }
  );
}

function linearPuc19Scenario(): AppScenario {
  const text = readFileSync(PUC19_FIXTURE, 'utf-8');
  const sequence = parseGenBankFull(text);
  const documentId = 'fixture:sequence:e2e3005-linear-puc19';
  const sourcePath = '/workspace/E2E-3005-linear-pUC19.gb';
  return withSequenceTab(
    withSequenceFile(
      {},
      { documentId, sourcePath, sequence: { ...sequence, circular: false }, fileContent: text }
    ),
    { documentId, sourcePath, label: 'Linear pUC19.gb' }
  );
}

test('@evidence crowded pUC19 annotations get floating callouts with leaders and no runtime errors', async ({
  desktopPage,
  applyScenario,
}) => {
  const pageErrors: string[] = [];
  desktopPage.on('pageerror', (error) => pageErrors.push(String(error)));
  desktopPage.on('console', (message) => {
    if (message.type() === 'error') pageErrors.push(message.text());
  });

  await desktopPage.setViewportSize({ width: 1400, height: 900 });
  await desktopPage.evaluate(() => {
    (window as typeof window & { __webglExposeForTests?: boolean }).__webglExposeForTests = true;
  });
  await applyScenario(puc19Scenario());
  await desktopPage.waitForSelector(MINIMAP_CANVAS_SELECTOR, { timeout: 20_000 });
  await desktopPage.waitForFunction(
    () => (window as typeof window & { __webglReady?: boolean }).__webglReady === true,
    null,
    { timeout: 20_000 }
  );

  const readReceipt = () =>
    desktopPage.evaluate((): LabelReceipt | null => {
      const renderer = (
        window as typeof window & {
          __webglRenderer?: {
            getRendererDebugSnapshot?: () => {
              annotationOverlay?: { floatingLabelFrame?: LabelReceipt };
            };
          };
        }
      ).__webglRenderer;
      return renderer?.getRendererDebugSnapshot?.().annotationOverlay?.floatingLabelFrame ?? null;
    });

  await expect
    .poll(
      async () => {
        const receipt = await readReceipt();
        if (!receipt) return 'no-receipt';
        if (receipt.assignmentSubstituted) return 'stand-in-band';
        if (receipt.placedCount === 0) return 'no-placed-callouts';
        return 'ok';
      },
      { timeout: 20_000 }
    )
    .toBe('ok');

  const receipt = await readReceipt();
  if (!receipt) throw new Error('floating label receipt unavailable after convergence');
  const placed = receipt.decisions.filter(
    (decision): decision is PlacedDecision => decision.status === 'placed'
  );
  expect(receipt.candidateCount).toBeGreaterThan(0);
  expect(placed.length).toBe(receipt.placedCount);
  expect(placed.length).toBeGreaterThan(0);
  for (const decision of placed) {
    expect(decision.text.length, `label text for ${decision.featureId}`).toBeGreaterThan(0);
    expect(decision.bounds.xMax).toBeGreaterThan(decision.bounds.xMin);
    expect(decision.bounds.yMax).toBeGreaterThan(decision.bounds.yMin);
    expect(['left', 'right', 'top', 'bottom']).toContain(decision.leader.attachment);
    expect(Number.isFinite(decision.leader.length)).toBe(true);
    expect(decision.leader.length).toBeGreaterThan(0);
  }
  for (let i = 0; i < placed.length; i += 1) {
    for (let j = i + 1; j < placed.length; j += 1) {
      const a = placed[i].bounds;
      const b = placed[j].bounds;
      const overlaps = a.xMin < b.xMax && a.xMax > b.xMin && a.yMin < b.yMax && a.yMax > b.yMin;
      expect(overlaps, `${placed[i].text} overlaps ${placed[j].text}`).toBe(false);
    }
  }
  expect(pageErrors, 'runtime errors while rendering floating callouts').toStrictEqual([]);
});

test('@evidence sequence controls and stacked map height follow the visible content', async ({
  desktopPage,
  applyScenario,
}) => {
  const pageErrors: string[] = [];
  desktopPage.on('pageerror', (error) => pageErrors.push(String(error)));
  desktopPage.on('console', (message) => {
    if (message.type() === 'error') pageErrors.push(message.text());
  });
  await desktopPage.setViewportSize({ width: 1400, height: 900 });
  await desktopPage.evaluate(() => {
    (window as typeof window & { __webglExposeForTests?: boolean }).__webglExposeForTests = true;
  });
  await desktopPage.evaluate((key) => {
    localStorage.setItem(key, JSON.stringify({ canvasMode: 'tracks' }));
  }, sequenceViewMemoryKey('fixture:sequence:e2e3005-sparse-puc19'));
  await applyScenario(sparsePuc19Scenario());
  await expect(desktopPage.getByTestId('sequence-loaded')).toBeVisible();
  await expect(desktopPage.getByTestId('sequence-minimap').locator('canvas')).toBeVisible();
  await desktopPage.getByTestId('sequence-map-placement-vertical').click();
  await expect(desktopPage.getByTestId('sequence-map-surface-layout')).toHaveAttribute(
    'data-layout-orientation',
    'vertical'
  );

  const header = desktopPage.getByTestId('sequence-info-bar');
  await expect(header).toContainText('bp');
  await expect(header.getByTestId('genetic-code-control')).toHaveCount(0);
  await expect(header.getByTestId('lims-register-current-sequence')).toHaveCount(0);
  const registration = header.getByTestId('lims-registration-badge');
  await expect(registration).not.toHaveAttribute('aria-haspopup');
  await expect(desktopPage.getByRole('menuitem', { name: 'Register' })).toHaveCount(0);
  await expect(desktopPage.getByTestId('sequence-view-mode-toggle')).toHaveCount(0);
  await expect(desktopPage.getByTestId('sequence-wrap-mode')).toHaveText('Wrap');
  await expect(desktopPage.getByTestId('sequence-viewer-container')).toHaveAttribute(
    'data-sequence-view-mode',
    '2d'
  );

  const controls = await desktopPage.evaluate(() => {
    const sequence = document.querySelector<HTMLElement>('[data-testid="sequence-pane-controls"]');
    const zoom = document.querySelector<HTMLElement>('.sequence-pane-zoom-control');
    const sync = document.querySelector<HTMLElement>('[data-testid="webgl-sync-lock-toggle"]');
    const layout = document.querySelector<HTMLElement>(
      '[data-testid="sequence-map-surface-layout"]'
    );
    const map = document.querySelector<HTMLElement>('[data-testid="sequence-minimap"]');
    const topology = document.querySelector<HTMLElement>(
      '[data-testid="sequence-minimap-shape-control"]'
    );
    const shell = topology?.getBoundingClientRect();
    const markers = Array.from(topology?.querySelectorAll<HTMLElement>('[data-marker]') ?? []);
    return {
      wrap: sequence ? getComputedStyle(sequence).flexWrap : null,
      zoomBlur: zoom ? getComputedStyle(zoom).backdropFilter : null,
      syncBlur: sync ? getComputedStyle(sync).backdropFilter : null,
      syncBackground: sync ? getComputedStyle(sync).backgroundColor : null,
      layoutHeight: layout?.getBoundingClientRect().height ?? 0,
      mapHeight: map?.getBoundingClientRect().height ?? 0,
      topologyHeight: shell?.height ?? 0,
      topologyBlur: topology ? getComputedStyle(topology).backdropFilter : null,
      topologyMarkers: markers.map((marker) => marker.dataset.marker),
      topologyContainsIcons:
        Boolean(shell) &&
        markers.every((marker) => {
          const icon = marker.querySelector('svg')?.getBoundingClientRect();
          return icon && shell && icon.top >= shell.top + 2 && icon.bottom <= shell.bottom - 2;
        }),
    };
  });
  expect(controls.wrap).toBe('nowrap');
  expect(controls.zoomBlur).toContain('blur(7px)');
  expect(controls.syncBlur).toContain('blur(7px)');
  expect(controls.syncBackground).not.toBe('rgba(0, 0, 0, 0)');
  expect(controls.topologyMarkers).toEqual(['circular', 'stadium', 'linear']);
  expect(controls.topologyHeight).toBeGreaterThan(100);
  expect(controls.topologyHeight).toBeLessThanOrEqual(132);
  expect(controls.topologyBlur).toContain('blur(7px)');
  expect(controls.topologyContainsIcons, 'glass must extend beyond both end icons').toBe(true);
  expect(controls.mapHeight).toBeLessThan(controls.layoutHeight / 2 - 30);

  await applyScenario(puc19Scenario());
  await expect(desktopPage.getByTestId('sequence-loaded')).toBeVisible();
  await desktopPage.getByTestId('sequence-map-placement-vertical').click();
  await expect(desktopPage.getByTestId('sequence-map-surface-layout')).toHaveAttribute(
    'data-layout-orientation',
    'vertical'
  );
  const crowdedMap = desktopPage.getByTestId('sequence-minimap');
  await expect(crowdedMap.locator('canvas')).toBeVisible();
  const crowdedHeight = (await crowdedMap.boundingBox())?.height ?? 0;
  expect(crowdedHeight).toBeGreaterThan(controls.mapHeight + 25);

  const labelBounds = await desktopPage.evaluate(() => {
    const renderer = (
      window as typeof window & {
        __webglRenderer?: {
          getRendererDebugSnapshot?: () => {
            annotationOverlay?: { floatingLabelFrame?: LabelReceipt };
            camera?: {
              cameraDebug?: {
                backboneTargetY: number;
                overviewBackboneTargetY: number;
                detailBackboneTargetY: number;
                fitRatio: number;
              };
            };
          };
        };
      }
    ).__webglRenderer;
    const debug = renderer?.getRendererDebugSnapshot?.();
    const receipt = debug?.annotationOverlay?.floatingLabelFrame;
    const placed =
      receipt?.decisions.filter(
        (decision): decision is PlacedDecision => decision.status === 'placed'
      ) ?? [];
    return {
      count: placed.length,
      top: Math.min(...placed.map((decision) => decision.bounds.yMin)),
      bottom: Math.max(...placed.map((decision) => decision.bounds.yMax)),
      camera: debug?.camera?.cameraDebug,
    };
  });
  expect(labelBounds.count).toBeGreaterThan(0);
  expect(labelBounds.top).toBeGreaterThanOrEqual(0);
  expect(labelBounds.bottom).toBeLessThanOrEqual(crowdedHeight);

  await desktopPage.getByTestId('sequence-map-placement-vertical').click();
  await expect(desktopPage.getByTestId('sequence-map-surface-layout')).toHaveAttribute(
    'data-map-placement',
    'top'
  );
  await expect.poll(async () => (await crowdedMap.boundingBox())?.height ?? 0).toBe(crowdedHeight);

  const handle = desktopPage.getByTestId('sequence-minimap-resize-handle');
  const box = await handle.boundingBox();
  expect(box).not.toBeNull();
  await desktopPage.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
  await desktopPage.mouse.down();
  const mapPlacement = await desktopPage
    .getByTestId('sequence-map-surface-layout')
    .getAttribute('data-map-placement');
  await desktopPage.mouse.move(
    box!.x + box!.width / 2,
    box!.y + box!.height / 2 + (mapPlacement === 'bottom' ? -42 : 42)
  );
  await desktopPage.mouse.up();
  await expect
    .poll(async () => (await crowdedMap.boundingBox())?.height ?? 0)
    .toBeGreaterThan(crowdedHeight + 25);
  expect(pageErrors, 'runtime errors during sequence control interactions').toEqual([]);
});

test('@evidence linear WebGL floating labels stay inside the map pane', async ({
  desktopPage,
  applyScenario,
}) => {
  await desktopPage.setViewportSize({ width: 1400, height: 900 });
  await desktopPage.evaluate(() => {
    (window as typeof window & { __webglExposeForTests?: boolean }).__webglExposeForTests = true;
  });
  await applyScenario(linearPuc19Scenario());
  const map = desktopPage.getByTestId('sequence-minimap');
  await expect(map.locator('canvas')).toBeVisible();
  await expect(map).toHaveAttribute('data-map-shape', 'linear');
  const paneHeight = (await map.boundingBox())?.height ?? 0;
  const labelBounds = await desktopPage.evaluate(() => {
    const renderer = (
      window as typeof window & {
        __webglRenderer?: {
          getRendererDebugSnapshot?: () => {
            annotationOverlay?: { floatingLabelFrame?: LabelReceipt };
          };
        };
      }
    ).__webglRenderer;
    const receipt = renderer?.getRendererDebugSnapshot?.().annotationOverlay?.floatingLabelFrame;
    const placed =
      receipt?.decisions.filter(
        (decision): decision is PlacedDecision => decision.status === 'placed'
      ) ?? [];
    return {
      count: placed.length,
      top: Math.min(...placed.map((decision) => decision.bounds.yMin)),
      bottom: Math.max(...placed.map((decision) => decision.bounds.yMax)),
    };
  });
  expect(labelBounds.count).toBeGreaterThan(0);
  expect(labelBounds.top).toBeGreaterThanOrEqual(0);
  expect(labelBounds.bottom).toBeLessThanOrEqual(paneHeight);
});
