import { test, expect, type GenomeName } from './harness-fixtures';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

interface ContentExpectation {
  id: string;
  fixture: GenomeName;
  zoomStart: number;
  scrollTopStart?: number;
  minAnnotationLines: number;
  minCdsLines?: number;
  minComplementLines: number;
  minTotalAnnotations: number;
}

const CASES: ContentExpectation[] = [
  {
    id: 'puc19-z25',
    fixture: 'puc19',
    zoomStart: 25,
    minAnnotationLines: 200,
    minComplementLines: 200,
    minTotalAnnotations: 800,
    minCdsLines: 100,
  },
  {
    id: 'puc19-z75',
    fixture: 'puc19',
    zoomStart: 75,
    minAnnotationLines: 80,
    minComplementLines: 80,
    minTotalAnnotations: 200,
    minCdsLines: 50,
  },
  {
    id: 'chr1-z75',
    fixture: 's288c_chr1',
    zoomStart: 75,
    scrollTopStart: 50_000,
    minAnnotationLines: 500,
    minComplementLines: 500,
    minTotalAnnotations: 800,
  },
  {
    id: 'chr1-z25',
    fixture: 's288c_chr1',
    zoomStart: 25,
    scrollTopStart: 50_000,
    minAnnotationLines: 300,
    minComplementLines: 300,
    minTotalAnnotations: 500,
  },
  {
    id: 'chr4-z75',
    fixture: 's288c_chr4',
    zoomStart: 75,
    scrollTopStart: 100_000,
    minAnnotationLines: 2000,
    minComplementLines: 2000,
    minTotalAnnotations: 5000,
  },
  {
    id: 'chr4-z25',
    fixture: 's288c_chr4',
    zoomStart: 25,
    scrollTopStart: 100_000,
    minAnnotationLines: 1000,
    minComplementLines: 1000,
    minTotalAnnotations: 2000,
  },
  {
    id: 'ecoli-z75',
    fixture: 'ecoli',
    zoomStart: 75,
    scrollTopStart: 200_000,
    minAnnotationLines: 5000,
    minComplementLines: 5000,
    minTotalAnnotations: 10000,
  },
];

interface ContentReport {
  totalLines: number;
  annotationLineCount: number;
  cdsLineCount: number;
  forwardOrfLineCount: number;
  reverseOrfLineCount: number;
  complementLineCount: number;
  totalAnnotations: number;
  totalCdsLanes: number;
  totalForwardOrfs: number;
  totalReverseOrfs: number;
  sequenceLength: number;
  isCircular: boolean;
}

test.describe('canvas content presence @canvas-content', () => {
  for (const c of CASES) {
    test(`${c.id} renders required content categories`, async ({ harness, page }) => {
      await harness.open(c.fixture, { zoomStart: c.zoomStart });
      if (c.scrollTopStart !== undefined) {
        await page.evaluate((target) => {
          const el = document.querySelector<HTMLElement>(
            '[data-testid="sequence-scroll-container"]'
          );
          if (el) el.scrollTop = target;
        }, c.scrollTopStart);
        await harness.wait(300);
      }
      await page.waitForFunction(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        () => typeof (window as unknown as DesktopTestWindow).__canvasContentReport === 'object',
        null,
        { timeout: 10000 }
      );

      const report: ContentReport = await page.evaluate(
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        () =>
          (window as unknown as DesktopTestWindow).__canvasContentReport as unknown as ContentReport
      );

      // eslint-disable-next-line no-console
      console.log(`[${c.id}] report:`, JSON.stringify(report));

      expect(report.totalLines, `[${c.id}] totalLines should be > 0`).toBeGreaterThan(0);

      expect(
        report.annotationLineCount,
        `[${c.id}] annotationLineCount=${report.annotationLineCount}, expected ≥ ${c.minAnnotationLines}. ` +
          `If this drops to a tiny number, layout is dropping annotations from off-viewport rows.`
      ).toBeGreaterThanOrEqual(c.minAnnotationLines);

      expect(
        report.totalAnnotations,
        `[${c.id}] totalAnnotations=${report.totalAnnotations}, expected ≥ ${c.minTotalAnnotations}.`
      ).toBeGreaterThanOrEqual(c.minTotalAnnotations);

      expect(
        report.complementLineCount,
        `[${c.id}] complementLineCount=${report.complementLineCount}, expected ≥ ${c.minComplementLines}. ` +
          `If this drops sharply, the renderer is producing skeleton rows without complement strings.`
      ).toBeGreaterThanOrEqual(c.minComplementLines);

      if (c.minCdsLines !== undefined) {
        expect(
          report.cdsLineCount,
          `[${c.id}] cdsLineCount=${report.cdsLineCount}, expected ≥ ${c.minCdsLines}.`
        ).toBeGreaterThanOrEqual(c.minCdsLines);
      }
    });
  }
});
