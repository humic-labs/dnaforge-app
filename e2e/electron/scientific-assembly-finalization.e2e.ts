// @electron-lane linux
import { waitForScientificSequenceIdentity } from './helpers/scientific-sequence-identity';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { parseWorkspaceIdentity } from '../../packages/core/domain-services/src/scientific-documents';
import type { ScientificAcceptedWorkspace } from '@waypoint/domain-services';
import { workspaceScopeKey } from '../../apps/desktop/src/shared/workspace-scoped-identity';
import { parseSequencePackageDocument } from '../../apps/desktop/src/db/sequence-package';
import { SEQUENCE_PACKAGE_FORMAT_VERSION } from '../../apps/desktop/src/db/sequence-package-contract';
import { scientificIdentityPath } from '../../packages/core/scientific-objects/src/workspace';
import { ELECTRON_E2E_API_PORT, expect, fileTreeItemByName } from './electron-fixtures';
import { standaloneGenBankTest as test } from './fixtures/standalone-genbank';
import { e2eSessionHeaders } from './fixtures/session-token';
import {
  openLimsRegistry,
  expandLimsRegistry,
  registryRow,
  setRegistryArchived,
} from './lims-shared';
import {
  injectFileBackedAssembly,
  currentCatalogPathForEntity,
} from './helpers/accepted-assembly-mcp';
import { readLimsEntityProjectionById } from './helpers/lims-audit-oracle';
import { readPendingScientificJobsFromProfile } from './helpers/scientific-job-oracle';

const identity = 'e2e3243-scientific-assembly-finalization';
const capabilities =
  'read-workspace,read-sequences,edit-assembly,create-entity,write-workspace,finalize-assembly,modify-tabs';
const previousIdentity = process.env.DNAFORGE_MCP_AGENT_IDENTITY;
const previousCapabilities = process.env.DNAFORGE_MCP_GRANT_CAPABILITIES;
test.beforeAll(() => {
  process.env.DNAFORGE_MCP_AGENT_IDENTITY = identity;
  process.env.DNAFORGE_MCP_GRANT_CAPABILITIES = capabilities;
});
test.afterAll(() => {
  if (previousIdentity === undefined) delete process.env.DNAFORGE_MCP_AGENT_IDENTITY;
  else process.env.DNAFORGE_MCP_AGENT_IDENTITY = previousIdentity;
  if (previousCapabilities === undefined) delete process.env.DNAFORGE_MCP_GRANT_CAPABILITIES;
  else process.env.DNAFORGE_MCP_GRANT_CAPABILITIES = previousCapabilities;
});
async function callTool(name: string, args: Record<string, unknown>) {
  const api = `http://127.0.0.1:${ELECTRON_E2E_API_PORT}`;
  await expect
    .poll(async () => {
      try {
        return (await fetch(`${api}/health`)).ok;
      } catch {
        return false;
      }
    })
    .toBe(true);
  const headers = {
    ...e2eSessionHeaders(),
    'Content-Type': 'application/json',
    'X-DNAForge-Agent-Identity': identity,
    'X-DNAForge-Agent-Capabilities': capabilities,
  };
  const response = await fetch(`${api}/mcp/call`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ name, arguments: args }),
  });
  let body = await response.json();
  if (response.status === 202) {
    expect(body, JSON.stringify(body)).toMatchObject({ ok: true, toolName: name });
    expect(body.status).toMatch(/^(queued|running)$/);
    const jobId: string = body.jobId;
    expect(typeof jobId).toBe('string');
    await expect
      .poll(
        async () => {
          const status = await fetch(`${api}/mcp/jobs/${encodeURIComponent(jobId)}`, { headers });
          const snapshot = await status.json();
          expect(status.status, JSON.stringify(snapshot)).toBe(200);
          expect(snapshot).toMatchObject({ ok: true, jobId, toolName: name });
          body = snapshot;
          return snapshot.status;
        },
        { timeout: 120_000 }
      )
      .toMatch(/^(completed|failed|canceled)$/);
    expect(body.status, JSON.stringify(body)).toBe('completed');
  } else {
    expect(response.status, JSON.stringify(body)).toBe(200);
  }
  expect(body, JSON.stringify(body)).toMatchObject({ ok: true, result: { ok: true } });
  return body.result.result;
}

