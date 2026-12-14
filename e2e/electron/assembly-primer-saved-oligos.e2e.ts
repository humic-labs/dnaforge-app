// @electron-lane linux
import { copyFileSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Page } from '@playwright/test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { test, expect } from './electron-fixtures';
import { withLocalMcpGrant } from './helpers/mcp-stdio-launch';
import { callStdioTool, callStdioToolExpectingRejection } from './helpers/accepted-assembly-mcp';

type DraftPrimer = {
  id: string;
  name: string;
  direction: 'forward' | 'reverse';
  fragmentIndex: number;
  sequence: string;
  pbs: { sequence: string };
  overhang: { sequence: string };
  tm: number;
  savedOligo: null | {
    oligoId: string;
    artifactRevision: number;
    linkedAtDesignVersion: number;
    via: string;
  };
};
type DraftDesign = {
  version: number;
  primers: Array<{ forward: DraftPrimer; reverse: DraftPrimer }>;
};
type SourceSite = {
  documentId: string;
  coordinateSystem: string;
  start: number;
  end: number;
  strand: 1 | -1;
};
type SavedPrimerEntry = {
  primerId: string;
  direction: 'forward' | 'reverse';
  partNumber: number;
  sequence: string;
  bindingSequence: string;
  tailSequence: string;
  status: string;
  sourceSite: SourceSite | null;
  savedOligo: null | {
    oligoId: string;
    catalogNumber: string;
    artifactRevision: number;
    linkedArtifactRevision: number;
    linkedAtDesignVersion: number;
    via: string;
    oligoBindingSplit: string;
  };
};
type SaveDesignPrimersResult = {
  changed: boolean;
  designVersion: number;
  linked: Array<{ primerId: string; oligoId: string; via: string }>;
  kept: string[];
  ambiguous: unknown[];
  unsaved: string[];
  unresolved: Array<{ primerId: string; state: string; oligoId: string }>;
  bindingSplitRestored: unknown[];
  failed: unknown[];
  tm: { evaluates: string; modelLabel: string; primerConcNm: number };
  primers: SavedPrimerEntry[];
};
type PrimerReadback = {
  primerId: string;
  artifactRevision: number;
  catalogNumber: string;
  sequence: { bases: string };
  annealing: null | { pbsSequence: string; overhangSequence: string };
  bindings: unknown[];
  assemblyUses: Array<{
    designId: string;
    designVersion: number;
    primerId: string;
    partNumber: number;
    direction: string;
    bindingSequence: string;
    tailSequence: string;
    sourceSite: SourceSite | null;
    state: string;
    linkedArtifactRevision: number;
  }>;
};

const SAMPLES = resolve(
  __dirname,
  '../../apps/desktop/resources/sample-workspaces/standard-samples/workspace/sequences'
);
const SOURCES = [
  { name: 'pRS426', file: 'plasmids/yeast-shuttle/pRS426/pRS426.gb', start: 2112, end: 2003 },
  {
    name: 'chrV',
    file: 'genomes/scerevisiae-s288c/chr05-V/chr05-V.gb',
    start: 349347,
    end: 351697,
  },
] as const;

async function openAuthoringProject(page: Page): Promise<{ name: string; path: string }> {
  await page.waitForFunction(
    () =>
      typeof window.electronAPI?.workspace?.createEmptyWorkspace === 'function' &&
      typeof window.__test?.mountFolderInPlace === 'function' &&
      typeof window.__test?.waitForWorkspaceReconcileIdle === 'function' &&
      typeof window.__test?.rebindRendererAgentBridgeForTest === 'function'
  );
  return page.evaluate(async (name) => {
    const api = window.electronAPI;
    const bridge = window.__test;
    if (!bridge?.mountFolderInPlace || !bridge.waitForWorkspaceReconcileIdle)
      throw new Error('Native workspace loader bridge is unavailable');
    const created = await api.workspace.createEmptyWorkspace({ name });
    await bridge.mountFolderInPlace(created.rootPath);
    await bridge.waitForWorkspaceReconcileIdle(created.rootPath);
    await bridge.rebindRendererAgentBridgeForTest();
    return { name, path: created.rootPath };
  }, 'Primer development');
}

