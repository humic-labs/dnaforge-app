// @electron-lane linux
import { test as base, expect, fileTreeItemByName } from './electron-fixtures';
import { createTestWorkspace } from './fixtures/git-workspace';
import { basename } from 'path';

const test = base.extend<{ workspace: ReturnType<typeof createTestWorkspace> }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({
      name: 'benchling-colors',
      fixture: 's288cBenchlingChromosome',
    });
    await use(ws);
    ws.cleanup();
  },
});

test.describe('Benchling annotation-type resolver', () => {
  test('a Benchling chromosome opens with varied annotation colors, not one gray', async ({
    page,
    workspace,
  }) => {
    const row = fileTreeItemByName(page, basename(workspace.gbFile));
    await expect(row).toHaveAttribute('data-document-availability', /^(ready|needs-index)$/);
    await row.dblclick();

    await page.waitForFunction(
      () => {
        const store = (
          window as unknown as {
            __test?: {
              getLoadedSequences?: () => {
                activeDocumentId: string | null;
                sequences: Array<{ documentId: string; annotationCount: number }>;
              };
            };
          }
        ).__test?.getLoadedSequences?.();
        return Boolean(
          store?.sequences.some(
            (sequence) =>
              sequence.documentId === store.activeDocumentId && sequence.annotationCount > 50
          )
        );
      },
      undefined,
      { timeout: 30000 }
    );

    const report = await page.evaluate(() => {
      const bridge = (
        window as unknown as {
          __test: {
            getLoadedSequences: () => { activeDocumentId: string | null };
            getSequenceStore: () => { getSequence: (documentId: string) => unknown };
          };
        }
      ).__test;
      const documentId = bridge.getLoadedSequences().activeDocumentId;
      if (!documentId) throw new Error('No active sequence document');
      const seq = bridge.getSequenceStore().getSequence(documentId) as {
        annotations: Array<{ type: string; color?: string }>;
      };
      const colors = new Set<string>();
      const types = new Set<string>();
      for (const a of seq.annotations) {
        if (a.color) colors.add(a.color);
        types.add(a.type);
      }
      return {
        annotationCount: seq.annotations.length,
        distinctColors: colors.size,
        types: [...types],
      };
    });

    expect(report.annotationCount, 'the chromosome must load its annotations').toBeGreaterThan(50);
    expect(
      report.distinctColors,
      `Benchling chromosome must color with variety, got ${report.distinctColors} distinct colors over ${report.annotationCount} annotations (types: ${report.types.join(', ')})`
    ).toBeGreaterThanOrEqual(4);
    expect(report.types, 'CDS recovered from "<gene> CDS" labels').toContain('CDS');
    expect(report.types, 'telomeres recovered from "TEL.." labels').toContain('telomere');
    expect(report.types, 'ARS/origins recovered from "Autonomously Replicating" labels').toContain(
      'rep_origin'
    );
    expect(report.types.length, 'more than one feature type present').toBeGreaterThan(3);
  });
});
