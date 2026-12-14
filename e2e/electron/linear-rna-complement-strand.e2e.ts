// @electron-lane linux
import { test as base, expect } from './electron-fixtures';
import type { Page } from '@playwright/test';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';

type LinearStrandRenderer = {
  genome?: { name?: string; nucleicAcid?: string };
  sequenceTrack?: {
    retainedLinearNucleotideLayer?: {
      activeOwnerIndex: number;
      owners: Array<{ forwardBases: string; reverseBases: string } | undefined>;
    };
  };
};

type LinearStrandWindow = {
  __test: {
    openFileAndGetDocument: (path: string) => Promise<{ tabId: string; documentId: string } | null>;
    setSequenceViewMode: (documentId: string, mode: '2d' | '1d' | 'tracks') => { ok: boolean };
  };
  __webglRendererByProduct?: { sequence?: LinearStrandRenderer };
  __webglRenderer?: LinearStrandRenderer;
};

const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use: (ws: TestWorkspace) => Promise<void>) => {
    const ws = createTestWorkspace({ name: 'linear-rna-complement-strand', fixture: 'sfgfpMrna' });
    await use(ws);
    ws.cleanup();
  },
});

async function linearStrands(page: Page) {
  return page.evaluate(() => {
    const runtime = window as unknown as LinearStrandWindow;
    const renderer = runtime.__webglRendererByProduct?.sequence ?? runtime.__webglRenderer;
    const layer = renderer?.sequenceTrack?.retainedLinearNucleotideLayer;
    const owner = layer?.owners[layer.activeOwnerIndex];
    return {
      genome: renderer?.genome?.name ?? null,
      nucleicAcid: renderer?.genome?.nucleicAcid ?? null,
      forward: owner ? String(owner.forwardBases) : '',
      reverse: owner ? String(owner.reverseBases) : '',
    };
  });
}

test('the linear view draws an mRNA complement strand with U', async ({
  page,
  workspace,
}) => {
  const opened = await page.evaluate(
    (path) => (window as unknown as LinearStrandWindow).__test.openFileAndGetDocument(path),
    workspace.gbFile
  );
  expect(opened).not.toBeNull();
  await page.evaluate(
    (id) => (window as unknown as LinearStrandWindow).__test.setSequenceViewMode(id, '1d'),
    opened!.documentId
  );

  await expect
    .poll(
      async () => {
        const strands = await linearStrands(page);
        return strands.genome === 'sfGFP_mRNA' ? strands.reverse.length : 0;
      },
      { timeout: 30_000 }
    )
    .toBe(717);

  const strands = await linearStrands(page);
  expect(strands.nucleicAcid).toBe('rna');
  expect(strands.forward.slice(0, 12).toLowerCase()).toBe('augagcaagggc');
  expect(strands.reverse.slice(0, 12).toLowerCase()).toBe('uacucguucccg');
  expect(strands.reverse).not.toMatch(/t/i);
});
