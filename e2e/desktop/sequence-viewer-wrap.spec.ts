import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { test, expect } from './scenario-fixtures';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { withSequenceFile } from '../../apps/desktop/src/test/scenarios/sequence-files';
import { withSequenceTab } from '../../apps/desktop/src/test/scenarios/canvas';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';
import {
  assertCanvasHasContent,
  assertSamplesDiffer,
  sampleCanvasBand,
} from '../helpers/canvas-pixel-assertions';

const FIXTURES_DIR = resolve(__dirname, '../../test-fixtures');

function loadRealFixture(relPath: string) {
  const fullPath = join(FIXTURES_DIR, relPath);
  const gb = readFileSync(fullPath, 'utf8');
  const seq = parseGenBankFull(gb);
  return { gb, seq, path: `/fixtures/${relPath}` };
}

function openSequence(path: string, label: string, seq: ReturnType<typeof parseGenBankFull>) {
  const base: AppScenario = {};
  const documentId = `fixture:sequence:viewer-wrap:${seq.id}`;
  return withSequenceFile(withSequenceTab(base, { documentId, sourcePath: path, label }), {
    documentId,
    sourcePath: path,
    sequence: seq,
  });
}

test.describe('Wrap sequence viewer @scenario', () => {
  test('linear fixture (ecoli-mg1655-region): Wrap renders content', async ({
    desktopPage,
    applyScenario,
  }) => {
    const { seq, path } = loadRealFixture('sequences/linear/ecoli-mg1655-region.gb');
    await applyScenario(openSequence(path, 'ecoli-mg1655-region.gb', seq));

    await desktopPage.waitForSelector('[data-testid="sequence-viewer-container"]', {
      timeout: 10000,
    });
    await expect(desktopPage.getByTestId('sequence-wrap-mode')).toHaveText('Wrap');
    await desktopPage.waitForSelector('[data-testid="sequence-viewer-container"]');

    await assertCanvasHasContent(desktopPage, 'sequence-viewer-container', {
      canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
      minNonBackground: 500,
    });
  });

  test('circular fixture (pUC19): Wrap renders content and the circular flag survives', async ({
    desktopPage,
    applyScenario,
  }) => {
    const { seq, path } = loadRealFixture('sequences/circular/pUC19.gb');
    expect(seq.circular, 'fixture must be circular').toBe(true);
    await applyScenario(openSequence(path, 'pUC19.gb', seq));

    await desktopPage.waitForSelector('[data-testid="sequence-viewer-container"]', {
      timeout: 10000,
    });
    await expect(desktopPage.getByTestId('sequence-wrap-mode')).toHaveText('Wrap');
    await desktopPage.waitForSelector('[data-testid="sequence-viewer-container"]');

    await assertCanvasHasContent(desktopPage, 'sequence-viewer-container', {
      canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
      minNonBackground: 500,
    });
  });

  test('scroll changes rendered content (ecoli-mg1655-region)', async ({
    desktopPage,
    applyScenario,
  }) => {
    const { seq, path } = loadRealFixture('sequences/linear/ecoli-mg1655-region.gb');
    await applyScenario(openSequence(path, 'ecoli-mg1655-region.gb', seq));

    await expect(desktopPage.getByTestId('sequence-wrap-mode')).toHaveText('Wrap');
    await desktopPage.waitForSelector('[data-testid="sequence-viewer-container"]');

    const scrollContainer = desktopPage.getByTestId('sequence-scroll-container');
    const scrollTop = () => scrollContainer.evaluate((el) => el.scrollTop);
    const initialScrollTop = await scrollTop();
    const before = await sampleCanvasBand(desktopPage, 'sequence-viewer-container', {
      canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
    });
    await scrollContainer.evaluate((el) => {
      el.scrollTop += 2000;
      el.dispatchEvent(new Event('scroll'));
    });
    await expect.poll(scrollTop).toBeGreaterThan(initialScrollTop);
    await expect
      .poll(
        async () =>
          (
            await sampleCanvasBand(desktopPage, 'sequence-viewer-container', {
              canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
            })
          ).hash
      )
      .not.toBe(before.hash);

    const after = await sampleCanvasBand(desktopPage, 'sequence-viewer-container', {
      canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
    });
    expect(after.nonBackground, 'after-scroll content').toBeGreaterThan(100);
    assertSamplesDiffer(before, after);
  });

  test('click and drag complete without blanking the Wrap canvas (ecoli-mg1655-region)', async ({
    desktopPage,
    applyScenario,
  }) => {
    const { seq, path } = loadRealFixture('sequences/linear/ecoli-mg1655-region.gb');
    await applyScenario(openSequence(path, 'ecoli-mg1655-region.gb', seq));
    await expect(desktopPage.getByTestId('sequence-wrap-mode')).toHaveText('Wrap');
    await desktopPage.waitForSelector('[data-testid="sequence-viewer-container"]');

    const viewer = desktopPage.locator('[data-testid="sequence-viewer-container"]');
    const box = await viewer.boundingBox();
    if (!box) throw new Error('viewer bounding box missing');

    await desktopPage.mouse.click(box.x + 200, box.y + box.height / 2);
    await desktopPage.mouse.move(box.x + 200, box.y + box.height / 2);
    await desktopPage.mouse.down();
    await desktopPage.mouse.move(box.x + 400, box.y + box.height / 2);
    await desktopPage.mouse.up();

    await assertCanvasHasContent(desktopPage, 'sequence-viewer-container', {
      canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
      minNonBackground: 100,
    });
  });
});
