// @electron-lane linux
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { join, relative } from 'node:path';
import type { ElectronApplication, Locator, Page } from '@playwright/test';
import {
  SEQUENCE_PACKAGE_FILE_KIND,
  SEQUENCE_PACKAGE_FORMAT_VERSION,
  SEQUENCE_PACKAGE_SCHEMA,
} from '../../apps/desktop/src/db/sequence-package-contract';
import type { SequenceDesign } from '../../apps/desktop/src/features/design/types';
import { expect, test } from './electron-fixtures';

type InjectedDraft = {
  id: string;
  name: string;
  panelId: string;
  draftPath: string;
};

type CurrentBinding = {
  path: string;
  file_kind: string;
  status: string;
};

type DraftTestBridge = {
  getSequenceStore(): { setSequence(documentId: string, sequence: unknown): void };
  getDesignStore(): {
    designs: Record<string, SequenceDesign>;
    upsertDesignFromArtifact(design: SequenceDesign): void;
    setActiveDesign?(id: string): void;
    updateDesign(id: string, updates: { name: string }): void;
  };
  createDesignArtifactForTest(input: {
    workspaceRoot: string;
    design: SequenceDesign;
    fileName: string;
  }): Promise<{
    artifact?: { path?: string };
    binding?: CurrentBinding;
  }>;
};

type DraftTestWindow = {
  __scenarios?: Record<
    string,
    () => {
      designs: { designs: Record<string, SequenceDesign> };
      sequences?: Record<string, unknown>;
    }
  >;
  __test?: DraftTestBridge;
  __canvasStore?: {
    getState(): {
      openWithSmartPlacement(type: 'design', id: string, name: string): void;
      findTab(type: 'design', id: string): { panelId: string } | undefined;
    };
  };
};

function fileTreeItemByPath(page: Page, path: string): Locator {
  const cssPath = path.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  return page.locator(`[data-testid="file-tree-item"][data-entry-path="${cssPath}"]`);
}

async function injectFileBackedReadyAssembly(
  page: Page,
  workspaceRoot: string
): Promise<InjectedDraft> {
  const result = await page.evaluate(async (root) => {
    const draftWindow = window as unknown as DraftTestWindow;
    const factory = draftWindow.__scenarios?.realAssemblyGibsonPcrPcr;
    const testBridge = draftWindow.__test;
    const canvasStore = draftWindow.__canvasStore;
    if (typeof factory !== 'function' || !testBridge || !canvasStore) {
      return { error: 'required scenario/test bridges are unavailable' };
    }

    const scenario = factory();
    const design = Object.values(scenario.designs.designs)[0];
    for (const [documentId, sequence] of Object.entries(scenario.sequences ?? {})) {
      testBridge.getSequenceStore().setSequence(documentId, sequence);
    }
    const designStore = testBridge.getDesignStore();
    designStore.upsertDesignFromArtifact(design);
    designStore.setActiveDesign?.(design.id);

    const created = await testBridge.createDesignArtifactForTest({
      workspaceRoot: root,
      design,
      fileName: 'assembly-draft.wpdesign.json',
    });
    if (
      !created?.artifact?.path ||
      created.binding?.path !== created.artifact.path ||
      created.binding?.file_kind !== 'waypoint-design' ||
      created.binding?.status !== 'current'
    ) {
      return { error: `file-backed design injection failed: ${JSON.stringify(created)}` };
    }

    canvasStore.getState().openWithSmartPlacement('design', design.id, design.name);
    const found = canvasStore.getState().findTab('design', design.id);
    return {
      id: design.id,
      name: design.name,
      panelId: found?.panelId as string,
      draftPath: created.artifact.path as string,
    };
  }, workspaceRoot);

  if ('error' in result) throw new Error(result.error);
  return result as InjectedDraft;
}

async function currentBinding(page: Page, designId: string): Promise<CurrentBinding | null> {
  return page.evaluate(async (id) => {
    const dbWindow = window as unknown as {
      electronAPI: {
        db: { select(sql: string, params: unknown[]): Promise<unknown> };
      };
    };
    const rows = (await dbWindow.electronAPI.db.select(
      `SELECT path, file_kind, status
       FROM catalog_entity_files
       WHERE entity_id = ? AND status = 'current'
       ORDER BY updated_at DESC`,
      [id]
    )) as CurrentBinding[];
    return rows[0] ?? null;
  }, designId);
}