async function draftGibsonDesign(
  call: <T>(name: string, args: Record<string, unknown>) => Promise<T>,
  project: { name: string; path: string },
  profilePath: string,
  label: string
): Promise<{ designId: string; draft: DraftDesign; primers: DraftPrimer[] }> {
  const sourceDirectory = mkdtempSync(join(profilePath, 'saved-oligo-sources-'));
  const documentIds: string[] = [];
  for (const source of SOURCES) {
    const sourcePath = join(sourceDirectory, `${source.name}.gb`);
    copyFileSync(join(SAMPLES, source.file), sourcePath);
    const imported = await call<{ imported: boolean; documentId: string }>('import_sequence', {
      source: { kind: 'local_file', path: sourcePath },
      copyWithinProject: true,
      destinationFolder: `${project.name}/imports`,
      name: `${label}-${source.name}`,
    });
    expect(imported.imported).toBe(true);
    documentIds.push(imported.documentId);
  }
  const created = await call<{ designId: string }>('create_design', {
    name: `${label} pRS426 ScRAD51`,
    assemblyMethod: 'gibson',
    destinationProject: project.name,
  });
  for (const [index, source] of SOURCES.entries()) {
    await call('add_design_region', {
      designId: created.designId,
      documentId: documentIds[index],
      start: source.start,
      end: source.end,
      wraps: source.end < source.start,
    });
  }
  const redraft = async () =>
    expect(
      (await call<{ drafted: boolean }>('draft_design_assembly', { designId: created.designId }))
        .drafted
    ).toBe(true);
  await redraft();
  const editable = await call<{
    fields: Array<{ id: string; kind: string; disabled?: boolean }>;
  }>('assembly_list_editable_fields', { designId: created.designId });
  for (const field of editable.fields.filter(
    (candidate) => candidate.kind === 'homologyArm' && !candidate.disabled
  )) {
    const current = await call<DraftDesign>('get_design', { designId: created.designId });
    await call('assembly_set_editable_field', {
      designId: created.designId,
      fieldId: field.id,
      value: 30,
      expectedDesignVersion: current.version,
    });
  }
  for (const [index, length] of [32, 30, 46, 33].entries()) {
    const target = {
      designId: created.designId,
      fragmentIndex: Math.floor(index / 2),
      direction: index % 2 ? 'reverse' : 'forward',
    };
    await call('set_primer_overhang_length', { ...target, length: 30 });
    await call('set_primer_pbs_length', { ...target, length });
  }
  await redraft();
  const draft = await call<DraftDesign>('get_design', { designId: created.designId });
  const primers = draft.primers.flatMap((pair) => [pair.forward, pair.reverse]);
  expect(primers).toHaveLength(4);
  return { designId: created.designId, draft, primers };
}

async function openAssemblyDrawer(
  page: Page,
  call: <T>(name: string, args: Record<string, unknown>) => Promise<T>,
  designId: string
): Promise<void> {
  await call('open_tab', { type: 'design', entityId: designId });
  await page.evaluate(() => {
    const canvas = (
      window as unknown as {
        __canvasStore: {
          getState(): {
            panels: Record<string, { tabs: Array<{ id: string; type: string }> }>;
            closeTab(panelId: string, tabId: string): void;
          };
        };
      }
    ).__canvasStore.getState();
    for (const [panelId, panel] of Object.entries(canvas.panels)) {
      for (const tab of [...panel.tabs]) {
        if (tab.type !== 'design') canvas.closeTab(panelId, tab.id);
      }
    }
  });
  const toggle = page.getByTestId('assembly-drawer-toggle');
  await expect(toggle).toBeVisible({ timeout: 20_000 });
  if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
}

type AcceptedPrimerOligo = {
  primerId: string;
  oligoId: string;
  artifactRevision: number;
  sequenceContentHash: string;
};

function acceptedPackagePrimerOligos(root: string): AcceptedPrimerOligo[] {
  const found: AcceptedPrimerOligo[] = [];
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || entry.name !== 'plasmid.json') continue;
    const document = JSON.parse(readFileSync(join(entry.parentPath, entry.name), 'utf8')) as {
      assembly?: { accepted?: { savedPrimerOligos?: AcceptedPrimerOligo[] } };
    };
    found.push(...(document.assembly?.accepted?.savedPrimerOligos ?? []));
  }
  return found;
}

