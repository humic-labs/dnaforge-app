// @electron-lane linux
import { pngAttachment } from '../helpers/test-attachments';
import { copyFileSync, readFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { test, expect } from './electron-fixtures';
import { withLocalMcpGrant } from './helpers/mcp-stdio-launch';
import { callStdioTool, currentCatalogPathForEntity } from './helpers/accepted-assembly-mcp';
import { waitForPackagedSequence } from './helpers/workspace-file-tree-readiness';

let ownedSourceDirectory: string | null = null;
test.afterEach(() => {
  if (ownedSourceDirectory) {
    rmSync(ownedSourceDirectory, { recursive: true, force: true });
    ownedSourceDirectory = null;
  }
});

const EXPECTED = 'f951b073559ac0e4d77222a8d9c5cf852a1ec159b8f3ede5a0860c9089c8a7b5';
type Primer = {
  id: string;
  sequence: string;
  tm: number;
  pbs: { length: number };
  overhang: { length: number };
};
type Design = {
  designId: string;
  composedSequence: string;
  version: number;
  validationErrorCount: number;
  primers: Array<{ forward: Primer; reverse: Primer }>;
};

test('a create-entity agent completes the reported RAD51 Gibson assembly with native lineage', async ({
  page,
  workspace,
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const samples = resolve(
    __dirname,
    '../..',
    'apps/desktop/resources/sample-workspaces/standard-samples/workspace/sequences'
  );
  ownedSourceDirectory = mkdtempSync(join(homedir(), '.waypoint-test', 'rad51-source-'));
  const backbone = join(ownedSourceDirectory, 'pRS426-source.gb');
  const chromosome = join(ownedSourceDirectory, 'chrV-source.gb');
  copyFileSync(join(samples, 'plasmids/yeast-shuttle/pRS426/pRS426.gb'), backbone);
  copyFileSync(join(samples, 'genomes/scerevisiae-s288c/chr05-V/chr05-V.gb'), chromosome);
  const externalDirectory = join(workspace.dir, 'external-tool-path');
  mkdirSync(externalDirectory);
  const stray = join(externalDirectory, 'pRS426-source.gb');
  copyFileSync(join(samples, 'plasmids/yeast-shuttle/pRS426/pRS426.gb'), stray);
  const strayBytes = readFileSync(stray);
  const folders = await page.evaluate(() => window.__test!.getWorkspaceFoldersForTest());
  const destination = folders.find((folder) => folder.path === workspace.dir);
  expect(destination).toBeDefined();
  const calls: unknown[] = [];
  const client = new Client({ name: 'rad51-create-only-regression', version: '1.0.0' });
  await withLocalMcpGrant(
    page,
    client,
    async () => {
      const call = async <T>(name: string, args: Record<string, unknown>) => {
        const result = await callStdioTool<T>(client, name, args);
        calls.push({ name, args, result });
        return result;
      };
      const vector = await call<{ documentId: string }>('import_sequence', {
        sourcePath: backbone,
        open: false,
      });
      const yeast = await call<{ documentId: string }>('import_sequence', {
        sourcePath: chromosome,
        open: false,
      });
      const created = await call<{ designId: string }>('create_design', {
        name: 'RAD51-native-regression',
        assemblyMethod: 'gibson',
        destinationProject: destination!.name,
        open: true,
      });
      const designId = created.designId;
      await call('add_design_region', {
        designId,
        documentId: vector.documentId,
        start: 2112,
        end: 2003,
        wraps: true,
      });
      await call('add_design_region', {
        designId,
        documentId: yeast.documentId,
        start: 349347,
        end: 351697,
      });
      await call('draft_design_assembly', { designId });
      let design = await call<Design>('get_design', { designId });
      expect(design.validationErrorCount).toBe(0);
      for (const pair of design.primers)
        for (const primer of [pair.forward, pair.reverse])
          expect(Math.abs(primer.tm - 60)).toBeLessThanOrEqual(3);
      expect(
        design.primers.map((pair) => [pair.forward.overhang.length, pair.reverse.overhang.length])
      ).toEqual([
        [0, 0],
        [30, 30],
      ]);
      for (const [fragmentIndex, direction, length] of [
        [0, 'forward', 32],
        [0, 'reverse', 30],
        [1, 'forward', 46],
        [1, 'reverse', 33],
      ] as const) {
        await call('set_primer_pbs_length', {
          designId,
          fragmentIndex,
          direction,
          length,
          expectedDesignVersion: design.version,
        });
        design = await call<Design>('get_design', { designId });
      }
      expect(
        design.primers.map((pair) => [pair.forward.pbs.length, pair.reverse.pbs.length])
      ).toEqual([
        [32, 30],
        [46, 33],
      ]);
      const preview = await call<{
        canFinalize: boolean;
        previewFingerprint: string;
        sources: Array<{ checksum: string | null }>;
        productSequenceChecksum: string;
      }>('preview_finalize_design_assembly', { designId, expectedDesignVersion: design.version });
      expect(preview.canFinalize, JSON.stringify(preview)).toBe(true);
      expect(preview.sources).toHaveLength(2);
      expect(preview.sources.every((source) => Boolean(source.checksum))).toBe(true);
      expect(preview.productSequenceChecksum.replace(/^sha256:/, '')).toBe(
        createHash('sha256').update(design.composedSequence).digest('hex')
      );
      expect(createHash('sha256').update(design.composedSequence.toUpperCase()).digest('hex')).toBe(
        EXPECTED
      );
      const finalized = await call<{
        constructId: string;
        acceptedAssemblyVersionId: string;
        productPath: string;
        productGenBankPath?: string;
      }>('finalize_design_assembly', {
        designId,
        expectedDesignVersion: design.version,
        previewFingerprint: preview.previewFingerprint,
        idempotencyKey: 'rad51-native-finalization',
      });
      const accepted = await call<{ immutable: boolean; acceptedAssembly: unknown }>(
        'get_accepted_assembly',
        {
          acceptedAssemblyVersionId: finalized.acceptedAssemblyVersionId,
          constructId: finalized.constructId,
        }
      );
      expect(accepted.immutable).toBe(true);
      const acceptedJson = JSON.stringify(accepted);
      for (const pair of design.primers)
        for (const primer of [pair.forward, pair.reverse])
          expect(acceptedJson).toContain(primer.sequence);
      const lineage = await call<{
        lineage: {
          nodes: Array<{ kind: string; checksum?: string | null }>;
          warnings: Array<{ code: string }>;
        };
      }>('get_construct_lineage', { constructId: finalized.constructId });
      await test.info().attach('rad51-finalization-readback', {
        body: Buffer.from(JSON.stringify({ calls, lineage })),
        contentType: 'application/json',
      });
      expect(lineage.lineage.nodes.map((node) => node.kind)).toEqual(
        expect.arrayContaining([
          'source_sequence_version',
          'product_sequence_version',
          'accepted_assembly_version',
          'artifact',
        ])
      );
      expect(
        lineage.lineage.nodes
          .filter((node) => node.kind === 'source_sequence_version')
          .map((node) => node.checksum)
          .sort()
      ).toEqual(preview.sources.map((source) => source.checksum).sort());
      expect(
        lineage.lineage.warnings.every((warning) => warning.code === 'legacy_source_identity')
      ).toBe(true);
      const registry = await call<{ eventSeq: number }>('lims_query_registry_summaries', {
        nameLike: 'RAD51-native-regression',
      });
      expect(registry.eventSeq).toBeGreaterThan(0);
      const strayProduct = (await waitForPackagedSequence(workspace.dir, stray)).product;
      expect(existsSync(strayProduct)).toBe(true);
      expect(readFileSync(strayProduct)).toEqual(strayBytes);
      const packageRoot = await currentCatalogPathForEntity(page, finalized.constructId);
      expect(packageRoot).toBeTruthy();
      const manifest = JSON.parse(
        readFileSync(join(packageRoot!, '.forge/plasmid.json'), 'utf8')
      ) as { product: { file: string } };
      const output = join(packageRoot!, manifest.product.file);
      const sequence = readFileSync(output, 'utf8')
        .split(/^ORIGIN\s*$/m)[1]
        .split('//')[0]
        .replace(/[^a-z]/gi, '')
        .toUpperCase();
      expect(sequence).toHaveLength(7969);
      expect(createHash('sha256').update(sequence).digest('hex')).toBe(EXPECTED);
      await call('open_tab', { type: 'sequence', entityId: finalized.constructId });
      await test.info().attach('rad51-native-lineage', {
        body: Buffer.from(JSON.stringify({ calls, lineage, registry })),
        contentType: 'application/json',
      });
      await test.info().attach('rad51-finalized', pngAttachment(await page.screenshot()));
    },
    {
      label: 'RAD51 authoring regression',
      scopes: ['read-workspace', 'read-sequences', 'create-entity', 'modify-tabs'],
    }
  );
  expect(errors).toEqual([]);
});
