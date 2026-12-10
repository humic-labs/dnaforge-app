// @electron-lane macos-gpu
import { createHash } from 'node:crypto';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { test as base, expect } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { workspaceFileTreeReadinessEntry } from './helpers/workspace-file-tree-readiness';
import { expectScientificMolstarDraw } from './helpers/expect-scientific-molstar-draw';
import { shouldSkipWithoutRealGpu, REAL_GPU_ONLY_SKIP_REASON } from './fixtures/molstar-live-webgl';
import type {
  MolecularCatalogLoaded,
  MolecularCatalogChain,
} from '../../apps/desktop/src/shared/molecular-catalog';

const sources = [
  ['1D3Z.cif', 'molecular-data/1D3Z.cif'],
  ['1URN.cif', 'molecular-data/1URN.cif'],
  ['1EHZ.cif', 'structure-complexes/rcsb/1EHZ.cif'],
  ['1EHZ.pdb', 'structure-complexes/rcsb/1EHZ.pdb'],
  ['1BNA.pdb', 'structure-complexes/rcsb/1BNA.pdb'],
] as const;
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({
      name: 'e2e3191-deposited-library-retention',
      fixture: 'molecular1urnCif',
    });
    for (const [name, path] of sources)
      copyFileSync(join(__dirname, '../../test-fixtures', path), join(workspace.dir, name));
    workspace.git('add .');
    workspace.git(
      'commit -m "Retain unchanged deposited coordinates for native library acceptance"'
    );
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

test('actual deposited polymer models remain usable beyond the native viewer retention limit', async ({
  page,
  workspace,
}, info) => {
  test.skip(shouldSkipWithoutRealGpu(), REAL_GPU_ONLY_SKIP_REASON);
  test.setTimeout(300_000);
  const errors: string[] = [],
    receipts: unknown[] = [],
    observations: unknown[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await expect
    .poll(() => page.evaluate(() => window.electronAPI.config.getSidecarStatus()), {
      timeout: 90_000,
    })
    .toBe('ready');
  const client = new Client({ name: 'e2e3191-real-library-retention', version: '1.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  const call = async (name: string, args: Record<string, unknown>) => {
    const response = await client.callTool({ name, arguments: args }, undefined, {
      timeout: 90_000,
    });
    receipts.push({ name, args, response });
    expect(response.isError, JSON.stringify(response)).not.toBe(true);
    expect(response).toMatchObject({ structuredContent: { ok: true } });
    return (response.structuredContent as any).result ?? response.structuredContent;
  };
  const entries: Array<{
    loaded: MolecularCatalogLoaded;
    chain: MolecularCatalogChain;
    source: string;
  }> = [];
  try {
    for (const [source, fixture] of sources) {
      const original = readFileSync(join(__dirname, '../../test-fixtures', fixture));
      const entry = workspaceFileTreeReadinessEntry(
        workspace.dir,
        join(workspace.dir, source),
        digest(original)
      );
      const registered = await call('mol_structures', {
        operation: 'register',
        workspaceRoot: workspace.dir,
        filePath: join(workspace.dir, entry),
        source: { kind: 'import', uri: `https://www.rcsb.org/structure/${source.split('.')[0]}` },
      });
      const loaded = await page.evaluate(
        (id) => window.electronAPI.molecularCatalog.load(id),
        registered.match.observation.id
      );
      expect(Buffer.from(loaded.bytes)).toEqual(original);
      expect(loaded.observation.coordinateSha256).toBe(digest(loaded.bytes));
      for (const chain of loaded.inventory.chains)
        if (
          ['protein', 'rna', 'dna'].includes(chain.kind) &&
          chain.observedResidues.length &&
          chain.sequence
        )
          entries.push({ loaded, chain, source });
    }
    expect(
      entries.length,
      'The genuine deposited corpus must exceed the existing 16-viewer bound.'
    ).toBeGreaterThan(16);
    const show = async (entry: (typeof entries)[number]) => {
      await call('mol_structures', {
        operation: 'open',
        observationId: entry.loaded.observation.id,
        chainKey: entry.chain.key,
      });
      const panel = page.getByTestId('structure-3d-panel').filter({ visible: true });
      await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 90_000 });
      const key = (await panel
        .locator('[data-structure-key]')
        .first()
        .getAttribute('data-structure-key'))!;
      await expectScientificMolstarDraw(page, key);
      const samples = await page.evaluate(
        (key) => window.__test.getActiveStructureColorSamplesForTest(key),
        key
      );
      expect(samples.length).toBeGreaterThan(0);
      expect(samples.every((sample) => sample.modelNumber === entry.chain.modelNumber)).toBe(true);
      expect(samples.some((sample) => sample.labelAsymId === entry.chain.labelAsymId)).toBe(true);
      const native = await page.evaluate(
        (key) => window.__test.getStructurePluginSummary(key),
        key
      );
      expect(
        native.some(
          (viewer) =>
            viewer.hasPlugin &&
            !viewer.error &&
            viewer.modelIds.length &&
            viewer.representationCount
        )
      ).toBe(true);
      const lifecycle = await page.evaluate(() =>
        window.__test.getStructureViewerCacheLifecycleDiagnostics()
      );
      expect(lifecycle.cacheKeys.length).toBeLessThanOrEqual(16);
      observations.push({
        source: entry.source,
        coordinateSha256: entry.loaded.observation.coordinateSha256,
        chain: entry.chain,
        native,
        lifecycle,
      });
    };
    for (const entry of entries) await show(entry);
    await show(entries[0]);
    const returned = await page.evaluate(
      (id) => window.electronAPI.molecularCatalog.load(id),
      entries[0].loaded.observation.id
    );
    expect(Buffer.from(returned.bytes)).toEqual(Buffer.from(entries[0].loaded.bytes));
    expect(returned.inventory).toEqual(entries[0].loaded.inventory);
    expect(returned.mappings).toEqual(entries[0].loaded.mappings);
    for (const [source] of sources) {
      const entry = entries.find((entry) => entry.source === source)!;
      workspaceFileTreeReadinessEntry(
        workspace.dir,
        join(workspace.dir, source),
        entry.loaded.observation.coordinateSha256
      );
    }
    expect(errors).toEqual([]);
    await page.screenshot({ path: info.outputPath('deposited-library-return.png') });
  } finally {
    await client.close().catch(() => undefined);
    writeFileSync(
      info.outputPath('deposited-library-retention.json'),
      JSON.stringify({ receipts, observations, errors }, null, 2)
    );
  }
});