function savedDesignDocument(
  root: string,
  designId: string
): { design?: { savedPrimerLinks?: unknown[] } } | null {
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.wpdesign.json')) continue;
    const document = JSON.parse(readFileSync(join(entry.parentPath, entry.name), 'utf8')) as {
      id?: string;
      design?: { savedPrimerLinks?: unknown[] };
    };
    if (document.id === designId) return document;
  }
  return null;
}

test('assembly primers stay linked to their saved oligos from the design and from the oligo', async ({
  page,
  userDataProfile,
}, testInfo) => {
  test.setTimeout(300_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const project = await openAuthoringProject(page);
  const client = new Client({ name: 'assembly-primer-saved-oligos', version: '1.0.0' });
  await withLocalMcpGrant(
    page,
    client,
    async () => {
      const call = <T>(name: string, args: Record<string, unknown>) =>
        callStdioTool<T>(client, name, args);
      const projectPrimers = () =>
        page.evaluate(
          async (root) =>
            window.electronAPI.db.select<Array<{ id: string; name: string; origin: string }>>(
              'SELECT p.id,p.name,p.origin FROM primers p JOIN workspaces w ON w.id=p.workspace_id WHERE w.path=? ORDER BY p.name',
              [root]
            ),
          project.path
        );
      const bindingRows = () =>
        page.evaluate(async () =>
          window.electronAPI.db.select('SELECT * FROM primer_bindings ORDER BY id', [])
        );

      const { designId, draft, primers } = await draftGibsonDesign(
        call,
        project,
        userDataProfile.path,
        'E2E4554'
      );
      for (const primer of primers) {
        expect(primer.overhang.sequence).toHaveLength(30);
        expect(primer.sequence).toBe(`${primer.overhang.sequence}${primer.pbs.sequence}`);
        expect(primer.savedOligo).toBeNull();
      }
      const [firstForward, firstReverse] = primers;

      const retypedWithSplit = await call<PrimerReadback>('create_primer', {
        name: 'Retyped-F1-F',
        workspace: project.path,
        artifactPath: 'primers/Retyped-F1-F.primer.json',
        oligo: { vendor: 'idt', notation: firstForward!.sequence.toUpperCase(), orderType: 'dna' },
        annealingLength: firstForward!.pbs.sequence.length,
      });
      const retypedWithoutSplit = await call<PrimerReadback>('create_primer', {
        name: 'Retyped-F1-R',
        workspace: project.path,
        artifactPath: 'primers/Retyped-F1-R.primer.json',
        oligo: { vendor: 'idt', notation: firstReverse!.sequence.toUpperCase(), orderType: 'dna' },
      });
      const bindingsBefore = await bindingRows();

      const saved = await call<SaveDesignPrimersResult>('save_design_primers', {
        designId,
        expectedDesignVersion: draft.version,
      });
      expect(saved.failed).toEqual([]);
      expect(saved.ambiguous).toEqual([]);
      expect(saved.linked).toEqual([
        { primerId: primers[0]!.id, oligoId: retypedWithSplit.primerId, via: 'matched-existing' },
        {
          primerId: primers[1]!.id,
          oligoId: retypedWithoutSplit.primerId,
          via: 'matched-existing',
        },
        expect.objectContaining({ primerId: primers[2]!.id, via: 'saved-from-assembly' }),
        expect.objectContaining({ primerId: primers[3]!.id, via: 'saved-from-assembly' }),
      ]);
      expect(saved.designVersion).toBe(draft.version);
      expect(saved.primers.map((entry) => entry.status)).toEqual(Array(4).fill('linked'));
      expect(saved.primers.map((entry) => entry.savedOligo?.oligoBindingSplit)).toEqual([
        'same',
        'missing',
        'same',
        'same',
      ]);
      for (const [index, entry] of saved.primers.entries()) {
        expect(`${entry.tailSequence}${entry.bindingSequence}`).toBe(primers[index]!.sequence);
        expect(entry.bindingSequence).toBe(primers[index]!.pbs.sequence);
        expect(entry.sourceSite).toMatchObject({ coordinateSystem: 'zero_based_half_open' });
        expect(entry.savedOligo?.linkedAtDesignVersion).toBe(draft.version);
      }
      expect(saved.tm.evaluates).toBe('binding-part');
      expect(await bindingRows()).toEqual(bindingsBefore);
      expect(await projectPrimers()).toHaveLength(4);

      const repeated = await call<SaveDesignPrimersResult>('save_design_primers', {
        designId,
        expectedDesignVersion: draft.version,
      });
      expect(repeated.changed).toBe(false);
      expect(repeated.linked).toEqual([]);
      expect(repeated.kept).toEqual(primers.map((primer) => primer.id));
      expect(await projectPrimers()).toHaveLength(4);
      expect(await bindingRows()).toEqual(bindingsBefore);

      const linkedDesign = await call<DraftDesign>('get_design', { designId });
      expect(linkedDesign.version).toBe(draft.version);
      expect(
        linkedDesign.primers
          .flatMap((pair) => [pair.forward, pair.reverse])
          .map((primer) => primer.savedOligo?.oligoId)
      ).toEqual(saved.primers.map((entry) => entry.savedOligo!.oligoId));
      await expect
        .poll(() => savedDesignDocument(project.path, designId)?.design?.savedPrimerLinks?.length, {
          timeout: 30_000,
        })
        .toBe(4);

      const unsplit = await call<PrimerReadback>('get_primer', {
        primerId: retypedWithoutSplit.primerId,
        workspace: project.path,
      });
      expect(unsplit.annealing).toBeNull();
      expect(unsplit.assemblyUses).toEqual([
        expect.objectContaining({
          designId,
          designVersion: draft.version,
          primerId: firstReverse!.id,
          partNumber: 1,
          direction: 'reverse',
          bindingSequence: firstReverse!.pbs.sequence,
          tailSequence: firstReverse!.overhang.sequence,
          state: 'current',
        }),
      ]);
      const site = saved.primers[1]!.sourceSite!;
      expect(unsplit.assemblyUses[0]!.sourceSite).toEqual(site);
      const rejected = await callStdioToolExpectingRejection(client, 'add_primer_binding', {
        primerId: unsplit.primerId,
        workspace: project.path,
        expectedArtifactRevision: unsplit.artifactRevision,
        targetDocumentId: site.documentId,
        start: site.start,
        end: site.end,
        strand: site.strand,
        maxMismatches: 0,
        validationMode: 'confirmed',
      });
      expect(rejected.code).toBe('PRIMER_BINDING_SITE_NOT_FOUND');
      expect(
        (
          await call<PrimerReadback>('get_primer', {
            primerId: unsplit.primerId,
            workspace: project.path,
          })
        ).artifactRevision
      ).toBe(unsplit.artifactRevision);

      await openAssemblyDrawer(page, call, designId);
      const reverseCell = page.getByTestId('assembly-primer-saved-oligo-0-reverse');
      await reverseCell.scrollIntoViewIfNeeded();
      await expect(reverseCell).toHaveAttribute('data-link-state', 'linked');
      await expect(reverseCell).toContainText(unsplit.catalogNumber);
      for (const direction of ['forward', 'reverse']) {
        for (const fragment of [0, 1]) {
          await expect(
            page.getByTestId(`assembly-primer-saved-oligo-${fragment}-${direction}`)
          ).toHaveAttribute('data-link-state', 'linked');
        }
      }
      await expect(page.getByTestId('assembly-primers-tm-context')).toContainText('binding part');
      await expect(page.getByTestId('assembly-primers-tm-context')).toContainText('nM');
      await testInfo.attach('design-primer-table-linked', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });

      await page.getByTestId('assembly-primers-restore-split').click();
      await expect
        .poll(
          async () =>
            (
              await call<PrimerReadback>('get_primer', {
                primerId: unsplit.primerId,
                workspace: project.path,
              })
            ).annealing,
          { timeout: 30_000 }
        )
        .toEqual({
          pbsSequence: firstReverse!.pbs.sequence.toUpperCase(),
          overhangSequence: firstReverse!.overhang.sequence.toUpperCase(),
        });
      await expect(page.getByTestId('assembly-primers-restore-split')).toBeHidden();
      const repaired = await call<PrimerReadback>('get_primer', {
        primerId: unsplit.primerId,
        workspace: project.path,
      });
      expect(repaired.primerId).toBe(unsplit.primerId);
      expect(repaired.sequence.bases).toBe(unsplit.sequence.bases);
      expect(repaired.artifactRevision).toBe(unsplit.artifactRevision + 1);
      expect(repaired.assemblyUses[0]).toMatchObject({
        state: 'current',
        linkedArtifactRevision: repaired.artifactRevision,
      });
      const attached = await call<{ changed: boolean }>('add_primer_binding', {
        primerId: repaired.primerId,
        workspace: project.path,
        expectedArtifactRevision: repaired.artifactRevision,
        targetDocumentId: site.documentId,
        start: site.start,
        end: site.end,
        strand: site.strand,
        maxMismatches: 0,
        validationMode: 'confirmed',
      });
      expect(attached.changed).toBe(true);

      await page.getByTestId('assembly-primer-open-oligo-0-reverse').click();
      const uses = page.getByTestId('primer-assembly-uses');
      await expect(uses).toBeVisible({ timeout: 20_000 });
      const use = uses.getByTestId('primer-assembly-use');
      await expect(use).toHaveCount(1);
      await expect(use).toHaveAttribute('data-design-id', designId);
      await expect(use).toHaveAttribute('data-primer-id', firstReverse!.id);
      await expect(use).toHaveAttribute('data-link-state', 'current');
      await expect(use.getByTestId('primer-assembly-use-binding')).toContainText(
        firstReverse!.pbs.sequence
      );
      await expect(use.getByTestId('primer-assembly-use-tail')).toContainText(
        firstReverse!.overhang.sequence
      );
      await expect(use.getByTestId('primer-assembly-use-source')).toContainText('Binds');
      await expect(use.getByTestId('primer-assembly-use-source')).toContainText('saved attachment');
      await expect(use.getByTestId('primer-assembly-use-tm')).toContainText('binding part');
      await expect(use.getByTestId('primer-assembly-use-revision')).toContainText(
        `design version ${draft.version}`
      );
      await testInfo.attach('oligo-assembly-uses', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      await use.getByTestId('primer-assembly-use-open-design').click();
      await expect(page.getByTestId('assembly-primer-saved-oligo-0-reverse')).toBeVisible({
        timeout: 20_000,
      });

      const beforeEdit = await call<DraftDesign>('get_design', { designId });
      await call('update_assembly_primer', {
        designId,
        primerId: firstForward!.id,
        expectedDesignVersion: beforeEdit.version,
        overhangSequence: `ACGT${firstForward!.overhang.sequence.toUpperCase()}`,
      });
      const afterEdit = await call<DraftDesign>('get_design', { designId });
      const inspected = await call<SaveDesignPrimersResult>('save_design_primers', {
        designId,
        expectedDesignVersion: afterEdit.version,
        saveUnsaved: false,
      });
      expect(inspected.changed).toBe(false);
      expect(inspected.unresolved).toContainEqual({
        primerId: firstForward!.id,
        state: 'draft-primer-changed',
        oligoId: retypedWithSplit.primerId,
      });
      expect(inspected.primers.find((entry) => entry.primerId === firstReverse!.id)?.status).toBe(
        'linked'
      );
      await expect(page.getByTestId('assembly-primer-saved-oligo-0-forward')).toHaveAttribute(
        'data-link-state',
        'draft-primer-changed'
      );
      const untouched = await call<PrimerReadback>('get_primer', {
        primerId: retypedWithSplit.primerId,
        workspace: project.path,
      });
      expect(untouched.artifactRevision).toBe(retypedWithSplit.artifactRevision);
      expect(untouched.assemblyUses[0]).toMatchObject({ state: 'draft-primer-changed' });
      expect(await projectPrimers()).toHaveLength(4);
      await testInfo.attach('design-primer-table-after-draft-edit', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      await testInfo.attach('assembly-primer-saved-oligos', {
        body: JSON.stringify({ saved, repeated, unsplit, repaired, inspected, errors }),
        contentType: 'application/json',
      });
      expect(errors).toEqual([]);
    },
    { label: 'Assembly primer saved oligos' }
  );
});

test('opening an assembly links its primers to identical saved oligos with no press', async ({
  page,
  userDataProfile,
}, testInfo) => {
  test.setTimeout(300_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const project = await openAuthoringProject(page);
  const client = new Client({ name: 'assembly-primer-saved-oligos-on-open', version: '1.0.0' });
  await withLocalMcpGrant(
    page,
    client,
    async () => {
      const call = <T>(name: string, args: Record<string, unknown>) =>
        callStdioTool<T>(client, name, args);
      const { designId, primers } = await draftGibsonDesign(
        call,
        project,
        userDataProfile.path,
        'E2E4632'
      );

      const ordered: Array<{ primerId: string }> = [];
      for (const [index, primer] of primers.entries()) {
        const withoutSplit = index === primers.length - 1;
        ordered.push(
          await call<{ primerId: string }>('create_primer', {
            name: `Ordered-E2E4632-${index}`,
            workspace: project.path,
            artifactPath: `primers/Ordered-E2E4632-${index}.primer.json`,
            oligo: { vendor: 'idt', notation: primer.sequence.toUpperCase(), orderType: 'dna' },
            ...(withoutSplit ? {} : { annealingLength: primer.pbs.sequence.length }),
          })
        );
      }
      const oligoIds = ordered.map((oligo) => oligo.primerId);
      const baseline: PrimerReadback[] = [];
      for (const oligoId of oligoIds) {
        baseline.push(
          await call<PrimerReadback>('get_primer', { primerId: oligoId, workspace: project.path })
        );
      }
      expect(baseline.at(-1)!.annealing).toBeNull();
      for (const [index, read] of baseline.slice(0, -1).entries()) {
        expect(read.annealing?.pbsSequence.toUpperCase()).toBe(
          primers[index]!.pbs.sequence.toUpperCase()
        );
      }
      const unlinked = await call<DraftDesign>('get_design', { designId });
      for (const pair of unlinked.primers) {
        expect(pair.forward.savedOligo).toBeNull();
        expect(pair.reverse.savedOligo).toBeNull();
      }
      expect(savedDesignDocument(project.path, designId)?.design?.savedPrimerLinks ?? []).toEqual(
        []
      );

      await openAssemblyDrawer(page, call, designId);

      const firstCell = page.getByTestId('assembly-primer-saved-oligo-0-forward');
      await firstCell.scrollIntoViewIfNeeded();
      await expect(firstCell).toHaveAttribute('data-link-state', 'linked', { timeout: 30_000 });
      for (const fragment of [0, 1]) {
        for (const direction of ['forward', 'reverse']) {
          const cell = page.getByTestId(`assembly-primer-saved-oligo-${fragment}-${direction}`);
          await expect(cell).toHaveAttribute('data-link-state', 'linked');
          await expect(cell).toContainText('rev ');
        }
      }
      await expect(page.getByTestId('assembly-primers-link-saved')).toBeHidden();
      await expect(page.getByTestId('assembly-primers-oligo-status')).toContainText(
        '4 of 4 primers linked to saved oligos.'
      );
      const splitNote = page.getByTestId('assembly-primer-oligo-split-1-reverse');
      await expect(splitNote).toHaveAttribute('data-split', 'missing');
      await expect(splitNote).toContainText('No binding part on file');
      await expect(page.getByTestId('assembly-primer-oligo-split-0-forward')).toBeHidden();
      await expect(page.getByTestId('assembly-primers-restore-split')).toContainText(
        'Restore binding split (1)'
      );
      await testInfo.attach('assembly-primers-linked-on-open', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });

      await expect
        .poll(() => savedDesignDocument(project.path, designId)?.design?.savedPrimerLinks?.length, {
          timeout: 30_000,
        })
        .toBe(4);
      const linked = await call<DraftDesign>('get_design', { designId });
      expect(linked.version).toBe(unlinked.version);
      const linkedPrimers = linked.primers.flatMap((pair) => [pair.forward, pair.reverse]);
      expect(linkedPrimers.map((primer) => primer.savedOligo?.oligoId)).toEqual(oligoIds);
      for (const primer of linkedPrimers) {
        expect(primer.savedOligo).toMatchObject({
          via: 'matched-existing',
          linkedAtDesignVersion: unlinked.version,
        });
      }
      for (const before of baseline) {
        const read = await call<PrimerReadback>('get_primer', {
          primerId: before.primerId,
          workspace: project.path,
        });
        expect(read.artifactRevision).toBe(before.artifactRevision);
        expect(read.annealing).toEqual(before.annealing);
        expect(read.assemblyUses).toHaveLength(1);
        expect(read.assemblyUses[0]).toMatchObject({ designId, state: 'current' });
      }
      expect(errors).toEqual([]);
    },
    { label: 'Assembly primer saved oligos on open' }
  );
});

test('a saved oligo keeps its assembly link after the assembly is finalized', async ({
  page,
  userDataProfile,
}, testInfo) => {
  test.setTimeout(300_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const project = await openAuthoringProject(page);
  const client = new Client({ name: 'assembly-primer-accepted-oligos', version: '1.0.0' });
  await withLocalMcpGrant(
    page,
    client,
    async () => {
      const call = <T>(name: string, args: Record<string, unknown>) =>
        callStdioTool<T>(client, name, args);
      const { designId, primers } = await draftGibsonDesign(
        call,
        project,
        userDataProfile.path,
        'E2E4574'
      );
      const [firstForward] = primers;

      const drafted = await call<DraftDesign>('get_design', { designId });
      await call('update_assembly_primer', {
        designId,
        primerId: firstForward!.id,
        expectedDesignVersion: drafted.version,
        overhangSequence: firstForward!.overhang.sequence.toLowerCase(),
      });
      const edited = await call<DraftDesign>('get_design', { designId });
      const editedForward = edited.primers[0]!.forward;
      expect(editedForward.sequence.toUpperCase()).toBe(
        `${firstForward!.overhang.sequence}${firstForward!.pbs.sequence}`.toUpperCase()
      );

      const ordered = await call<PrimerReadback>('create_primer', {
        name: 'Ordered-E2E4574',
        workspace: project.path,
        artifactPath: 'primers/Ordered-E2E4574.primer.json',
        oligo: { vendor: 'idt', notation: editedForward.sequence.toUpperCase(), orderType: 'dna' },
        annealingLength: editedForward.pbs.sequence.length,
      });
      const beforeAcceptance = await call<PrimerReadback>('get_primer', {
        primerId: ordered.primerId,
        workspace: project.path,
      });

      await openAssemblyDrawer(page, call, designId);
      const cell = page.getByTestId('assembly-primer-saved-oligo-0-forward');
      await cell.scrollIntoViewIfNeeded();
      await expect(cell).toHaveAttribute('data-link-state', 'linked', { timeout: 30_000 });
      await expect(page.getByTestId('assembly-primers-tm-context')).toContainText('500 nM');
      await testInfo.attach('draft-and-oligo-share-one-concentration', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });

      const current = await call<DraftDesign>('get_design', { designId });
      const preview = await call<{
        canFinalize: boolean;
        blockers: unknown[];
        previewFingerprint: string;
      }>('preview_finalize_design_assembly', { designId, expectedDesignVersion: current.version });
      expect(preview.blockers).toEqual([]);
      const finalized = await call<{ status: string; constructId: string }>(
        'finalize_design_assembly',
        {
          designId,
          expectedDesignVersion: current.version,
          previewFingerprint: preview.previewFingerprint,
          idempotencyKey: `e2e4574-${designId}`,
        }
      );
      expect(finalized.status, JSON.stringify(finalized)).toBe('completed');

      await expect
        .poll(() => acceptedPackagePrimerOligos(project.path).length, { timeout: 30_000 })
        .toBeGreaterThan(0);
      const recorded = acceptedPackagePrimerOligos(project.path);
      expect(recorded).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            primerId: editedForward.id,
            oligoId: ordered.primerId,
            artifactRevision: beforeAcceptance.artifactRevision,
          }),
        ])
      );

      await call('lims_open_entity', { entityId: ordered.primerId });
      const acceptedUses = page.getByTestId('primer-accepted-assembly-uses');
      await expect(acceptedUses).toBeVisible({ timeout: 30_000 });
      const use = acceptedUses.getByTestId('primer-accepted-assembly-use').first();
      await expect(use).toHaveAttribute('data-construct-id', finalized.constructId);
      await expect(use.getByTestId('primer-accepted-assembly-use-revision')).toContainText(
        `oligo revision ${beforeAcceptance.artifactRevision}`
      );
      await expect(use.getByTestId('primer-accepted-assembly-use-binding').first()).toContainText(
        editedForward.pbs.sequence
      );
      await testInfo.attach('oligo-lists-the-accepted-assembly', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      expect(errors).toEqual([]);
    },
    { label: 'Assembly primer accepted oligos' }
  );
});

