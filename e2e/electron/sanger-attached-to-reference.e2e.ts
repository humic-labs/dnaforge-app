// @electron-lane linux
import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { fileTreeItemByName, test as base } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { e2eSessionHeaders } from './fixtures/session-token';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const SANGER_FIXTURES_DIR = path.join(__dirname, '../../test-fixtures/sanger');
const AB1_FILE_NAME = 'clean-fwd-pPCY505.ab1';

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use, testInfo) => {
    const workspace = createTestWorkspace({ name: 'sanger-reference' });
    const rotated = testInfo.title.includes('origin-rotated');
    const referenceName = rotated ? 'pPCY505-origin-spanning.gb' : 'pPCY505.gb';
    const referencePath = path.join(workspace.dir, referenceName);
    fs.copyFileSync(path.join(SANGER_FIXTURES_DIR, referenceName), referencePath);
    fs.copyFileSync(
      path.join(SANGER_FIXTURES_DIR, AB1_FILE_NAME),
      path.join(workspace.dir, AB1_FILE_NAME)
    );
    workspace.git('add .');
    workspace.git('commit -m "Add Sanger reference and read"');
    try {
      await use({ ...workspace, gbFile: referencePath });
    } finally {
      workspace.cleanup();
    }
  },
});

interface AttachedResult {
  readId: string;
  identity: number;
  wraps: boolean;
  coverageStart: number;
  coverageEnd: number;
  cycleLength: number | null;
  totalColumns: number | null;
}

interface LaneDiagnostics {
  kind: string | null;
  channelStrokes: number;
  curveSegments: number;
  baseGlyphs: number;
  qualityBars: number;
  visibleStart: number;
  visibleEnd: number;
}

async function openReferenceAndRead(page: Page, workspace: TestWorkspace) {
  await page.evaluate(() => {
    (window as unknown as { __webglExposeForTests?: boolean }).__webglExposeForTests = true;
  });
  await fileTreeItemByName(page, path.basename(workspace.gbFile)).dblclick();
  await expect(page.getByTestId('sequence-wrap-mode')).toHaveText('Wrap');
  const refDocumentId = await page.evaluate(
    () =>
      (window as unknown as DesktopTestWindow).__test.getLoadedSequences()
        .activeDocumentId as string
  );
  expect(refDocumentId).toBeTruthy();
  await fileTreeItemByName(page, AB1_FILE_NAME).dblclick();
  await expect(page.getByTestId('shared-sequence-read-viewer')).toBeVisible();
  return { refDocumentId, ab1Path: path.join(workspace.dir, AB1_FILE_NAME) };
}

async function attachAndShowReference(
  page: Page,
  workspace: TestWorkspace,
  apiPort: string
): Promise<AttachedResult> {
  await expect
    .poll(
      async () => {
        let response: Response;
        try {
          response = await fetch(`http://127.0.0.1:${apiPort}/api/tools/alignment/health`, {
            headers: e2eSessionHeaders(),
            signal: AbortSignal.timeout(5_000),
          });
        } catch {
          return false;
        }
        if (!response.ok) throw new Error(`MAFFT health returned HTTP ${response.status}`);
        return (await response.json()).mafft_available as boolean;
      },
      { timeout: 90_000, intervals: [500, 1_000, 2_000] }
    )
    .toBe(true);
  const paths = await openReferenceAndRead(page, workspace);
  const attached = await page.evaluate(async ({ refDocumentId, ab1Path }) => {
    const result = await (window as unknown as DesktopTestWindow).__test.attachReadToReference(
      refDocumentId,
      ab1Path
    );
    return {
      readId: result.read.id as string,
      identity: result.identity as number,
      wraps: result.wraps as boolean,
      coverageStart: result.read.coverageStart as number,
      coverageEnd: result.read.coverageEnd as number,
      cycleLength: (result.read.laneOptions?.cycleLength ?? null) as number | null,
      totalColumns: (result.read.laneOptions?.totalColumns ?? null) as number | null,
    };
  }, paths);
  expect(attached.identity).toBeGreaterThan(0);
  expect(attached.coverageEnd - attached.coverageStart).toBeGreaterThan(50);
  const switched = await page.evaluate(
    (id) => (window as unknown as DesktopTestWindow).__test.setActiveSequenceTab(id),
    paths.refDocumentId
  );
  expect(switched.ok, switched.reason).toBe(true);
  await expect(page.getByTestId('shared-sequence-read-viewer')).toBeVisible();
  await expect(page.getByTestId('sequence-trace-mode')).toHaveText('Sanger traces');
  return attached;
}

async function navigate(page: Page, position: number): Promise<void> {
  await page.waitForFunction(
    () =>
      typeof (window as unknown as DesktopTestWindow).__test?.workspaceViewer?.scrollToBp ===
      'function'
  );
  await page.evaluate(
    (bp) => (window as unknown as DesktopTestWindow).__test.workspaceViewer.scrollToBp(bp),
    position + 1
  );
}