test('real assembly Finalize accepts its native package, primers and exact construction history together', async ({
  page,
  electronApp,
  userDataProfile,
  workspace,
  relaunchElectron,
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const owner = await waitForScientificSequenceIdentity(page, workspace.dir, workspace.gbFile);
  const scientificWorkspace = parseWorkspaceIdentity(workspaceScopeKey(owner.repo_uuid, owner.id));
  const source = readFileSync(workspace.gbFile, 'utf8');
  const enrolled = await page.evaluate(
    (input) => window.electronAPI.scientificObjects.submit(input),
    {
      workspaceRoot: workspace.dir,
      request: {
        workspace: scientificWorkspace,
        operationId: 'enroll-assembly-source',
        expectedHead: null,
        source: {
          kind: 'documents' as const,
          entries: [
            {
              resourceId: owner.documentId,
              path: basename(workspace.gbFile),
              representation: { format: 'genbank-v1', text: source },
            },
          ],
        },
      },
    }
  );
  expect(enrolled.delivery).toMatchObject({ kind: 'complete' });
  const draft = await injectFileBackedAssembly(
    page,
    workspace.dir,
    workspace.gbFile,
    owner.documentId,
    { fileName: 'NativeAssembly.wpdesign', settledMarker: 'accepted-native' }
  );
  await expect
    .poll(() =>
      page.evaluate((id) => {
        const bridge = window.__test as unknown as {
          hasPendingDesignArtifactMirror(id: string): boolean;
        };
        return bridge.hasPendingDesignArtifactMirror(id);
      }, draft.designId)
    )
    .toBe(false);
  workspace.git('add -A');
  workspace.git("commit -m 'Prepare native assembly inputs'");
  const baseline = workspace.git('rev-parse HEAD');
  const preview = await callTool('preview_finalize_design_assembly', {
    designId: draft.designId,
    expectedDesignVersion: draft.designVersion,
  });
  expect(preview.canFinalize, JSON.stringify(preview)).toBe(true);
  const progress = setTimeout(() => {
    void page
      .evaluate(
        async ({ root, scientificWorkspace, designId }) => {
          const accepted = await window.electronAPI.scientificObjects.list({
            workspaceRoot: root,
            request: { workspace: scientificWorkspace },
          });
          const bridge = window.__test as unknown as {
            hasPendingDesignArtifactMirror(id: string): boolean;
            getDesignStore(): {
              getState(): {
                designs: Record<string, { acceptedAssemblyVersion?: { lifecycle?: string } }>;
              };
            };
          };
          return {
            head: accepted.head,
            resources: accepted.entries.map((entry) => ({
              id: entry.resourceId,
              kind: entry.document.kind,
            })),
            mirrorPending: bridge.hasPendingDesignArtifactMirror(designId),
            lifecycle: bridge.getDesignStore().getState().designs[designId]?.acceptedAssemblyVersion
              ?.lifecycle,
          };
        },
        { root: workspace.dir, scientificWorkspace, designId: draft.designId }
      )
      .then((value) => console.log('FINALIZE_PROGRESS', JSON.stringify(value)))
      .catch((error: unknown) => console.log('FINALIZE_PROGRESS_ERROR', String(error)));
  }, 20_000);
  let result: Record<string, any>;
  try {
    result = await callTool('finalize_design_assembly', {
      designId: draft.designId,
      expectedDesignVersion: draft.designVersion,
      previewFingerprint: preview.previewFingerprint,
      idempotencyKey: 'native-assembly-once',
    });
  } finally {
    clearTimeout(progress);
  }
  expect(result, JSON.stringify(result)).toMatchObject({
    status: 'completed',
    historyState: 'committed',
    constructId: preview.constructId,
  });
  const current = await page.evaluate((input) => window.electronAPI.scientificObjects.list(input), {
    workspaceRoot: workspace.dir,
    request: { workspace: scientificWorkspace },
  });
  expect(current.head).not.toBe(enrolled.currentHead);
  const product = current.entries.find((entry) => entry.resourceId === result.constructId);
  const history = current.entries.find(
    (entry) => entry.resourceId === `accepted-assembly:${result.acceptedAssemblyVersionId}`
  );
  expect(product?.document.kind).toBe('sequence');
  if (history?.document.kind !== 'accepted-assembly')
    throw new Error('Finalize did not accept its immutable construction record.');
  expect(history.document.product).toEqual({
    resourceId: product!.resourceId,
    revisionId: product!.revisionId,
  });
  const sourceEntry = current.entries.find((entry) => entry.resourceId === owner.documentId)!;
  expect(history.document.sources).toEqual([
    { resourceId: owner.documentId, revisionId: sourceEntry.revisionId },
  ]);
  expect(history.document.primers.length).toBeGreaterThan(0);
  for (const pin of history.document.primers) {
    expect(current.entries.find((entry) => entry.resourceId === pin.resourceId)).toMatchObject({
      revisionId: pin.revisionId,
      document: { kind: 'primer' },
    });
  }
  const packageRoot = await currentCatalogPathForEntity(page, result.constructId);
  if (!packageRoot) throw new Error('Finalize did not bind its native package root.');
  const metadataText = readFileSync(join(packageRoot, '.forge', 'plasmid.json'), 'utf8');
  const metadata = parseSequencePackageDocument(metadataText);
  expect(metadata).toMatchObject({
    formatVersion: SEQUENCE_PACKAGE_FORMAT_VERSION,
    id: result.constructId,
  });
  const raw = readFileSync(join(packageRoot, metadata.product.file), 'utf8');
  expect(metadata.versionHistory.revisions).toHaveLength(1);
  const productSnapshot = metadata.versionHistory.revisions[0].productSnapshot;
  expect(readFileSync(join(packageRoot, productSnapshot.path), 'utf8')).toBe(raw);
  const acceptedProduct = await page.evaluate(
    (input) => window.electronAPI.scientificObjects.read(input),
    {
      workspaceRoot: workspace.dir,
      request: {
        workspace: scientificWorkspace,
        resourceId: result.constructId,
        revisionId: product!.revisionId,
      },
    }
  );
  expect(acceptedProduct?.representation?.text).toBe(raw);
  expect(existsSync(draft.draftPath)).toBe(false);
  expect(workspace.git(`rev-list --count ${baseline}..HEAD`)).toBe('1');
  expect(workspace.git('status --porcelain')).toBe('');
  expect(workspace.git(`show HEAD:${scientificIdentityPath}`)).toContain(history.resourceId);
  const reopenedApp = electronApp;
  let reopened = page;
  reopened.on('pageerror', (error) => errors.push(error.message));
  const persisted = await reopened.evaluate(
    (input) => window.electronAPI.scientificObjects.read(input),
    {
      workspaceRoot: workspace.dir,
      request: {
        workspace: scientificWorkspace,
        resourceId: history.resourceId,
        revisionId: history.revisionId,
      },
    }
  );
  expect(persisted?.document).toEqual(history.document);
  const assemblies = fileTreeItemByName(reopened, 'assemblies');
  if ((await assemblies.getAttribute('aria-expanded')) !== 'true') await assemblies.click();
  await expect(assemblies).toHaveAttribute('aria-expanded', 'true');
  await fileTreeItemByName(reopened, metadata.name).dblclick();
  await expect
    .poll(() =>
      reopened.evaluate(
        (id) => window.__test!.getSequenceStore().sequences[id]?.sequence,
        result.constructId
      )
    )
    .toBe(parseGenBankFull(raw).sequence);
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(source);

  const strainId = 'native-assembly-planning-stock';
  const strainRelativePath = 'native-planning-stock.entity.json';
  const strainText = `${JSON.stringify(
    {
      schema: 'waypoint.entity.v1',
      id: strainId,
      kind: 'strain',
      name: 'Native assembly planning stock',
      fields: { genotypeCanonical: 'planned', retainedMetadata: { provenance: ['stock record'] } },
      registrationStatus: 'tracked',
      domainStatus: 'planned',
      source: { type: 'manual', values: { purpose: 'native lifecycle qualification' } },
      relationships: [
        {
          type: 'carried_by',
          fromEntityId: result.constructId,
          toEntityId: strainId,
          payload: { assertion: 'planned', retained: true },
        },
      ],
    },
    null,
    2
  )}\n`;
  const readCurrent = async (window = reopened) => {
    let result: ScientificAcceptedWorkspace | undefined;
    await expect
      .poll(async () => {
        try {
          result = await window.evaluate(
            (input) => window.electronAPI.scientificObjects.list(input),
            {
              workspaceRoot: workspace.dir,
              request: { workspace: scientificWorkspace },
            }
          );
          return true;
        } catch (error) {
          if (error instanceof Error && error.message.includes('WORKSPACE_SYNC_DATABASE_BUSY'))
            return false;
          throw error;
        }
      })
      .toBe(true);
    return result!;
  };
  const beforeStock = await readCurrent();
  expect(
    await reopened.evaluate((input) => window.electronAPI.scientificObjects.submit(input), {
      workspaceRoot: workspace.dir,
      request: {
        workspace: scientificWorkspace,
        operationId: 'native-lifecycle-stock',
        expectedHead: beforeStock.head,
        source: {
          kind: 'native-artifact' as const,
          expectedRevisionId: null,
          entry: {
            resourceId: strainId,
            path: strainRelativePath,
            representation: { format: 'strain-entity-v1' as const, text: strainText },
          },
        },
      },
    })
  ).toMatchObject({ receipt: { outcome: 'changed' }, delivery: { kind: 'complete' } });
  const historyBaseline = await readCurrent();
  const fileRow = (path: string) =>
    reopened.locator(
      `[data-testid="file-tree-item"][data-entry-path="${path.replaceAll('"', '\\"')}"]`
    );
  const rename = async (path: string, stem: string) => {
    await fileRow(path).click({ button: 'right' });
    await reopened.getByRole('menuitem', { name: 'Rename', exact: true }).click();
    await reopened.getByTestId('file-tree-rename-input').fill(stem);
    await reopened.getByTestId('file-tree-rename-input').press('Enter');
    await expect.poll(() => existsSync(path)).toBe(false);
  };
  await fileRow(packageRoot).click({ button: 'right' });
  await reopened.getByRole('menuitem', { name: 'Rename', exact: true }).click();
  await reopened.getByRole('textbox', { name: 'Name', exact: true }).fill('RenamedNativeAssembly');
  await reopened.getByRole('textbox', { name: 'Name', exact: true }).press('Enter');
  await expect
    .poll(() => JSON.parse(readFileSync(join(packageRoot, '.forge', 'plasmid.json'), 'utf8')).name)
    .toBe('RenamedNativeAssembly');
  await expect
    .poll(() =>
      readLimsEntityProjectionById(reopenedApp, result.constructId).then((rows) =>
        rows.map(({ name }) => ({ name }))
      )
    )
    .toEqual([{ name: 'RenamedNativeAssembly' }]);
  await expect
    .poll(() => workspace.git('log -1 --pretty=%s'))
    .toBe('Update metadata for RenamedNativeAssembly');
  const renamedMetadata = parseSequencePackageDocument(
    readFileSync(join(packageRoot, '.forge', 'plasmid.json'), 'utf8')
  );
  expect(renamedMetadata.versionHistory.revisions).toHaveLength(2);
  expect(
    renamedMetadata.versionHistory.revisions.find(
      (revision) => revision.id === renamedMetadata.versionHistory.headId
    )?.state.name
  ).toBe('RenamedNativeAssembly');
  expect(await currentCatalogPathForEntity(reopened, result.constructId)).toBe(packageRoot);
  await reopenedApp.evaluate(({ dialog }, destination) => {
    const previous = dialog.showOpenDialog;
    dialog.showOpenDialog = async () => {
      dialog.showOpenDialog = previous;
      return { canceled: false, filePaths: [destination] };
    };
  }, workspace.dir);
  await fileRow(packageRoot).click({ button: 'right' });
  await reopened.getByRole('menuitem', { name: 'Move to…', exact: true }).click();
  await expect.poll(() => existsSync(packageRoot)).toBe(false);
  const renamedPackage = await currentCatalogPathForEntity(reopened, result.constructId);
  if (!renamedPackage || renamedPackage === packageRoot)
    throw new Error('The ordinary package rename did not retarget its stable identity.');
  const relocatedMetadata = readFileSync(join(renamedPackage, '.forge', 'plasmid.json'), 'utf8');
  const relocatedRaw = readFileSync(join(renamedPackage, metadata.product.file), 'utf8');
  expect(parseSequencePackageDocument(relocatedMetadata).id).toBe(result.constructId);
  await fileRow(renamedPackage).click({ button: 'right' });
  await reopened.getByRole('menuitem', { name: 'Duplicate', exact: true }).click();
  await expect
    .poll(
      async () =>
        (await readCurrent()).entries.filter((entry) => entry.document.kind === 'sequence').length
    )
    .toBe(3);
  const copiedProduct = (await readCurrent()).entries.find(
    (entry) =>
      entry.document.kind === 'sequence' &&
      entry.resourceId !== result.constructId &&
      entry.resourceId !== owner.documentId
  );
  if (!copiedProduct) throw new Error('Ordinary package Duplicate has no fresh accepted identity.');
  const copiedPackage = await currentCatalogPathForEntity(reopened, copiedProduct.resourceId);
  if (!copiedPackage) throw new Error('Copied sequence has no current native package binding.');
  const copiedMetadata = JSON.parse(
    readFileSync(join(copiedPackage, '.forge', 'plasmid.json'), 'utf8')
  );
  expect(copiedMetadata).toMatchObject({
    id: copiedProduct.resourceId,
    copySource: { resourceId: result.constructId },
  });
  expect(readFileSync(join(copiedPackage, metadata.product.file), 'utf8')).toBe(relocatedRaw);
  await rename(join(workspace.dir, strainRelativePath), 'renamed-native-planning-stock');
  const renamedStock = join(workspace.dir, 'renamed-native-planning-stock.entity.json');
  await fileRow(renamedStock).click({ button: 'right' });
  await reopened.getByRole('menuitem', { name: 'Duplicate', exact: true }).click();
  await expect
    .poll(
      async () =>
        (await readCurrent()).entries.filter((entry) => entry.document.kind === 'strain').length
    )
    .toBe(2);
  const copiedStock = (await readCurrent()).entries.find(
    (entry) => entry.document.kind === 'strain' && entry.resourceId !== strainId
  );
  if (!copiedStock) throw new Error('Ordinary strain Duplicate has no fresh accepted identity.');
  expect(JSON.parse(readFileSync(join(workspace.dir, copiedStock.path), 'utf8'))).toMatchObject({
    id: copiedStock.resourceId,
    source: { values: { copySource: { resourceId: strainId } } },
    fields: { retainedMetadata: { provenance: ['stock record'] } },
  });
  await openLimsRegistry(reopened);
  await expandLimsRegistry(reopened);
  for (const [resourceId, path, restoredText] of [
    [strainId, renamedStock, strainText],
    [result.constructId as string, renamedPackage, relocatedMetadata],
  ]) {
    await reopened.getByTestId('lims-registry-search').fill('');
    await registryRow(reopened, resourceId).click();
    await reopened.getByTestId('lims-registry-preview-archive').click();
    await expect.poll(() => existsSync(path)).toBe(false);
    await setRegistryArchived(reopened, true);
    await expect(registryRow(reopened, resourceId)).toHaveAttribute('data-archived', 'true');
    await registryRow(reopened, resourceId).click();
    await reopened.getByTestId('lims-registry-preview-restore').click();

    await expect(reopened.getByTestId('lims-registry-action-note')).toHaveText(/^Restored .+\.$/);
    await expect(registryRow(reopened, resourceId)).not.toHaveAttribute('data-archived', 'true');
    await expect.poll(() => existsSync(path)).toBe(true);
    expect(
      readFileSync(resourceId === strainId ? path : join(path, '.forge', 'plasmid.json'), 'utf8')
    ).toBe(restoredText);
  }
  await reopened.getByTestId('lims-registry-collapse').click();
  await reopened.getByTestId('files-button').click();
  const primerToRemove = historyBaseline.entries.find((entry) => entry.document.kind === 'primer');
  if (!primerToRemove) throw new Error('Accepted construction has no recorded primer.');
  const primerPath = join(workspace.dir, primerToRemove.path);
  const primerBytes = readFileSync(primerPath, 'utf8');
  const primerFolder = fileTreeItemByName(reopened, 'primers');
  if ((await primerFolder.getAttribute('aria-expanded')) !== 'true') await primerFolder.click();
  await fileRow(primerPath).click({ button: 'right' });
  await reopened.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  await expect(
    reopened
      .getByText(`Could not move "${basename(primerPath)}" to Trash. No files were deleted.`)
      .first()
  ).toBeVisible();
  expect(readFileSync(primerPath, 'utf8')).toBe(primerBytes);
  rmSync(primerPath);
  await expect.poll(() => existsSync(primerPath)).toBe(false);
  expect(
    (await readCurrent()).entries.find((entry) => entry.resourceId === history.resourceId)
  ).toEqual(history);
  const beforeRestore = await readCurrent();
  expect(
    await reopened.evaluate((input) => window.electronAPI.scientificObjects.submit(input), {
      workspaceRoot: workspace.dir,
      request: {
        workspace: scientificWorkspace,
        operationId: 'native-complete-history-restore',
        expectedHead: beforeRestore.head,
        source: { kind: 'restore-workspace' as const, version: historyBaseline.head! },
      },
    })
  ).toMatchObject({ receipt: { outcome: 'changed' }, delivery: { kind: 'complete' } });
  expect(readFileSync(primerPath, 'utf8')).toBe(primerBytes);
  expect(readFileSync(join(workspace.dir, strainRelativePath), 'utf8')).toBe(strainText);
  expect(readFileSync(join(packageRoot, '.forge', 'plasmid.json'), 'utf8')).toBe(metadataText);
  expect(readFileSync(join(packageRoot, metadata.product.file), 'utf8')).toBe(raw);
  expect(existsSync(renamedPackage)).toBe(false);
  expect(existsSync(copiedPackage)).toBe(false);
  expect(existsSync(join(workspace.dir, copiedStock.path))).toBe(false);
  const restoredState = await readCurrent();
  for (const prior of historyBaseline.entries) {
    expect(
      restoredState.entries.find((entry) => entry.resourceId === prior.resourceId)
    ).toMatchObject({ document: prior.document, path: prior.path });
  }
  expect(restoredState.entries.find((entry) => entry.resourceId === history.resourceId)).toEqual(
    history
  );

  reopened = await relaunchElectron();
  reopened.on('pageerror', (error) => errors.push(error.message));
  const restartedState = await readCurrent(reopened);
  expect(restartedState.head).toBe(restoredState.head);
  expect(restartedState.entries.find((entry) => entry.resourceId === history.resourceId)).toEqual(
    history
  );
  for (const prior of historyBaseline.entries) {
    expect(
      restartedState.entries.find((entry) => entry.resourceId === prior.resourceId)
    ).toMatchObject({ document: prior.document, path: prior.path });
  }

  const updatedStock = `${JSON.stringify({ ...JSON.parse(strainText), name: 'Updated native planning stock' }, null, 2)}\n`;
  writeFileSync(join(workspace.dir, strainRelativePath), 'unsubmitted external stock draft\n');
  const stockRevision = restoredState.entries.find((entry) => entry.resourceId === strainId)!;
  const pendingPublication = await reopened.evaluate(
    (input) => window.electronAPI.scientificObjects.submit(input),
    {
      workspaceRoot: workspace.dir,
      request: {
        workspace: scientificWorkspace,
        operationId: 'native-restart-pending-stock',
        expectedHead: restoredState.head,
        source: {
          kind: 'native-artifact' as const,
          expectedRevisionId: stockRevision.revisionId,
          entry: {
            resourceId: strainId,
            path: strainRelativePath,
            representation: { format: 'strain-entity-v1' as const, text: updatedStock },
          },
        },
      },
    }
  );
  expect(pendingPublication).toMatchObject({
    receipt: { outcome: 'changed' },
    delivery: { kind: 'blocked' },
  });
  const blockedRestart = await relaunchElectron();
  expect(readFileSync(join(workspace.dir, strainRelativePath), 'utf8')).toBe(
    'unsubmitted external stock draft\n'
  );
  expect((await readCurrent(blockedRestart)).head).toBe(pendingPublication.currentHead);
  const pendingJobs = readPendingScientificJobsFromProfile(userDataProfile.path, owner.id);
  expect(pendingJobs).toHaveLength(1);
  expect(pendingJobs[0].status).toBe('blocked');
  writeFileSync(join(workspace.dir, strainRelativePath), strainText);
  const recoveredRestart = await relaunchElectron();
  recoveredRestart.on('pageerror', (error) => errors.push(error.message));
  expect(readFileSync(join(workspace.dir, strainRelativePath), 'utf8')).toBe(updatedStock);
  expect((await readCurrent(recoveredRestart)).head).toBe(pendingPublication.currentHead);
  const recoveredJobs = readPendingScientificJobsFromProfile(userDataProfile.path, owner.id);
  expect(recoveredJobs).toEqual([]);
  expect(errors).toEqual([]);
});