test('oligos saved from a draft are the ones pinned when the assembly is finalized', async ({
  page,
  userDataProfile,
}, testInfo) => {
  test.setTimeout(300_000);
  const project = await openAuthoringProject(page);
  const client = new Client({ name: 'assembly-primer-saved-oligos-finalize', version: '1.0.0' });
  await withLocalMcpGrant(
    page,
    client,
    async () => {
      const call = <T>(name: string, args: Record<string, unknown>) =>
        callStdioTool<T>(client, name, args);
      const { designId, draft, primers } = await draftGibsonDesign(
        call,
        project,
        userDataProfile.path,
        'E2E4554F'
      );
      const ordered = await call<PrimerReadback>('create_primer', {
        name: 'Ordered-F1-F',
        workspace: project.path,
        artifactPath: 'primers/Ordered-F1-F.primer.json',
        oligo: { vendor: 'idt', notation: primers[0]!.sequence.toUpperCase(), orderType: 'dna' },
        annealingLength: primers[0]!.pbs.sequence.length,
      });
      const saved = await call<SaveDesignPrimersResult>('save_design_primers', {
        designId,
        expectedDesignVersion: draft.version,
      });
      expect(saved.linked).toEqual([
        { primerId: primers[0]!.id, oligoId: ordered.primerId, via: 'matched-existing' },
        expect.objectContaining({ via: 'saved-from-assembly' }),
        expect.objectContaining({ via: 'saved-from-assembly' }),
        expect.objectContaining({ via: 'saved-from-assembly' }),
      ]);
      const savedOligoIds = saved.primers.map((entry) => entry.savedOligo!.oligoId).sort();
      for (const [index, entry] of saved.primers.entries()) {
        const read = await call<PrimerReadback>('get_primer', {
          primerId: entry.savedOligo!.oligoId,
          workspace: project.path,
        });
        expect(read.sequence.bases.toUpperCase()).toBe(primers[index]!.sequence.toUpperCase());
        expect(read.annealing?.pbsSequence.toUpperCase()).toBe(
          primers[index]!.pbs.sequence.toUpperCase()
        );
        expect(read.bindings).toEqual([]);
      }

      const current = await call<DraftDesign>('get_design', { designId });
      const preview = await call<{
        canFinalize: boolean;
        blockers: unknown[];
        previewFingerprint: string;
      }>('preview_finalize_design_assembly', { designId, expectedDesignVersion: current.version });
      expect(preview.blockers).toEqual([]);
      expect(preview.canFinalize).toBe(true);
      const finalized = await call<{ status: string; constructId: string }>(
        'finalize_design_assembly',
        {
          designId,
          expectedDesignVersion: current.version,
          previewFingerprint: preview.previewFingerprint,
          idempotencyKey: `e2e4554-${designId}`,
        }
      );
      expect(finalized.status, JSON.stringify(finalized)).toBe('completed');
      const afterFinalize = await page.evaluate(
        async (root) =>
          window.electronAPI.db.select<Array<{ id: string }>>(
            'SELECT p.id FROM primers p JOIN workspaces w ON w.id=p.workspace_id WHERE w.path=? ORDER BY p.id',
            [root]
          ),
        project.path
      );
      expect(afterFinalize.map((row) => row.id).sort()).toEqual(savedOligoIds);
      await testInfo.attach('finalized-with-saved-oligos', {
        body: JSON.stringify({ saved, finalized, afterFinalize }),
        contentType: 'application/json',
      });
    },
    { label: 'Assembly primer saved oligos finalize' }
  );
});
