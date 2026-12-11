import { expect, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseGenBankFull } from '../../../packages/core/sequence-utils/src/parsers/genbank';
import { mountRendererWorkspace } from '../helpers/renderer-workspace-mount';
import { parseWorkspaceArtifact } from '../../../apps/desktop/src/db/workspace-artifact-parser';
import type { useDesignStore } from '../../../apps/desktop/src/features/design/store';
import type { SequenceDesign } from '../../../apps/desktop/src/features/design/types';

const referencePath = join(
  __dirname,
  '../../../apps/desktop/resources/sample-workspaces/standard-samples/workspace/sequences/genomes/scerevisiae-s288c/chrMT/chrMT.gb'
);
const sourceSha256 = '1bf87a2d61082d4aac3e83b07aa1cfa96b46408d08726f5043e5ba877cf35922';
const fileName = 'Yeast mitochondrial reference.wpdesign.json';
type TracksBridge = {
  getDesignStore: () => Pick<
    ReturnType<typeof useDesignStore.getState>,
    'createDesign' | 'addRegion' | 'designs'
  >;
  createDesignArtifactForTest(input: {
    workspaceRoot: string;
    design: SequenceDesign;
    fileName: string;
  }): Promise<{ artifact: { path: string } | null; binding: { path: string } | null }>;
};

export async function saveReferenceTracksView(page: Page, workspaceRoot: string) {
  const source = readFileSync(referencePath);
  expect(createHash('sha256').update(source).digest('hex')).toBe(sourceSha256);
  const reference = parseGenBankFull(source.toString('utf8'));
  expect(reference.sequence.length).toBe(85_779);
  const path = await page.evaluate(
    async ({ workspaceRoot, sequence, fileName }) => {
      const bridge = (window as unknown as { __test: TracksBridge }).__test;
      const store = bridge.getDesignStore();
      const id = store.createDesign('Yeast mitochondrial reference');
      store.addRegion(id, {
        sourceSequenceId: 'NC_001224',
        sourceSequenceName: 'Saccharomyces cerevisiae S288C mitochondrion',
        sourceStart: 0,
        sourceEnd: sequence.length,
        sourceIsCircular: true,
        sequence,
        annotations: [],
      });
      const design = bridge.getDesignStore().designs[id];
      const { artifact, binding } = await bridge.createDesignArtifactForTest({
        workspaceRoot,
        design,
        fileName,
      });
      if (!artifact || artifact.path !== binding?.path)
        throw Error('Missing saved Tracks document');
      return artifact.path;
    },
    { workspaceRoot, sequence: reference.sequence, fileName }
  );
  expect(basename(path)).toBe(fileName);
  const bytes = readFileSync(path);
  const document = parseWorkspaceArtifact(bytes.toString('utf8'));
  if (document.kind !== 'assembly-design' || !document.design)
    throw Error('Missing saved Tracks reference');
  expect(document.design.regions).toHaveLength(1);
  expect(
    document.design.regions[0].sequence === reference.sequence,
    'the saved view retains every source base unchanged'
  ).toBe(true);
  expect(document.design.spacers).toEqual([]);
  expect(document.design.designPrimers).toEqual([]);
  expect(document.design.assemblyResult).toBeUndefined();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await mountRendererWorkspace(page, workspaceRoot);
  return { fileName, path, bytes };
}
