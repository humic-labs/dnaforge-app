// @electron-lane linux
import { readLimsEntityProjectionById } from './helpers/lims-audit-oracle';
import { existsSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import { parseWorkspaceIdentity } from '../../packages/core/domain-services/src/scientific-documents';
import { workspaceScopeKey } from '../../apps/desktop/src/shared/workspace-scoped-identity';
import { WORKSPACE_SYNC_DATABASE_BUSY_CODE } from '../../apps/desktop/src/shared/workspace-sync-errors';
import { ELECTRON_E2E_API_PORT, test, expect, fileTreeItemByName } from './electron-fixtures';
import { e2eSessionHeaders } from './fixtures/session-token';
import {
  openLimsRegistry,
  expandLimsRegistry,
  registryRow,
  setRegistryArchived,
} from './lims-shared';

const agentIdentity = 'e2e3243-primer-directory-case';
const capabilities = 'read-workspace,read-sequences,create-entity,edit-primers';
const originalIdentity = process.env.DNAFORGE_MCP_AGENT_IDENTITY;
const originalCapabilities = process.env.DNAFORGE_MCP_GRANT_CAPABILITIES;
test.beforeAll(() => {
  process.env.DNAFORGE_MCP_AGENT_IDENTITY = agentIdentity;
  process.env.DNAFORGE_MCP_GRANT_CAPABILITIES = capabilities;
});
test.afterAll(() => {
  if (originalIdentity === undefined) delete process.env.DNAFORGE_MCP_AGENT_IDENTITY;
  else process.env.DNAFORGE_MCP_AGENT_IDENTITY = originalIdentity;
  if (originalCapabilities === undefined) delete process.env.DNAFORGE_MCP_GRANT_CAPABILITIES;
  else process.env.DNAFORGE_MCP_GRANT_CAPABILITIES = originalCapabilities;
});

test('native primer lifecycle across mixed-case paths, ordinary Duplicate and Registry undo/archive/restore survives restart', async ({
  page,
  workspace,
  relaunchElectron,
}) => {
  const errors: string[] = [];
  const observe = (window: typeof page) => {
    window.on('pageerror', (error) => errors.push(error.message));
    window.on('console', (message) => {
      if (message.type() === 'error' && /scientific|primer|reconcile/iu.test(message.text()))
        errors.push(message.text());
    });
  };
  observe(page);
  const owner = await page.evaluate(
    async (root) =>
      (
        await window.electronAPI.db.select<{ id: number; repo_uuid: string | null }>(
          'SELECT id, repo_uuid FROM workspaces WHERE path = ?',
          [root]
        )
      )[0],
    workspace.dir
  );
  const identity = parseWorkspaceIdentity(workspaceScopeKey(owner.repo_uuid, owner.id));
  const isReadBusy = (error: unknown) =>
    error instanceof Error && error.message.includes(`${WORKSPACE_SYNC_DATABASE_BUSY_CODE}:`);
  const readScientific = async <T>(read: () => Promise<T>): Promise<T> => {
    let result: T | undefined;
    await expect
      .poll(async () => {
        try {
          result = await read();
          return true;
        } catch (error) {
          if (isReadBusy(error)) return false;
          throw error;
        }
      })
      .toBe(true);
    return result!;
  };
  const enrolled = await page.evaluate(
    (input) => window.electronAPI.scientificObjects.submit(input),
    {
      workspaceRoot: workspace.dir,
      request: {
        workspace: identity,
        operationId: 'enroll-case-directory',
        expectedHead: null,
        source: { kind: 'documents' as const, entries: [] },
      },
    }
  );
  expect(enrolled.delivery).toMatchObject({ kind: 'complete' });
  mkdirSync(join(workspace.dir, 'primers'));
  const relativePath = 'Primers/Construction/case-directory.primer.json';
  await expect
    .poll(async () => {
      try {
        return (await fetch(`http://127.0.0.1:${ELECTRON_E2E_API_PORT}/health`)).ok;
      } catch {
        return false;
      }
    })
    .toBe(true);
  const response = await fetch(`http://127.0.0.1:${ELECTRON_E2E_API_PORT}/mcp/call`, {
    method: 'POST',
    headers: {
      ...e2eSessionHeaders(),
      'Content-Type': 'application/json',
      'X-DNAForge-Agent-Identity': agentIdentity,
      'X-DNAForge-Agent-Capabilities': capabilities,
    },
    body: JSON.stringify({
      name: 'create_primer',
      arguments: {
        artifactPath: relativePath,
        name: 'Case directory oligo',
        oligo: { notation: 'ACGTACGTACGTACGTACGT', vendor: 'idt' },
      },
    }),
  });
  let body = await response.json();
  if (response.status === 202) {
    expect(body, JSON.stringify(body)).toMatchObject({
      ok: true,
      jobId: expect.any(String),
      toolName: 'create_primer',
    });
    const jobId: string = body.jobId;
    await expect
      .poll(
        async () => {
          const job = await fetch(
            `http://127.0.0.1:${ELECTRON_E2E_API_PORT}/mcp/jobs/${encodeURIComponent(jobId)}`,
            {
              headers: {
                ...e2eSessionHeaders(),
                'X-DNAForge-Agent-Identity': agentIdentity,
                'X-DNAForge-Agent-Capabilities': capabilities,
              },
            }
          );
          const jobBody = await job.json();
          expect(job.status, JSON.stringify(jobBody)).toBe(200);
          body = { ...jobBody, ok: !['failed', 'canceled'].includes(jobBody.status) };
          return body.status;
        },
        { timeout: 60_000 }
      )
      .toMatch(/^(?:completed|failed|canceled)$/u);
  } else {
    expect(response.status, JSON.stringify(body)).toBe(200);
  }
  expect(body.ok, JSON.stringify(body)).toBe(true);
  const result = body.result.result;
  expect(result, JSON.stringify(body)).toMatchObject({ changed: true, gitCommitted: true });
  const current = await readScientific(() =>
    page.evaluate((input) => window.electronAPI.scientificObjects.list(input), {
      workspaceRoot: workspace.dir,
      request: { workspace: identity },
    })
  );
  const primers = current.entries.filter((entry) => entry.document.kind === 'primer');
  expect(primers).toHaveLength(1);
  const primer = primers[0];
  expect(primer.resourceId).toBe(result.primerId);
  const physicalPath = realpathSync.native(join(workspace.dir, relativePath));
  expect(join(workspace.dir, primer.path)).toBe(physicalPath);
  const bytes = readFileSync(physicalPath, 'utf8');
  const exact = await readScientific(() =>
    page.evaluate((input) => window.electronAPI.scientificObjects.read(input), {
      workspaceRoot: workspace.dir,
      request: { workspace: identity, resourceId: primer.resourceId },
    })
  );
  expect(exact?.representation?.text).toBe(bytes);
  expect(JSON.parse(bytes)).toMatchObject({
    id: primer.resourceId,
    artifactRevision: 1,
    file: { workspaceRelativePath: primer.path },
  });
  const { app: reopenedApp, page: reopened } = await relaunchElectron(undefined, 'window');
  observe(reopened);
  await fileTreeItemByName(reopened, basename(dirname(dirname(physicalPath)))).click();
  await fileTreeItemByName(reopened, basename(dirname(physicalPath))).click();
  await fileTreeItemByName(reopened, basename(physicalPath)).dblclick();
  const metadata = reopened.getByTestId('primer-toolbar-metadata');
  if ((await metadata.getAttribute('aria-pressed')) === 'false') await metadata.click();
  await expect(reopened.getByRole('button', { name: 'Edit Name', exact: true })).toHaveText(
    'Case directory oligo'
  );
  const registry = await readLimsEntityProjectionById(reopenedApp, primer.resourceId).then((rows) =>
    rows.map(({ id, name }) => ({ id, name }))
  );
  expect(registry).toEqual([{ id: primer.resourceId, name: 'Case directory oligo' }]);
  const after = await readScientific(() =>
    reopened.evaluate((input) => window.electronAPI.scientificObjects.list(input), {
      workspaceRoot: workspace.dir,
      request: { workspace: identity },
    })
  );
  expect(after.head).toBe(current.head);
  expect(after.entries).toEqual(current.entries);

  await fileTreeItemByName(reopened, basename(physicalPath)).click({ button: 'right' });
  await reopened.getByRole('menuitem', { name: 'Rename', exact: true }).click();
  await reopened.getByTestId('file-tree-rename-input').fill('renamed-case-directory');
  await reopened.getByTestId('file-tree-rename-input').press('Enter');
  const renamedPath = join(dirname(physicalPath), 'renamed-case-directory.primer.json');

  const renamedRelativePath = relative(workspace.dir, renamedPath).split(sep).join('/');
  await expect.poll(() => existsSync(renamedPath) && !existsSync(physicalPath)).toBe(true);
  const moved = await readScientific(() =>
    reopened.evaluate((input) => window.electronAPI.scientificObjects.list(input), {
      workspaceRoot: workspace.dir,
      request: { workspace: identity },
    })
  );
  expect(moved.entries.find((entry) => entry.resourceId === primer.resourceId)?.path).toBe(
    renamedRelativePath
  );
  expect(JSON.parse(readFileSync(renamedPath, 'utf8'))).toMatchObject({
    id: primer.resourceId,
    file: { workspaceRelativePath: renamedRelativePath },
  });
  if ((await metadata.getAttribute('aria-pressed')) === 'false') await metadata.click();
  await reopened.getByRole('button', { name: 'Edit Name', exact: true }).click();
  await reopened
    .getByRole('textbox', { name: 'Name', exact: true })
    .fill('Renamed case directory oligo');
  await reopened.getByTestId('sequence-metadata-save').click();
  await expect
    .poll(async () => {
      try {
        const state = await reopened.evaluate(
          (input) => window.electronAPI.scientificObjects.list(input),
          { workspaceRoot: workspace.dir, request: { workspace: identity } }
        );
        return state.entries.find((entry) => entry.resourceId === primer.resourceId)?.document.name;
      } catch (error) {
        if (isReadBusy(error)) return null;
        throw error;
      }
    })
    .toBe('Renamed case directory oligo');
  const historical = await readScientific(() =>
    reopened.evaluate((input) => window.electronAPI.scientificObjects.read(input), {
      workspaceRoot: workspace.dir,
      request: {
        workspace: identity,
        resourceId: primer.resourceId,
        revisionId: primer.revisionId,
      },
    })
  );
  expect(historical?.representation?.text).toBe(bytes);
  await fileTreeItemByName(reopened, basename(renamedPath)).click({ button: 'right' });
  await reopened.getByRole('menuitem', { name: 'Duplicate', exact: true }).click();
  const copiedPath = join(dirname(renamedPath), 'renamed-case-directory copy.primer.json');
  await expect.poll(() => existsSync(copiedPath)).toBe(true);
  const copiedBytes = readFileSync(copiedPath, 'utf8');
  const copied = JSON.parse(copiedBytes);
  expect(copied.id).not.toBe(primer.resourceId);
  expect(copied.registry.entityId).toBe(copied.id);
  expect(copied.catalogNumber).not.toBe(
    JSON.parse(readFileSync(renamedPath, 'utf8')).catalogNumber
  );
  expect(copied.copySource.resourceId).toBe(primer.resourceId);
  await openLimsRegistry(reopened);
  await expandLimsRegistry(reopened);
  await reopened.getByTestId('lims-registry-search').fill('Renamed case directory oligo');
  await registryRow(reopened, primer.resourceId).click();
  await reopened.getByTestId('lims-registry-preview-undo').click();
  await expect
    .poll(() => JSON.parse(readFileSync(renamedPath, 'utf8')).name)
    .toBe('Case directory oligo');
  await reopened.getByTestId('lims-registry-search').fill('Case directory oligo');
  await registryRow(reopened, primer.resourceId).click();
  const restoredBytes = readFileSync(renamedPath, 'utf8');
  await reopened.getByTestId('lims-registry-preview-archive').click();
  await expect.poll(() => existsSync(renamedPath)).toBe(false);
  await setRegistryArchived(reopened, true);
  await expect(registryRow(reopened, primer.resourceId)).toHaveAttribute('data-archived', 'true');
  await registryRow(reopened, primer.resourceId).click();
  await reopened.getByTestId('lims-registry-preview-restore').click();
  await expect.poll(() => existsSync(renamedPath)).toBe(true);
  expect(readFileSync(renamedPath, 'utf8')).toBe(restoredBytes);
  expect(readFileSync(copiedPath, 'utf8')).toBe(copiedBytes);
  const restored = await readScientific(() =>
    reopened.evaluate((input) => window.electronAPI.scientificObjects.list(input), {
      workspaceRoot: workspace.dir,
      request: { workspace: identity },
    })
  );
  const restarted = await relaunchElectron();
  observe(restarted);
  const recovered = await readScientific(() =>
    restarted.evaluate((input) => window.electronAPI.scientificObjects.list(input), {
      workspaceRoot: workspace.dir,
      request: { workspace: identity },
    })
  );
  expect(recovered).toEqual(restored);
  expect(readFileSync(renamedPath, 'utf8')).toBe(restoredBytes);
  expect(errors).toEqual([]);
});
