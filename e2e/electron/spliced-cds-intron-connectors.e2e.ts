// @electron-lane linux
/* eslint-disable @typescript-eslint/no-explicit-any */
import { jsonAttachment } from '../helpers/test-attachments';
import { basename } from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
import { test as base, expect, fileTreeItemByName } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { scrollWrapToPosition, wrapNucleotidePoints } from '../helpers/wrap-viewer';
import type { CanvasTestBridge } from '../../packages/core/workspace-editor/src/canvas-test-bridge';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const test = base.extend<{ strand: 1 | -1; workspace: TestWorkspace }>({
  strand: [1, { option: true }],
  workspace: async ({ strand }, use) => {
    const workspace = createTestWorkspace({ fixture: 'circularOriginSpanningSplicedCDS' });
    const location = strand === 1 ? 'join(13..36,61..84)' : 'complement(join(13..36,61..84))';
    const bounds = strand === 1 ? '13..84' : 'complement(13..84)';
    workspace.editFile(
      workspace
        .readFile()
        .replace(
          '     CDS             join(451..558,101..250)',
          `     gene            ${bounds}\n                     /gene="OriginSpanGene"\n` +
            `     mRNA            ${location}\n                     /gene="OriginSpanGene"\n` +
            `     CDS             ${location}\n                     /gene="OriginSpanGene"`
        )
    );
    workspace.git('add .');
    workspace.git('commit -m "Set up the complete gene, transcript and CDS stack"');
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

async function openFixture(page: Page, workspace: TestWorkspace) {
  await page.evaluate(
    () => ((window as unknown as CanvasTestBridge).__canvasDrawnRowDiagnostics = true)
  );
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  await expect(page.getByTestId('sequence-canvas-interactive')).toBeVisible();
  await page.getByTestId('toolbar-zoom-display').click();
  await expect
    .poll(() =>
      page.evaluate(() => (window as unknown as DesktopTestWindow).__canvasContentReport?.zoomLevel)
    )
    .toBe(100);
}

async function assertOneLowerConnection(
  page: Page,
  info: TestInfo,
  gap: { start: number; end: number; bp: number; name: string },
  navigate = true
) {
  if (navigate) await scrollWrapToPosition(page, gap.bp + 1);
  await wrapNucleotidePoints(page, [gap.bp + 1]);
  let receipt: any;
  await expect
    .poll(
      async () => {
        receipt = await page.evaluate((gap) => {
          const w = window as unknown as CanvasTestBridge;
          const diagnostics = (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics;
          const anchor = diagnostics.viewportAnchor();
          const geometry = diagnostics.layoutGeometry();
          const frame = w.__canvasLastDrawnFrame;
          const relatedAnnotations = diagnostics
            .assemblyDisplay()
            .annotations.filter((annotation: any) => annotation.name === gap.name);
          const annotationTracksVisible =
            geometry.config.showAnnotations &&
            geometry.config.showTranslation &&
            relatedAnnotations.some((annotation: any) => annotation.type === 'gene') &&
            relatedAnnotations.some((annotation: any) => annotation.type === 'CDS');
          if (!frame?.intronConnectors || Math.abs(frame.scrollTop - anchor.scrollTop) > 0.5)
            return null;
          const rows = geometry.rows.filter(
            (row: any) =>
              row.startPos <= gap.bp &&
              row.endPos > gap.bp &&
              row.annotationLaneCount > 0 &&
              row.cds?.some((cds: any) => cds.name === gap.name) &&
              frame.rows.some(
                (submitted) =>
                  submitted.index === row.lineIndex &&
                  Math.abs(submitted.sequenceY - (row.paintedTracks.sequenceY - anchor.scrollTop)) <
                    0.5
              )
          );
          const visibleRows = rows.filter((row: any) => {
            const strokes = frame.intronConnectors!.filter(
              (stroke) =>
                stroke.lineIndex === row.lineIndex &&
                stroke.intronStart === gap.start &&
                stroke.intronEnd === gap.end
            );
            return strokes.some((stroke) => stroke.y > 40 && stroke.y < anchor.height - 40);
          });
          if (!visibleRows.length) return null;
          const canvas = document.querySelector<HTMLCanvasElement>(
            '[data-testid="sequence-canvas-main"]'
          );
          const renderedWithWebgl2 = Boolean(canvas?.getContext('webgl2'));
          const rowIds = visibleRows.map((row: any) => row.lineIndex);
          const strokes = frame.intronConnectors.filter(
            (stroke) =>
              rowIds.includes(stroke.lineIndex) &&
              stroke.intronStart === gap.start &&
              stroke.intronEnd === gap.end
          );
          return {
            zoom: (window as unknown as DesktopTestWindow).__canvasContentReport?.zoomLevel,
            mode: w.__canvasRenderMode,
            renderedWithWebgl2,
            annotationTracksVisible,
            relatedAnnotations: relatedAnnotations.map((annotation: any) => ({
              name: annotation.name,
              type: annotation.type,
              start: annotation.start,
              end: annotation.end,
              segments: annotation.segments,
            })),
            anchor,
            rows: visibleRows.map((row: any) => ({
              lineIndex: row.lineIndex,
              startPos: row.startPos,
              endPos: row.endPos,
              annotationLaneCount: row.annotationLaneCount,
              cds: row.cds,
            })),
            strokes,
            valid:
              renderedWithWebgl2 &&
              annotationTracksVisible &&
              rowIds.every((index: number) => {
                const rowStrokes = strokes.filter((stroke) => stroke.lineIndex === index);
                return (
                  rowStrokes.length === 1 &&
                  rowStrokes[0].source === 'amino-acid' &&
                  rowStrokes[0].annotationName === gap.name
                );
              }),
          };
        }, gap);
        return receipt?.valid === true;
      },
      {
        message:
          'Every submitted row must have exactly one intron connection across the full gene/CDS/AA stack',
      }
    )
    .toBe(true);
  await info.attach(`intron-full-stack-${gap.name}-${receipt.zoom}`, jsonAttachment(receipt, 2));
  await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
}

for (const strand of [1, -1] as const) {
  test.describe(`complete spliced feature stack, strand ${strand}`, () => {
    test.use({ strand });
    test('nucleotide detail emits only the lower connection across gene, mRNA and CDS', async ({
      page,
      workspace,
    }, info) => {
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await openFixture(page, workspace);
      await assertOneLowerConnection(page, info, {
        start: 36,
        end: 60,
        bp: 42,
        name: 'OriginSpanGene',
      });
      expect(errors).toEqual([]);
    });
  });
}

const genomeTest = base.extend<{ genomeFixture: 'mg1655Complete'; workspace: TestWorkspace }>({
  genomeFixture: ['mg1655Complete', { option: true }],
  workspace: async ({ genomeFixture }, use) => {
    const workspace = createTestWorkspace({ fixture: genomeFixture });
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

genomeTest(
  'real MG1655 insN keeps one lower connection at maximum and fractional detail zoom after scrolling',
  async ({ page, workspace }, info) => {
    info.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await openFixture(page, workspace);
    const gap = { start: 270540, end: 271763, bp: 271000, name: 'insN' };
    await assertOneLowerConnection(page, info, gap);
    const slider = page.getByTestId('sequence-pane-zoom-slider');
    await slider.focus();
    let zoom = 100;
    while (zoom > 58.45) {
      await slider.press(zoom > 68.5 ? 'PageDown' : 'ArrowLeft');
      const lowered = await page.waitForFunction((previous) => {
        const level = (window as unknown as DesktopTestWindow).__canvasContentReport?.zoomLevel;
        return typeof level === 'number' && level < previous ? level : null;
      }, zoom);
      zoom = (await lowered.jsonValue()) as number;
    }
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as unknown as DesktopTestWindow).__canvasContentReport?.zoomLevel
        )
      )
      .toBeCloseTo(58.4, 1);
    await assertOneLowerConnection(page, info, gap);
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.viewportAnchor()
              .zooming
        )
      )
      .toBe(false);
    const before = await page.evaluate(
      () =>
        (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.viewportAnchor()
          .scrollTop
    );
    await page.getByTestId('sequence-scroll-container').evaluate((element) => {
      element.scrollTop += 180;
      element.dispatchEvent(new Event('scroll'));
    });
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics.viewportAnchor()
              .scrollTop
        )
      )
      .not.toBe(before);
    await assertOneLowerConnection(page, info, gap, false);
    expect(errors).toEqual([]);
    await expect(page.getByTestId('sequence-render-error')).toHaveCount(0);
  }
);