async function showReadBases(page: Page, laneId: string, coverageStart: number): Promise<void> {
  const zoom = page.getByRole('slider', { name: 'Zoom', exact: true });
  await zoom.fill('100');
  await expect(zoom).toHaveValue('100');
  await expect.poll(() => readPixelsPerBase(page)).toBeGreaterThanOrEqual(7);
  const target = coverageStart + 20;
  await page.evaluate(
    (bp) => (window as unknown as DesktopTestWindow).__test.workspaceViewer.scrollToBp(bp),
    target + 1
  );
  await expect
    .poll(async () => {
      const lane = await readLane(page, laneId);
      return Boolean(lane && lane.visibleStart <= target && lane.visibleEnd > target);
    })
    .toBe(true);
}

async function readPixelsPerBase(page: Page): Promise<number> {
  return page.evaluate(() => {
    const runtime = window as unknown as {
      __webglRendererByProduct?: {
        indexed?: { getCurrentPathMapper: () => { pixelsPerBp: number } | null };
      };
    };
    return runtime.__webglRendererByProduct?.indexed?.getCurrentPathMapper()?.pixelsPerBp ?? 0;
  });
}

async function readLane(page: Page, id: string): Promise<LaneDiagnostics | null> {
  return page.evaluate((trackId) => {
    const runtime = window as unknown as {
      __webglRendererByProduct?: {
        indexed?: { getTrackDiagnostics: (id: string) => LaneDiagnostics | null };
      };
    };
    return runtime.__webglRendererByProduct?.indexed?.getTrackDiagnostics(trackId) ?? null;
  }, id);
}

test.describe('Sanger read attached to an ordinary reference in the shared Pixi viewer', () => {
  test('attached read paints at its reference coverage span', async ({
    page,
    workspace,
    sidecarRuntime,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const attached = await attachAndShowReference(page, workspace, sidecarRuntime.apiPort);
    expect(attached.wraps).toBe(false);
    const laneId = `sanger-attached-${attached.readId}`;
    await expect(page.getByTestId('shared-sequence-read-viewer')).toHaveAttribute(
      'data-read-lane-ids',
      laneId
    );
    await showReadBases(page, laneId, attached.coverageStart);
    await expect
      .poll(() => readLane(page, laneId), { timeout: 20_000 })
      .toMatchObject({
        kind: 'sanger',
        channelStrokes: 4,
      });
    await expect
      .poll(async () => (await readLane(page, laneId))?.baseGlyphs ?? 0, { timeout: 20_000 })
      .toBeGreaterThan(0);
    const painted = await readLane(page, laneId);
    expect(painted?.curveSegments).toBeGreaterThan(50);
    expect(painted?.baseGlyphs).toBeGreaterThan(0);
    expect(painted?.qualityBars).toBeGreaterThan(0);
    expect(painted?.visibleStart).toBeLessThan(attached.coverageStart + 20);
    expect(painted?.visibleEnd).toBeGreaterThan(attached.coverageStart + 20);
    expect(errors).toEqual([]);
    await expect(page.getByTestId('shared-sequence-read-error')).toHaveCount(0);

    const viewer = page.getByTestId('shared-sequence-read-viewer');
    const originalWidth = await viewer.evaluate((element) => element.clientWidth);
    await viewer.evaluate((element, width) => {
      element.style.width = `${Math.floor(width / 2)}px`;
    }, originalWidth);
    await expect
      .poll(() => viewer.evaluate((element) => element.clientWidth))
      .toBeLessThan(originalWidth);
    await expect.poll(() => readPixelsPerBase(page)).toBeGreaterThanOrEqual(7);
    await expect
      .poll(async () => (await readLane(page, laneId))?.baseGlyphs ?? 0)
      .toBeGreaterThan(0);
    expect(errors).toEqual([]);
    await expect(page.getByTestId('shared-sequence-read-error')).toHaveCount(0);
  });

  test('origin-rotated reference paints the same read on both sides of the origin', async ({
    page,
    workspace,
    sidecarRuntime,
  }) => {
    const attached = await attachAndShowReference(page, workspace, sidecarRuntime.apiPort);
    expect(attached.wraps).toBe(true);
    expect(attached.cycleLength).not.toBeNull();
    expect(attached.cycleLength).toBe(attached.totalColumns);
    const length = attached.cycleLength!;
    const laneId = `sanger-attached-${attached.readId}`;
    for (const position of [attached.coverageStart + 10, (attached.coverageEnd - 10) % length]) {
      await navigate(page, position);
      await expect
        .poll(() => readLane(page, laneId), { timeout: 20_000 })
        .toMatchObject({
          kind: 'sanger',
          channelStrokes: 4,
        });
    }
    await expect(page.getByTestId('shared-sequence-read-error')).toHaveCount(0);
  });
});