async function awaitFinalizeSettled(
  panel: Locator,
  electronApp: ElectronApplication,
  workspaceRoot: string
): Promise<void> {
  const label = async (): Promise<string> => {
    try {
      const text = await panel
        .getByTestId('finalize-accepted-assembly')
        .first()
        .textContent({ timeout: 1_000 });
      return (text ?? '').trim();
    } catch {
      return 'gone';
    }
  };

  try {
    await expect.poll(label, { timeout: 120_000 }).not.toBe('Finalizing...');
  } catch (stuck) {
    const held = await electronApp
      .evaluate((_electron, root) => {
        const bridge = (
          globalThis as typeof globalThis & {
            __waypointTest?: { workspaceMutationWaiterCountForTest?: (r: string) => number };
          }
        ).__waypointTest;

        const handles: Record<string, number> = {};
        for (const kind of process.getActiveResourcesInfo()) {
          handles[kind] = (handles[kind] ?? 0) + 1;
        }
        let children: unknown = 'unavailable';
        try {
          const fs = process.getBuiltinModule('node:fs');
          const own = process.pid;
          const found: Array<{ pid: number; state: string; cmd: string }> = [];
          for (const entry of fs.readdirSync('/proc')) {
            if (!/^\d+$/.test(entry)) continue;
            try {
              const stat = fs.readFileSync(`/proc/${entry}/stat`, 'utf8');

              const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ');
              if (Number(fields[1]) !== own) continue;
              found.push({
                pid: Number(entry),
                state: fields[0] ?? '?',
                cmd: fs
                  .readFileSync(`/proc/${entry}/cmdline`, 'utf8')
                  .replace(/\0/g, ' ')
                  .trim()
                  .slice(0, 160),
              });
            } catch {}
          }
          children = found;
        } catch (error) {
          children = `unreadable: ${String(error)}`;
        }
        return {
          waiters: bridge?.workspaceMutationWaiterCountForTest?.(root) ?? -1,
          handles,
          children,
        };
      }, workspaceRoot)
      .catch((error: unknown) => ({ unreachable: String(error) }));
    throw new Error(
      `Finalize never settled in 120s. Main-process state for ${workspaceRoot}: ` +
        `${JSON.stringify(held)}. waiters>0 means the finalize is queued behind a holder ` +
        `that never released. ${stuck instanceof Error ? stuck.message : String(stuck)}`
    );
  }
  const failure = panel.getByTestId('accepted-assembly-error');
  if ((await failure.count()) > 0) {
    throw new Error(`Finalize failed: ${(await failure.first().innerText()).trim()}`);
  }
}

async function reconcileAndWait(page: Page, workspaceRoot: string): Promise<void> {
  await page.evaluate((root) => {
    return new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        window.removeEventListener('waypoint:workspace-reconciled', onDone);
        clearTimeout(timer);
      };
      const onDone = (event: Event) => {
        if ((event as CustomEvent).detail?.workspaceRoot !== root) return;
        cleanup();
        resolve();
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`workspace reconcile did not complete for ${root}`));
      }, 15_000);
      window.addEventListener('waypoint:workspace-reconciled', onDone);
      window.dispatchEvent(
        new CustomEvent('waypoint:workspace-files-changed', {
          detail: { workspaceRoot: root },
        })
      );
    });
  }, workspaceRoot);
}

