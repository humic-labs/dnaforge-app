// @electron-lane linux
import { waitForScientificSequenceIdentity } from './helpers/scientific-sequence-identity';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { basename, join } from 'node:path';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { parseWorkspaceIdentity } from '../../packages/core/domain-services/src/scientific-documents';
import { workspaceScopeKey } from '../../apps/desktop/src/shared/workspace-scoped-identity';
import {
  parseSequencePackageDocument,
  SEQUENCE_PACKAGE_FORMAT_VERSION,
} from '../../apps/desktop/src/db/sequence-package';
import { scientificIdentityPath } from '../../packages/core/scientific-objects/src/workspace';
import { expect, fileTreeItemByName } from './electron-fixtures';
import { standaloneGenBankTest as test } from './fixtures/standalone-genbank';
import { getApiUrl } from './helpers/accepted-assembly-mcp';

const agentIdentity = 'e2e3243-scientific-sequence-import';
const capabilities = 'create-entity,modify-tabs,read-workspace,read-sequences';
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

async function callImport(page: Page, args: Record<string, unknown>) {
  const api = await getApiUrl(page);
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
    'Content-Type': 'application/json',
    'X-DNAForge-Agent-Identity': agentIdentity,
    'X-DNAForge-Agent-Capabilities': capabilities,
  };
  const response = await page.evaluate(
    async ({ api, headers, args }) => {
      const response = await fetch(`${api}/mcp/call`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name: 'import_sequence', arguments: args }),
      });
      return { status: response.status, body: await response.json() };
    },
    { api, headers, args }
  );
  const { body } = response;
  if (response.status !== 202) {
    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(body.ok, JSON.stringify(body)).toBe(body.status === 'completed');
    return body;
  }

  expect(body).toMatchObject({ ok: true, jobId: expect.any(String), toolName: 'import_sequence' });
  expect(['queued', 'running']).toContain(body.status);
  let snapshot = body;
  await expect
    .poll(async () => {
      const status = await page.evaluate(
        async ({ api, headers, jobId }) => {
          const response = await fetch(`${api}/mcp/jobs/${encodeURIComponent(jobId)}`, { headers });
          return { status: response.status, body: await response.json() };
        },
        { api, headers, jobId: body.jobId }
      );
      snapshot = status.body;
      expect(status.status, JSON.stringify(snapshot)).toBe(200);
      expect(snapshot).toMatchObject({ ok: true, jobId: body.jobId, toolName: 'import_sequence' });
      return snapshot.status;
    })
    .toMatch(/^(?:completed|failed|canceled)$/u);
  return snapshot;
}

