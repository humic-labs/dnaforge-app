// @electron-lane linux
import * as fs from 'node:fs';
import * as path from 'node:path';
import { expect } from '@playwright/test';
import { fileTreeItemByName, test as base } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';

const AB1_FILE_NAME = 'clean-fwd-pPCY505.ab1';
const AB1_FIXTURE = path.join(__dirname, '../../test-fixtures/sanger', AB1_FILE_NAME);
const SHORT_QUALITY_NAME = 'short-quality.ab1';

function withShortQuality(source: Buffer): Buffer {
  const copy = Buffer.from(source);
  const directoryCount = copy.readUInt32BE(18);
  const directoryOffset = copy.readUInt32BE(26);
  for (let index = 0; index < directoryCount; index += 1) {
    const entry = directoryOffset + index * 28;
    if (copy.toString('ascii', entry, entry + 4) !== 'PCON' || copy.readUInt32BE(entry + 4) !== 2) {
      continue;
    }
    const count = copy.readUInt32BE(entry + 12);
    if (count <= 5 || copy.readUInt32BE(entry + 16) !== count) {
      throw new Error('Expected a byte per quality value in the AB1 fixture.');
    }
    copy.writeUInt32BE(count - 1, entry + 12);
    copy.writeUInt32BE(count - 1, entry + 16);
    return copy;
  }
  throw new Error('The AB1 fixture has no primary quality entry.');
}

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'sanger-trace' });
    fs.copyFileSync(AB1_FIXTURE, path.join(workspace.dir, AB1_FILE_NAME));
    fs.writeFileSync(
      path.join(workspace.dir, SHORT_QUALITY_NAME),
      withShortQuality(fs.readFileSync(AB1_FIXTURE))
    );
    workspace.git('add .');
    workspace.git('commit -m "Add Sanger trace"');
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

test.describe('DNA-5 / chromatogram lane — real Electron', () => {
  test('refuses an AB1 with short quality and opens a valid read without rewriting either file', async ({
    page,
    workspace,
  }) => {
    const malformedPath = path.join(workspace.dir, SHORT_QUALITY_NAME);
    const validPath = path.join(workspace.dir, AB1_FILE_NAME);
    const malformedBefore = fs.readFileSync(malformedPath);
    const validBefore = fs.readFileSync(validPath);

    await fileTreeItemByName(page, SHORT_QUALITY_NAME).dblclick();
    await expect(page.getByTestId('shared-sequence-read-error')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('shared-sequence-read-viewer').locator('canvas')).toHaveCount(0);

    await fileTreeItemByName(page, AB1_FILE_NAME).dblclick();
    await expect(
      page
        .getByTestId('shared-sequence-read-viewer')
        .getByTestId('indexed-genome-webgl-map')
        .locator('canvas')
    ).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('shared-sequence-read-error')).not.toBeVisible();
    expect(fs.readFileSync(malformedPath)).toEqual(malformedBefore);
    expect(fs.readFileSync(validPath)).toEqual(validBefore);
  });

  test('a real AB1 paints four channels, quality, and called bases in the shared Pixi viewer', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.evaluate(() => {
      (window as unknown as { __webglExposeForTests?: boolean }).__webglExposeForTests = true;
    });
    await fileTreeItemByName(page, AB1_FILE_NAME).dblclick();
    await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 15000 });
    const viewer = page.getByTestId('shared-sequence-read-viewer');
    await expect(viewer).toBeVisible();
    await expect(viewer.getByTestId('indexed-genome-webgl-map').locator('canvas')).toBeVisible();
    const laneId = (await viewer.getAttribute('data-read-lane-ids'))?.split(',')[0] ?? '';
    expect(laneId).toMatch(/^sanger-direct-/);
    const diagnostics = () =>
      page.evaluate((id) => {
        const runtime = window as unknown as {
          __webglRendererByProduct?: {
            indexed?: {
              getTrackDiagnostics: (trackId: string) => {
                kind: string | null;
                paintCount: number;
                channelStrokes: number;
                curveSegments: number;
                qualityBars: number;
                baseGlyphs: number;
                visibleStart: number;
                visibleEnd: number;
              } | null;
            };
          };
        };
        return runtime.__webglRendererByProduct?.indexed?.getTrackDiagnostics(id) ?? null;
      }, laneId);
    await expect.poll(diagnostics, { timeout: 20_000 }).toMatchObject({
      kind: 'sanger',
      channelStrokes: 4,
    });
    const painted = await diagnostics();
    expect(painted?.paintCount).toBeGreaterThan(0);
    expect(painted?.curveSegments).toBeGreaterThan(50);
    expect(painted?.qualityBars).toBeGreaterThan(0);
    expect(painted?.baseGlyphs).toBeGreaterThan(0);
    const coloredPixels = await viewer
      .getByTestId('indexed-genome-webgl-map')
      .locator('canvas')
      .evaluate((canvas: HTMLCanvasElement) => {
        const scratch = document.createElement('canvas');
        scratch.width = canvas.width;
        scratch.height = canvas.height;
        const context = scratch.getContext('2d', { willReadFrequently: true });
        if (!context) return 0;
        context.drawImage(canvas, 0, 0);
        const rgba = context.getImageData(0, 0, scratch.width, scratch.height).data;
        let colored = 0;
        for (let offset = 0; offset < rgba.length; offset += 4) {
          const red = rgba[offset];
          const green = rgba[offset + 1];
          const blue = rgba[offset + 2];
          if (Math.max(red, green, blue) - Math.min(red, green, blue) > 60) colored += 1;
        }
        return colored;
      });
    expect(coloredPixels).toBeGreaterThan(20);
    await page.evaluate(() => {
      const bridge = (
        window as unknown as {
          __test?: { workspaceViewer?: { scrollToBp?: (position: number) => void } };
        }
      ).__test?.workspaceViewer;
      if (!bridge?.scrollToBp) throw new Error('sequence navigation bridge is unavailable');
      bridge.scrollToBp(100);
    });
    await expect
      .poll(async () => {
        const current = await diagnostics();
        return current && current.visibleStart <= 99 && current.visibleEnd > 99;
      })
      .toBe(true);
    expect(pageErrors).toEqual([]);
    await expect(page.getByTestId('shared-sequence-read-error')).toHaveCount(0);
  });
});