test.describe('plasmid draft maturation', () => {
  test('Finalize consumes the draft and re-finalize preserves user package members', async ({
    electronApp,
    page,
    workspace,
  }) => {
    test.setTimeout(180_000);
    const relevantErrors: string[] = [];
    page.on('pageerror', (error) => relevantErrors.push(`pageerror: ${error.message}`));
    page.on('console', (message) => {
      if (
        message.type() === 'error' &&
        /accepted assembly|design artifact|mirror|plasmid|catalog|trash/i.test(message.text())
      ) {
        relevantErrors.push(`console: ${message.text()}`);
      }
    });

    const lookalikeScratch = join(workspace.dir, `.valuable.staging-${Date.now()}-deadbeef`);
    const lookalikeSentinel = join(lookalikeScratch, 'keep.txt');
    mkdirSync(lookalikeScratch);
    writeFileSync(lookalikeSentinel, 'USER DATA');
    const unauthorizedCleanup = await page.evaluate(async (path) => {
      const fsApi = (
        window as unknown as {
          electronAPI: {
            fs: { removePackageScratch(token: string): Promise<void> };
          };
        }
      ).electronAPI.fs;
      try {
        await fsApi.removePackageScratch(path);
        return 'removed';
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    }, lookalikeScratch);
    expect(unauthorizedCleanup).toMatch(/capability|token|unauthorized/i);
    expect(readFileSync(lookalikeSentinel, 'utf8')).toBe('USER DATA');
    rmSync(lookalikeScratch, { recursive: true });

    const scratchParent = join(workspace.dir, 'scratch-injection-proof');
    const scratchPackageRoot = join(scratchParent, 'protected-package');
    const valuableGenBank = join(workspace.dir, 'only-copy.gb');
    mkdirSync(scratchParent);
    writeFileSync(
      valuableGenBank,
      'LOCUS       only-copy      8 bp    DNA\nORIGIN\n        1 acgtacgt\n//\n'
    );
    const scratchLeases = await page.evaluate(async (packageRoot) => {
      const fsApi = (
        window as unknown as {
          electronAPI: {
            fs: {
              createPackageScratch(packageRoot: string): Promise<{
                staging: { path: string; cleanupToken: string };
                previous: { path: string; cleanupToken: string };
              }>;
              removePackageScratch(token: string): Promise<void>;
              rename(oldPath: string, newPath: string): Promise<void>;
            };
          };
        }
      ).electronAPI.fs;
      return fsApi.createPackageScratch(packageRoot);
    }, scratchPackageRoot);
    const injectedPath = `${scratchLeases.staging.path}/only-copy.gb`;
    const renameResult = await page.evaluate(
      async ({ sourceFile, injectedPath }) => {
        const fsApi = (
          window as unknown as {
            electronAPI: {
              fs: { rename(oldPath: string, newPath: string): Promise<void> };
            };
          }
        ).electronAPI.fs;
        let renameResult = 'renamed';
        try {
          await fsApi.rename(sourceFile, injectedPath);
        } catch (error) {
          renameResult = error instanceof Error ? error.message : String(error);
        }
        return renameResult;
      },
      { sourceFile: valuableGenBank, injectedPath }
    );
    expect(renameResult).toMatch(/PACKAGE_SCRATCH_MUTATION_REQUIRES_CAPABILITY/i);
    await page.evaluate(
      (token) => window.electronAPI.fs.removePackageScratch!(token),
      scratchLeases.staging.cleanupToken
    );
    await page.evaluate(
      (token) => window.electronAPI.fs.removePackageScratch!(token),
      scratchLeases.previous.cleanupToken
    );
    expect(existsSync(injectedPath)).toBe(false);
    expect(readFileSync(valuableGenBank, 'utf8')).toContain('LOCUS       only-copy');
    rmSync(scratchParent, { recursive: true });

    await reconcileAndWait(page, workspace.dir);
    await expect
      .poll(
        () =>
          workspace.git('log --format=%H -- only-copy').trim() !== '' &&
          !/only-copy|\.dnaforge-sequence-migrations\//.test(workspace.git('status --porcelain')),
        { timeout: 30_000 }
      )
      .toBe(true);

    const draft = await injectFileBackedReadyAssembly(page, workspace.dir);
    expect(existsSync(draft.draftPath)).toBe(true);
    expect(await currentBinding(page, draft.id)).toEqual({
      path: draft.draftPath,
      file_kind: 'waypoint-design',
      status: 'current',
    });

    const baselineMirrorMarker = 'baseline mirror settled';
    await page.evaluate(
      ({ id, marker }) => {
        const bridge = (window as unknown as DraftTestWindow).__test;
        if (!bridge) throw new Error('E2E-1704 test bridge is unavailable');
        const store = bridge.getDesignStore();
        const design = store.designs[id];
        store.updateDesign(id, { name: `${design.name} ${marker}` });
      },
      { id: draft.id, marker: baselineMirrorMarker }
    );
    await expect
      .poll(() => JSON.parse(readFileSync(draft.draftPath, 'utf8')).name as string, {
        timeout: 20_000,
      })
      .toBe(`${draft.name} ${baselineMirrorMarker}`);

    await reconcileAndWait(page, workspace.dir);
    workspace.git('add .');
    workspace.git('commit -m "Add assembly design draft"');
    expect(workspace.git('status --porcelain')).toBe('');
    await reconcileAndWait(page, workspace.dir);
    const headBefore = workspace.git('rev-parse HEAD');

    const finalizeButton = page.locator(
      `[data-panel-content="${draft.panelId}"] [data-testid="finalize-accepted-assembly"]`
    );
    await expect(finalizeButton).toBeVisible({ timeout: 20_000 });
    await expect(finalizeButton).toBeEnabled({ timeout: 20_000 });
    await finalizeButton.click();
    await awaitFinalizeSettled(
      page.locator(`[data-panel-content="${draft.panelId}"]`),
      electronApp,
      workspace.dir
    );
    await expect
      .poll(() => workspace.git(`rev-list --count ${headBefore}..HEAD`), { timeout: 30_000 })
      .toBe('1');

    const assembliesDir = join(workspace.dir, 'assemblies');
    await expect
      .poll(
        () =>
          existsSync(assembliesDir)
            ? readdirSync(assembliesDir, { withFileTypes: true })
                .filter((entry) => entry.isDirectory())
                .map((entry) => entry.name)
            : [],
        { timeout: 15_000 }
      )
      .toHaveLength(1);
    const packageEntry = readdirSync(assembliesDir, { withFileTypes: true }).find((entry) =>
      entry.isDirectory()
    );
    if (!packageEntry) throw new Error('Expected exactly one plasmid package directory');
    const packageRoot = join(assembliesDir, packageEntry.name);
    const packageMembers = readdirSync(packageRoot);
    const productFile = packageMembers.find((name) => name.endsWith('.gb'));
    expect(productFile).toBeTruthy();
    if (!productFile) throw new Error('Expected a GenBank product inside the plasmid package');
    expect(existsSync(join(packageRoot, '.forge', 'plasmid.json'))).toBe(true);
    expect(existsSync(draft.draftPath)).toBe(false);

    const plasmidRecord = JSON.parse(
      readFileSync(join(packageRoot, '.forge', 'plasmid.json'), 'utf8')
    ) as {
      id?: string;
      schema?: string;
      assembly?: { accepted?: { artifacts?: { productGenBankPath?: string } } };
      versionHistory?: {
        headId: string;
        revisions: Array<{
          id: string;
          kind: string;
          productSnapshot: { path: string; sha256: string };
        }>;
      };
    };
    expect(plasmidRecord.id).toBeTruthy();
    expect(plasmidRecord.schema).toBe(SEQUENCE_PACKAGE_SCHEMA);
    expect(plasmidRecord.assembly?.accepted?.artifacts?.productGenBankPath).toBe(productFile);
    expect(plasmidRecord.versionHistory?.revisions.map((revision) => revision.kind)).toEqual([
      'assembly-finalization',
    ]);
    expect(plasmidRecord.versionHistory?.headId).toBe(
      plasmidRecord.versionHistory?.revisions[0].id
    );

    await page.evaluate((id) => {
      const bridge = (window as unknown as DraftTestWindow).__test;
      if (!bridge) throw new Error('E2E-1704 test bridge is unavailable');
      const store = bridge.getDesignStore();
      const design = store.designs[id];
      store.updateDesign(id, { name: `${design.name} post-maturation mutation` });
    }, draft.id);
    let consecutiveAbsentSamples = 0;
    await expect
      .poll(
        () => {
          consecutiveAbsentSamples = existsSync(draft.draftPath) ? 0 : consecutiveAbsentSamples + 1;
          return consecutiveAbsentSamples;
        },
        { intervals: [125, 125, 125, 125, 125], timeout: 2_000 }
      )
      .toBeGreaterThanOrEqual(5);

    await reconcileAndWait(page, workspace.dir);
    const constructId = await page.evaluate((id) => {
      const bridge = (window as unknown as DraftTestWindow).__test;
      if (!bridge) throw new Error('E2E-1704 test bridge is unavailable');
      return bridge.getDesignStore().designs[id]?.constructId ?? null;
    }, draft.id);
    expect(constructId).toBeTruthy();
    expect(await currentBinding(page, constructId as string)).toEqual({
      path: packageRoot,
      file_kind: SEQUENCE_PACKAGE_FILE_KIND,
      status: 'current',
    });

    await expect(fileTreeItemByPath(page, packageRoot)).toHaveCount(1, { timeout: 15_000 });
    await expect(fileTreeItemByPath(page, draft.draftPath)).toHaveCount(0);
    const renderedPackagePaths = await page
      .locator('[data-testid="file-tree-item"]')
      .evaluateAll((nodes, root) => {
        const prefix = `${root}/`;
        return nodes
          .map((node) => node.getAttribute('data-entry-path'))
          .filter((path): path is string => path === root || Boolean(path?.startsWith(prefix)));
      }, packageRoot);
    expect(renderedPackagePaths).toEqual([packageRoot]);

    const draftRelativePath = relative(workspace.dir, draft.draftPath).replace(/\\/g, '/');
    const finalizeCommits = workspace
      .git(`log --format=%H ${headBefore}..HEAD -- ${JSON.stringify(draftRelativePath)}`)
      .split('\n')
      .filter(Boolean);
    if (finalizeCommits.length !== 1) {
      console.warn('Draft history mismatch', {
        baseline: workspace.git(`ls-tree ${headBefore} -- ${JSON.stringify(draftRelativePath)}`),
        commits: workspace.git(`log --format=%h:%s --name-status ${headBefore}..HEAD`),
        status: workspace.git('status --porcelain'),
      });
    }
    expect(finalizeCommits).toHaveLength(1);
    expect(
      workspace.git(`log --format=%H ${headBefore}..HEAD -- assemblies`).split('\n').filter(Boolean)
    ).toEqual(finalizeCommits);
    const nameStatus = workspace
      .git(`show --name-status --format= ${finalizeCommits[0]}`)
      .split('\n');
    expect(nameStatus).toContain(`D\t${draftRelativePath}`);
    expect(
      nameStatus.some(
        (line) => line.startsWith('A\tassemblies/') && line.endsWith('/.forge/plasmid.json')
      )
    ).toBe(true);
    expect(
      nameStatus.some((line) =>
        /A\tassemblies\/.*\/contents\/sequence-snapshot-[a-f0-9]{64}\.gb$/.test(line)
      )
    ).toBe(true);
    expect(
      nameStatus.some((line) => line.startsWith('A\tassemblies/') && line.endsWith('.gb'))
    ).toBe(true);
    expect(workspace.git('status --porcelain')).toBe('');

    const unrelatedDir = join(workspace.dir, 'other');
    mkdirSync(unrelatedDir, { recursive: true });
    writeFileSync(
      join(unrelatedDir, 'file.gb'),
      'LOCUS       unrelated       4 bp    DNA     linear\nORIGIN\n        1 tgca\n//\n'
    );
    expect(workspace.git('status --porcelain')).toContain('?? other/');
    await reconcileAndWait(page, workspace.dir);
    await expect(fileTreeItemByPath(page, packageRoot)).not.toHaveAttribute('data-git-status');
    expect(
      workspace.git(`log --format=%H ${headBefore}..HEAD -- assemblies`).split('\n').filter(Boolean)
    ).toEqual(finalizeCommits);
    rmSync(unrelatedDir, { recursive: true });
    workspace.git('add -A -- other');
    if (workspace.git('diff --cached --name-only').trim())
      workspace.git('commit -m "Remove unrelated probe"');

    const userAsset = join(packageRoot, 'assets', 'gel.png');
    const markerPath = join(packageRoot, '.forge', 'plasmid.json');
    mkdirSync(join(packageRoot, 'assets'), { recursive: true });
    writeFileSync(userAsset, 'IRREPLACEABLE GEL IMAGE');
    writeFileSync(
      markerPath,
      `${JSON.stringify(
        {
          ...plasmidRecord,
          labAudit: { reviewedBy: 'Ada', disposition: 'approved' },
        },
        null,
        2
      )}\n`
    );
    workspace.git('add .');
    workspace.git('commit -m "Add curated plasmid asset"');
    const headBeforeRefinalize = workspace.git('rev-parse HEAD');

    const panel = page.locator(`[data-panel-content="${draft.panelId}"]`);
    await panel.getByTestId('toolbar-metadata').click();
    const reopen = panel.getByTestId('metadata-edit-assembly');
    await expect(reopen).toBeVisible({ timeout: 20_000 });
    await reopen.click();
    const toggle = panel.getByTestId('assembly-drawer-toggle');
    await expect(toggle).toBeVisible({ timeout: 20_000 });
    if ((await toggle.getAttribute('aria-pressed')) !== 'true') await toggle.click();
    const exportStep = panel.getByTestId('assembly-drawer-step-export');
    await expect(exportStep).toBeVisible({ timeout: 20_000 });
    await exportStep.evaluate((element) => element.scrollIntoView({ block: 'start' }));
    await expect(panel.getByTestId('accepted-assembly-existing-package')).toBeVisible({
      timeout: 20_000,
    });
    await expect(panel.getByTestId('assembly-save-location-picker')).toHaveCount(0);
    await expect(panel.getByTestId('assembly-save-location-new-folder')).toHaveCount(0);
    await finalizeButton.click();
    await awaitFinalizeSettled(panel, electronApp, workspace.dir);
    await expect
      .poll(() => workspace.git(`rev-list --count ${headBeforeRefinalize}..HEAD`), {
        timeout: 30_000,
      })
      .toBe('1');

    expect(readFileSync(userAsset, 'utf8')).toBe('IRREPLACEABLE GEL IMAGE');
    expect(
      readdirSync(assembliesDir).filter((name) => /\.(?:staging|previous)-/.test(name))
    ).toEqual([]);
    expect(
      readdirSync(assembliesDir, { withFileTypes: true }).filter((entry) => entry.isDirectory())
    ).toHaveLength(1);
    const updatedRecord = JSON.parse(readFileSync(markerPath, 'utf8')) as {
      id?: string;
      labAudit?: { reviewedBy?: string; disposition?: string };
      assembly?: { accepted?: { acceptedAssemblyVersionId?: string } };
      versionHistory?: {
        headId: string;
        revisions: Array<{
          id: string;
          kind: string;
          parentId: string | null;
          productSnapshot: { path: string; sha256: string };
        }>;
      };
    };
    expect(updatedRecord.id).toBe(plasmidRecord.id);
    expect(updatedRecord.versionHistory?.revisions.map((revision) => revision.kind)).toEqual([
      'assembly-finalization',
      'assembly-finalization',
    ]);
    expect(updatedRecord.versionHistory?.revisions[1].parentId).toBe(
      updatedRecord.versionHistory?.revisions[0].id
    );
    expect(updatedRecord.versionHistory?.headId).toBe(
      updatedRecord.versionHistory?.revisions[1].id
    );
    for (const revision of updatedRecord.versionHistory?.revisions ?? []) {
      expect(revision.productSnapshot.path).toMatch(
        /^contents\/sequence-snapshot-[a-f0-9]{64}\.gb$/
      );
      const bytes = readFileSync(join(packageRoot, revision.productSnapshot.path));
      expect(`sha256:${createHash('sha256').update(bytes).digest('hex')}`).toBe(
        revision.productSnapshot.sha256
      );
    }
    const updatedDocumentId = updatedRecord.id;
    if (!updatedDocumentId) throw new Error('Expected the re-finalized package document ID');
    const activeProductOwners = await page.evaluate(async (documentId) => {
      const entities = await window.electronAPI.lims.queryEntities({
        id: documentId,
        includeArchived: true,
        limit: 2,
      });
      return entities
        .filter((entity) => !entity.tombstone && entity.archivedAt === null)
        .map((entity) => ({ id: entity.id, kind: entity.kind, fields: entity.fields }));
    }, updatedDocumentId);
    expect(activeProductOwners).toHaveLength(1);
    expect(activeProductOwners[0].id).toBe(updatedDocumentId);
    expect(activeProductOwners[0].kind).toBe('plasmid');
    expect(activeProductOwners[0].fields).toMatchObject({
      _managedSequenceDocument: {
        kind: 'managed-sequence',
        packageId: updatedDocumentId,
        packageRoot,
      },
    });
    expect(activeProductOwners[0].fields).not.toHaveProperty('acceptedAssemblyVersionId');
    expect(await currentBinding(page, updatedDocumentId)).toEqual({
      path: packageRoot,
      file_kind: SEQUENCE_PACKAGE_FILE_KIND,
      status: 'current',
    });

    await page.evaluate(async (id) => {
      const canvas = window.__canvasStore.getState();
      const tab = canvas.findTab('sequence', id);
      if (tab) canvas.closeTab(tab.panelId, tab.tabId);
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
    }, constructId as string);
    const legacyPackageRoot = join(workspace.dir, 'puc19-araC-accepted');
    renameSync(packageRoot, legacyPackageRoot);
    const legacyMarkerPath = join(legacyPackageRoot, '.forge', 'plasmid.json');
    rmSync(join(legacyPackageRoot, '.forge', 'sequence-revision-publication.json'), {
      force: true,
    });
    const contentsDir = join(legacyPackageRoot, 'contents');
    const legacyPrimersDir = join(legacyPackageRoot, 'primers');
    const generatedMembers = readdirSync(contentsDir);
    const primerCsvName = generatedMembers.find((name) => name.endsWith('.primers.csv'));
    const primerFastaName = generatedMembers.find((name) => name.endsWith('.primers.fasta'));
    if (!primerCsvName || !primerFastaName) {
      throw new Error('Expected generated primer exports before legacy reconstruction');
    }
    for (const member of generatedMembers) {
      if (/^sequence-snapshot-[a-f0-9]{64}\.gb$/.test(member)) {
        rmSync(join(contentsDir, member));
      }
    }
    mkdirSync(legacyPrimersDir, { recursive: true });
    renameSync(join(contentsDir, primerCsvName), join(legacyPrimersDir, primerCsvName));
    renameSync(join(contentsDir, primerFastaName), join(legacyPrimersDir, primerFastaName));
    const legacyRecord = JSON.parse(readFileSync(legacyMarkerPath, 'utf8')) as Record<
      string,
      unknown
    >;
    delete legacyRecord.formatVersion;
    delete legacyRecord.members;
    delete legacyRecord.versionHistory;
    delete legacyRecord.evidenceRuns;
    legacyRecord.schema = 'waypoint.plasmid.v1';
    legacyRecord.kind = 'plasmid';
    const assembly = legacyRecord.assembly;
    if (!assembly || typeof assembly !== 'object' || Array.isArray(assembly)) {
      throw new Error('Expected accepted assembly payload before legacy reconstruction');
    }
    const accepted = (assembly as Record<string, unknown>).accepted;
    if (!accepted || typeof accepted !== 'object' || Array.isArray(accepted)) {
      throw new Error('Expected current accepted record before legacy reconstruction');
    }
    const acceptedArtifacts = (accepted as Record<string, unknown>).artifacts;
    if (
      !acceptedArtifacts ||
      typeof acceptedArtifacts !== 'object' ||
      Array.isArray(acceptedArtifacts)
    ) {
      throw new Error('Expected accepted artifact manifest before legacy reconstruction');
    }
    legacyRecord.assembly = {
      ...(assembly as Record<string, unknown>),
      primers: {
        csv: `primers/${primerCsvName}`,
        fasta: `primers/${primerFastaName}`,
      },
      accepted: {
        ...(accepted as Record<string, unknown>),
        designId: draft.id,
        acceptedAssemblyVersionId: constructId,
        artifacts: {
          ...(acceptedArtifacts as Record<string, unknown>),
          primerCsvPath: `primers/${primerCsvName}`,
          primerFastaPath: `primers/${primerFastaName}`,
        },
      },
    };
    writeFileSync(legacyMarkerPath, `${JSON.stringify(legacyRecord, null, 2)}\n`);
    await electronApp.evaluate(
      async ({ app }, { constructEntityId, designEntityId, oldRoot, newRoot }) => {
        await new Promise<void>((resolve) => setImmediate(resolve));
        const runtime = process as typeof process & { getBuiltinModule(id: string): unknown };
        const { createRequire } = runtime.getBuiltinModule(
          'module'
        ) as typeof import('node:module');
        const { join } = runtime.getBuiltinModule('path') as typeof import('node:path');
        const Database = createRequire(join(app.getAppPath(), 'package.json'))(
          'better-sqlite3'
        ) as typeof import('better-sqlite3');
        const db = new Database(join(app.getPath('userData'), 'dnaforge.db'), {
          fileMustExist: true,
        });
        try {
          db.pragma('busy_timeout = 5000');
          db.pragma('foreign_keys = ON');
          const result = db
            .prepare(
              `UPDATE catalog_entity_files
           SET entity_id = ?, path = ?, relative_path = ?, file_kind = ?, updated_at = updated_at + 1
           WHERE entity_id = ? AND path = ? AND status = 'current'`
            )
            .run(
              designEntityId,
              newRoot,
              'puc19-araC-accepted',
              'waypoint-plasmid',
              constructEntityId,
              oldRoot
            );
          if (result.changes !== 1) {
            throw new Error(`Expected one legacy binding rewrite, changed ${result.changes}`);
          }
        } finally {
          db.close();
        }
      },
      {
        constructEntityId: constructId as string,
        designEntityId: draft.id,
        oldRoot: packageRoot,
        newRoot: legacyPackageRoot,
      }
    );
    workspace.git('add -A');
    workspace.git('commit -m "Recreate legacy design-bound package"');
    await reconcileAndWait(page, workspace.dir);
    expect(await currentBinding(page, constructId as string)).toEqual({
      path: legacyPackageRoot,
      file_kind: SEQUENCE_PACKAGE_FILE_KIND,
      status: 'current',
    });
    expect(await currentBinding(page, draft.id)).toBeNull();
    const headBeforeLegacyRepair = workspace.git('rev-parse HEAD');

    const legacyPanelId = await page.evaluate(
      ({ designId, name }) => {
        const draftWindow = window as unknown as DraftTestWindow;
        const canvasStore = draftWindow.__canvasStore;
        if (!canvasStore) throw new Error('Canvas test bridge is unavailable');
        canvasStore.getState().openWithSmartPlacement('design', designId, name);
        const found = canvasStore.getState().findTab('design', designId);
        if (!found) throw new Error('Legacy design tab did not open');
        return found.panelId;
      },
      { designId: draft.id, name: draft.name }
    );
    const legacyPanel = page.locator(`[data-panel-content="${legacyPanelId}"]`);
    const legacyToggle = legacyPanel.getByTestId('assembly-drawer-toggle');
    await expect(legacyToggle).toBeVisible({ timeout: 20_000 });
    if ((await legacyToggle.getAttribute('aria-pressed')) !== 'true') await legacyToggle.click();
    await legacyPanel
      .getByTestId('assembly-drawer-step-export')
      .evaluate((element) => element.scrollIntoView({ block: 'start' }));
    await expect(legacyPanel.getByTestId('accepted-assembly-existing-package')).toBeVisible({
      timeout: 20_000,
    });
    await expect(legacyPanel.getByTestId('assembly-save-location-picker')).toHaveCount(0);
    const legacyFinalize = legacyPanel.getByTestId('finalize-accepted-assembly');
    await expect(legacyFinalize).toBeEnabled({ timeout: 20_000 });
    await legacyFinalize.click();
    await expect
      .poll(() => workspace.git(`rev-list --count ${headBeforeLegacyRepair}..HEAD`), {
        timeout: 30_000,
      })
      .toBe('1');

    expect(await currentBinding(page, constructId as string)).toEqual({
      path: legacyPackageRoot,
      file_kind: SEQUENCE_PACKAGE_FILE_KIND,
      status: 'current',
    });
    expect(await currentBinding(page, draft.id)).toBeNull();
    expect(existsSync(join(legacyPackageRoot, productFile))).toBe(true);
    expect(
      readdirSync(assembliesDir, { withFileTypes: true }).filter((entry) => entry.isDirectory())
    ).toHaveLength(0);
    const repairedRecord = JSON.parse(readFileSync(legacyMarkerPath, 'utf8')) as {
      schema?: string;
      formatVersion?: number;
      id?: string;
    };
    expect(repairedRecord).toMatchObject({
      schema: SEQUENCE_PACKAGE_SCHEMA,
      formatVersion: SEQUENCE_PACKAGE_FORMAT_VERSION,
      id: constructId,
    });
    const leftover = workspace
      .git('status --porcelain')
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0)
      .filter((line) => !line.includes('.waypoint/project-memory/'));
    expect(leftover).toEqual([]);
    expect(relevantErrors).toEqual([]);
  });
});