async function enrollProject(
  page: Page,
  workspace: { dir: string; gbFile: string },
  operationId: string
) {
  const owner = await waitForScientificSequenceIdentity(page, workspace.dir, workspace.gbFile);
  const identity = parseWorkspaceIdentity(workspaceScopeKey(owner.repo_uuid, owner.id));
  const source = readFileSync(workspace.gbFile, 'utf8');
  const enrolled = await page.evaluate(
    (input) => window.electronAPI.scientificObjects.submit(input),
    {
      workspaceRoot: workspace.dir,
      request: {
        workspace: identity,
        operationId,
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
  return { owner, identity, source, enrolled };
}

test('the real import_sequence tool accepts a filled package and opens its accepted bytes after restart', async ({
  page,
  workspace,
  relaunchElectron,
}) => {
  const errors: string[] = [];
  const observe = (window: typeof page) => {
    window.on('pageerror', (error) => errors.push(error.message));
    window.on('console', (message) => {
      if (
        message.type() === 'error' &&
        /scientific|sequence.*import|reconcile/iu.test(message.text())
      )
        errors.push(message.text());
    });
  };
  observe(page);
  const owner = await waitForScientificSequenceIdentity(page, workspace.dir, workspace.gbFile);
  const identity = parseWorkspaceIdentity(workspaceScopeKey(owner.repo_uuid, owner.id));
  const source = readFileSync(workspace.gbFile, 'utf8');
  const enrolled = await page.evaluate(
    (input) => window.electronAPI.scientificObjects.submit(input),
    {
      workspaceRoot: workspace.dir,
      request: {
        workspace: identity,
        operationId: 'enroll-sequence-import',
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
  const name = 'Heat-recovery-vector';
  const body = await callImport(page, {
    sourcePath: basename(workspace.gbFile),
    name,
    open: true,
    copyWithinProject: true,
  });
  expect(body, JSON.stringify(body)).toMatchObject({
    ok: true,
    status: 'completed',
    result: { ok: true, result: { imported: true, opened: true } },
  });
  const id: string = body.result.result.documentId;
  const root = join(workspace.dir, 'imports', name);
  const metadataText = readFileSync(join(root, '.forge', 'plasmid.json'), 'utf8');
  const metadata = parseSequencePackageDocument(metadataText);
  const product = join(root, metadata.product.file);
  expect(metadata).toMatchObject({ formatVersion: SEQUENCE_PACKAGE_FORMAT_VERSION, id, name });
  expect(readFileSync(product, 'utf8')).toBe(source);
  const current = await page.evaluate((input) => window.electronAPI.scientificObjects.list(input), {
    workspaceRoot: workspace.dir,
    request: { workspace: identity },
  });
  expect(current.head).not.toBe(enrolled.currentHead);
  const accepted = current.entries.find((entry) => entry.resourceId === id);
  expect(accepted).toMatchObject({
    path: `imports/${name}/${metadata.product.file}`,
    document: { kind: 'sequence', bases: parseGenBankFull(source).sequence },
  });
  const exact = await page.evaluate((input) => window.electronAPI.scientificObjects.read(input), {
    workspaceRoot: workspace.dir,
    request: { workspace: identity, resourceId: id },
  });
  expect(exact?.representation?.text).toBe(source);
  expect(workspace.git(`show HEAD:${scientificIdentityPath}`)).toContain(id);
  expect(workspace.git(`show 'HEAD:imports/${name}/.forge/plasmid.json'`)).toBe(
    metadataText.trimEnd()
  );
  expect(workspace.git('status --porcelain')).toBe('');
  await expect
    .poll(() =>
      page.evaluate((id) => window.__test!.getSequenceStore().sequences[id]?.sequence, id)
    )
    .toBe(parseGenBankFull(source).sequence);

  await page.getByRole('button', { name: `Close ${name}`, exact: true }).click();
  writeFileSync(product, 'external working bytes must remain intact\n');
  const reopened = await relaunchElectron();
  observe(reopened);
  expect(
    await reopened.evaluate((id) => window.__test!.getSequenceStore().sequences[id], id)
  ).toBeUndefined();
  await fileTreeItemByName(reopened, 'imports').click();
  await fileTreeItemByName(reopened, name).dblclick();
  await expect
    .poll(() =>
      reopened.evaluate((id) => window.__test!.getSequenceStore().sequences[id]?.sequence, id)
    )
    .toBe(parseGenBankFull(source).sequence);
  expect(readFileSync(product, 'utf8')).toBe('external working bytes must remain intact\n');
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(source);
  expect(errors).toEqual([]);
});

test('a real blocked import returns a durable receipt and finishes the same accepted version after restart', async ({
  page,
  workspace,
  relaunchElectron,
}) => {
  const { identity, source } = await enrollProject(
    page,
    workspace,
    'enroll-blocked-sequence-import'
  );
  const destination = join(workspace.dir, 'imports');
  mkdirSync(destination);
  chmodSync(destination, 0o555);
  const name = 'Blocked-vector';
  const args = {
    sourcePath: basename(workspace.gbFile),
    name,
    open: false,
    copyWithinProject: true,
  };
  try {
    const pending = await callImport(page, args);
    expect(pending, JSON.stringify(pending)).toMatchObject({
      status: 'failed',
      error: {
        code: 'IMPORT_PUBLICATION_PENDING',
        retriable: true,
        details: { stateChanged: true },
      },
    });
    const { accepted, acceptedImport } = pending.error.details;
    expect(acceptedImport).toMatchObject({ resourceId: accepted.resourceId });
    const before = await page.evaluate(
      (input) => window.electronAPI.scientificObjects.list(input),
      { workspaceRoot: workspace.dir, request: { workspace: identity } }
    );
    const revision = before.entries.find((entry) => entry.resourceId === accepted.resourceId);
    expect(before.head).toBe(accepted.workspaceVersionId);
    expect(revision?.revisionId).toBe(accepted.resourceRevisionId);
    expect(existsSync(join(destination, name, `${name}.gb`))).toBe(false);
    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(source);
    chmodSync(destination, 0o755);
    const reopened = await relaunchElectron();
    const completed = await callImport(reopened, { ...args, acceptedImport });
    expect(completed, JSON.stringify(completed)).toMatchObject({
      ok: true,
      status: 'completed',
      result: {
        ok: true,
        result: { documentId: accepted.resourceId, imported: true, opened: false },
      },
    });
    const after = await reopened.evaluate(
      (input) => window.electronAPI.scientificObjects.list(input),
      { workspaceRoot: workspace.dir, request: { workspace: identity } }
    );
    expect(after.head).toBe(before.head);
    expect(
      after.entries.find((entry) => entry.resourceId === accepted.resourceId)?.revisionId
    ).toBe(revision?.revisionId);
    expect(after.entries.filter((entry) => entry.document.kind === 'sequence')).toHaveLength(2);
    expect(readFileSync(join(destination, name, `${name}.gb`), 'utf8')).toBe(source);
    const metadata = parseSequencePackageDocument(
      readFileSync(join(destination, name, '.forge', 'plasmid.json'), 'utf8')
    );
    expect(metadata.id).toBe(accepted.resourceId);
    expect(workspace.git(`show HEAD:${scientificIdentityPath}`)).toContain(accepted.resourceId);
    expect(workspace.git('status --porcelain')).toBe('');
    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(source);
  } finally {
    chmodSync(destination, 0o755);
  }
});
