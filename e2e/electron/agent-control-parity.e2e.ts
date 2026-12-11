// @electron-lane linux

import { createMcpTestClient } from './helpers/mcp-client-lifecycle';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import {
  notebookPayloadPathsFromMarkdown,
  parseNotebookMarkdown,
} from '../../apps/desktop/src/db/notebook-markdown-codec';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { scoreAgentControlScenario } from '../../apps/desktop/scripts/lib/agent-control-scorer.cjs';
import { test, expect } from './electron-fixtures';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { sequenceFixtureTreeItem } from './helpers/workspace-file-tree-readiness';
import { listAllTools } from './helpers/mcp-tool-list';

if (
  process.platform === 'linux' &&
  process.env.CI &&
  process.env.DNAFORGE_FOREGROUND_WINDOW === '1'
)
  process.env.WAYPOINT_PACKAGED_E2E_SHOW_WINDOW = '1';

test.use({ sidecarOwnership: 'electron' });

function readSavedAlignmentHistory(productPath: string): string {
  const packageRoot = dirname(productPath);
  const marker = JSON.parse(readFileSync(join(packageRoot, '.forge', 'plasmid.json'), 'utf8')) as {
    members?: Array<{ role?: string; path?: string }>;
  };
  const current = marker.members?.find((member) => member.role === 'alignment');
  if (!current?.path) throw new Error(`No saved alignment history in ${packageRoot}`);
  return readFileSync(join(packageRoot, current.path), 'utf8');
}
if (
  process.env.DNAFORGE_PROJECT_AUTHORITY_VISUAL_PHASE ||
  process.env.DISPATCH_GREP === 'E2E-4162 captures genuine project name before and after'
) {
  createRequire(__filename)(
    './helpers/project-authority-visual-capture'
  ).registerProjectAuthorityVisualCapture();
}

test('an agent creates, renames, closes, archives, restores and reopens a native project', async ({
  page,
  electronApp,
}) => {
  test.setTimeout(180_000);
  const rendererErrors: string[] = [];
  page.on('pageerror', (error) => rendererErrors.push(error.message));
  async function call(
    operation: Record<string, unknown>,
    allowFailure = false,
    toolName = 'workspace_projects'
  ) {
    await expect
      .poll(
        () =>
          electronApp.evaluate(
            () =>
              (
                globalThis as unknown as {
                  __waypointTest: { getSidecarSessionState(): { state: string } };
                }
              ).__waypointTest.getSidecarSessionState().state
          ),
        { timeout: 45_000 }
      )
      .toBe('ready');

    const client = createMcpTestClient({ name: 'e2e3215-project-proof', version: '1.0.0' });
    await client.connect(await createElectronMcpStdioTransport(page));
    try {
      const response = await client.callTool({
        name: toolName,
        arguments: { operation },
      });
      if (allowFailure) return response;
      expect(response.isError, JSON.stringify(response)).not.toBe(true);
      const content = response.structuredContent as {
        ok: boolean;
        result: Record<string, unknown>;
      };
      expect(content, JSON.stringify(response)).toMatchObject({ ok: true });
      return content.result;
    } finally {
      await client.close();
    }
  }
  type Project = {
    projectId: string;
    name: string;
    path: string;
    revision: string;
    state: string;
    mounted: boolean;
  };
  const projects = async () => (await call({ kind: 'list' })).projects as Project[];
  await call({ kind: 'create', name: 'Agent project proof' });
  await expect(
    page.getByRole('treeitem', { name: 'Agent project proof', exact: true })
  ).toBeVisible();
  let created = (await projects()).find((project) => project.name === 'Agent project proof')!;
  expect(created).toMatchObject({ state: 'active', mounted: true });
  expect(existsSync(join(created.path, '.git'))).toBe(true);
  await test.info().attach('project-created-by-agent', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  const originalIdentity = created.projectId;
  const originalPath = created.path;
  const markerPath = join(created.path, '.dnaforge-workspace.json');
  const markerBefore = readFileSync(markerPath, 'utf8');
  const gitConfigPath = join(created.path, '.git', 'config');
  const gitConfigBefore = readFileSync(gitConfigPath, 'utf8');
  const alias = join(dirname(created.path), 'repo-alias');
  symlinkSync(created.path, alias, 'dir');
  for (const path of [created.path, alias]) {
    expect(
      await page.evaluate(
        (path) =>
          window.__test!.openProjectSourceForTest(
            { kind: 'local-folder', path },
            { inPlace: true, makeCurrent: true, telemetrySource: 'e2e' }
          ),
        path
      )
    ).toBe(true);
    await expect(
      page.getByRole('treeitem', { name: 'Agent project proof', exact: true })
    ).toBeVisible();
    expect((await projects()).find((project) => project.path === originalPath)).toMatchObject({
      projectId: originalIdentity,
      name: 'Agent project proof',
      mounted: true,
    });
  }
  const contentFolder = join(created.path, 'Experiments');
  await call({ kind: 'create-folder', path: contentFolder }, false, 'workspace_files');
  expect(existsSync(contentFolder)).toBe(true);
  const managedStore = dirname(dirname(created.path));
  const forged = join(managedStore, randomUUID(), 'repo');
  const renamedRoot = join(dirname(created.path), 'renamed-repo');
  const genericRefusals = await page.evaluate(
    async ({ root, markerPath, gitConfigPath, alias, forged, renamedRoot }) => {
      const operations = [
        {
          kind: 'create-project-folder',
          run: () => window.electronAPI.fs.mkdir(forged, { recursive: true }),
        },
        { kind: 'rename-project-root', run: () => window.electronAPI.fs.rename(root, renamedRoot) },
        {
          kind: 'replace-project-marker',
          run: () => window.electronAPI.fs.writeTextFile(markerPath, 'forged identity'),
        },
        {
          kind: 'replace-project-git',
          run: () => window.electronAPI.fs.writeTextFile(gitConfigPath, 'forged identity'),
        },
        {
          kind: 'replace-project-marker-through-alias',
          run: () =>
            window.electronAPI.fs.writeTextFile(
              `${alias}/.dnaforge-workspace.json`,
              'forged identity'
            ),
        },
      ];
      const receipts = [];
      for (const operation of operations) {
        try {
          await operation.run();
          receipts.push({ operation: operation.kind, status: 'accepted', message: '' });
        } catch (error) {
          receipts.push({ operation: operation.kind, status: 'refused', message: String(error) });
        }
      }
      return receipts;
    },
    { root: created.path, markerPath, gitConfigPath, alias, forged, renamedRoot }
  );
  for (const refusal of genericRefusals)
    expect(refusal).toMatchObject({
      status: 'refused',
      message: expect.stringContaining('PROJECT_FILESYSTEM_AUTHORITY_REQUIRED'),
    });
  expect(existsSync(forged)).toBe(false);
  expect(existsSync(renamedRoot)).toBe(false);
  expect(readFileSync(markerPath, 'utf8')).toBe(markerBefore);
  expect(readFileSync(gitConfigPath, 'utf8')).toBe(gitConfigBefore);
  mkdirSync(forged, { recursive: true });
  const forgedUuid = dirname(forged).split(/[\\/]/).pop()!;
  mkdirSync(join(forged, '.git'));
  writeFileSync(
    join(forged, '.dnaforge-workspace.json'),
    JSON.stringify({ schema: 1, workspaceUuid: forgedUuid, originPath: null, importedAt: 1 })
  );
  const forgedAlias = join(dirname(forged), 'alias');
  symlinkSync(forged, forgedAlias, 'dir');
  const beforeInvalidAdmission = await projects();
  const invalidAdmission = await page.evaluate(
    async (paths) => {
      const receipts = [];
      for (const path of paths) {
        try {
          await window.electronAPI.workspace.resolveProjectRoot({ path });
          receipts.push({ path, status: 'accepted', message: '' });
        } catch (error) {
          receipts.push({ path, status: 'refused', message: String(error) });
        }
      }
      return receipts;
    },
    [managedStore, dirname(created.path), forged, forgedAlias, contentFolder]
  );
  for (const refusal of invalidAdmission)
    expect(refusal).toMatchObject({
      status: 'refused',
      message: expect.stringContaining('PROJECT_ROOT_INVALID'),
    });
  expect(await projects()).toEqual(beforeInvalidAdmission);
  await test.info().attach('project-filesystem-authority', {
    body: JSON.stringify({
      projectId: originalIdentity,
      rootPath: originalPath,
      forgedUuid,
      genericRefusals,
      invalidAdmission,
      markerPreserved: readFileSync(markerPath, 'utf8') === markerBefore,
      gitConfigPreserved: readFileSync(gitConfigPath, 'utf8') === gitConfigBefore,
    }),
    contentType: 'application/json',
  });
  created = (await projects()).find((project) => project.projectId === originalIdentity)!;
  const initialRevision = created.revision;
  await call({
    kind: 'rename',
    projectId: created.projectId,
    expectedRevision: created.revision,
    name: 'Reviewed agent project',
  });
  await expect(
    page.getByRole('treeitem', { name: 'Reviewed agent project', exact: true })
  ).toBeVisible();
  const stale = await call(
    {
      kind: 'rename',
      projectId: created.projectId,
      expectedRevision: initialRevision,
      name: 'Overwritten project',
    },
    true
  );
  expect(stale.isError).toBe(true);
  const inspect = async () =>
    (await projects()).find((project) => project.projectId === created.projectId)!;
  for (const kind of ['close', 'archive', 'restore', 'open'] as const) {
    created = await inspect();
    await call({
      kind,
      projectId: created.projectId,
      expectedRevision: kind === 'open' ? undefined : created.revision,
    });
    if (kind === 'archive')
      expect(await inspect()).toMatchObject({ state: 'archived', mounted: false });
    if (kind === 'restore')
      expect(await inspect()).toMatchObject({ state: 'active', mounted: false });
  }
  await expect(
    page.getByRole('treeitem', { name: 'Reviewed agent project', exact: true })
  ).toBeVisible();
  expect(await inspect()).toMatchObject({
    name: 'Reviewed agent project',
    mounted: true,
    state: 'active',
  });
  expect(rendererErrors).toEqual([]);
  await test.info().attach('project-restored-with-authoritative-name', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
});

test('an agent edits the human draft and saves a reopenable sequence with native history', async ({
  page,
  workspace,
  electronApp,
}) => {
  test.setTimeout(150_000);
  await expect
    .poll(
      () =>
        electronApp.evaluate(
          () =>
            (
              globalThis as unknown as {
                __waypointTest: { getSidecarSessionState(): { state: string } };
              }
            ).__waypointTest.getSidecarSessionState().state
        ),
      { timeout: 45_000 }
    )
    .toBe('ready');
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await sequenceFixtureTreeItem(page, workspace.dir, workspace.gbFile).dblclick();
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
  const documentId = await page.evaluate(
    () => window.__test!.getLoadedSequences().activeDocumentId
  );
  if (!documentId) throw new Error('Fixture sequence identity missing');
  const originalDisk = readFileSync(workspace.gbFile, 'utf8');
  const originalHead = execFileSync('git', ['rev-parse', 'HEAD'], {
    cwd: workspace.dir,
    encoding: 'utf8',
  }).trim();
  const client = createMcpTestClient({ name: 'e2e3215-parity-proof', version: '1.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  async function call(operation: Record<string, unknown>, previous?: Record<string, unknown>) {
    const input = previous
      ? (previous.nextMutationInput as { documentId: string; expectedVersion: number })
      : { documentId };
    if (previous) expect(input).toEqual({ documentId, expectedVersion: previous.version });
    const response = await client.callTool({
      name: 'sequence_document',
      arguments: { ...input, operation },
    });
    expect(response.isError, JSON.stringify(response)).not.toBe(true);
    const content = response.structuredContent as { ok: boolean; result: Record<string, unknown> };
    expect(content, JSON.stringify(response)).toMatchObject({ ok: true });
    return content.result;
  }
  try {
    const canvasInspection = await client.callTool({
      name: 'app_views',
      arguments: { operation: { kind: 'inspect' } },
    });
    expect(canvasInspection.isError, JSON.stringify(canvasInspection)).not.toBe(true);
    expect(canvasInspection.structuredContent).toMatchObject({
      ok: true,
      result: { panels: expect.any(Array) },
    });
    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(originalDisk);
    expect(
      execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workspace.dir, encoding: 'utf8' }).trim()
    ).toBe(originalHead);
    expect((await listAllTools(client)).tools.map((tool) => tool.name)).toContain(
      'sequence_document'
    );
    await page
      .locator('[role="tab"][data-tab-id]')
      .filter({ hasText: /pUC19/ })
      .locator('button')
      .click();
    await expect(page.getByTestId('sequence-viewer-container')).toHaveCount(0);
    const listing = await client.callTool({
      name: 'list_files',
      arguments: { project: workspace.dir, nameQuery: 'pUC19' },
    });
    expect(listing.isError, JSON.stringify(listing)).not.toBe(true);
    const listed = listing.structuredContent as {
      ok: boolean;
      result: {
        entries: Array<{
          documentId?: string;
          nextOpenInput: { type: 'sequence'; entityId: string };
          nextInspectionInput: { documentId: string; operation: { kind: 'inspect' } };
        }>;
      };
    };
    expect(listed.ok).toBe(true);
    const targets = listed.result.entries.filter((entry) => entry.documentId === documentId);
    expect(targets).toHaveLength(1);
    const target = targets[0];
    expect(target.nextOpenInput).toEqual({ type: 'sequence', entityId: documentId });
    expect(target.nextInspectionInput).toEqual({ documentId, operation: { kind: 'inspect' } });
    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(originalDisk);
    const opened = await client.callTool({
      name: 'open_tab',
      arguments: target.nextOpenInput,
    });
    expect(opened.isError, JSON.stringify(opened)).not.toBe(true);
    expect(opened.structuredContent, JSON.stringify(opened)).toMatchObject({ ok: true });
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
    await expect(page.getByRole('tab').filter({ hasText: /pUC19/ })).toHaveCount(1);
    await expect
      .poll(() =>
        page.evaluate((id) => Boolean(window.__test!.getSequenceStore().sequences[id]), documentId)
      )
      .toBe(true);
    const inspection = await client.callTool({
      name: 'sequence_document',
      arguments: target.nextInspectionInput,
    });
    expect(inspection.isError, JSON.stringify(inspection)).not.toBe(true);
    const inspectionEnvelope = inspection.structuredContent as {
      ok: boolean;
      result: Record<string, unknown>;
    };
    expect(inspectionEnvelope.ok).toBe(true);
    const initial = inspectionEnvelope.result;
    expect(initial).toMatchObject({ documentId, dirty: false, readOnly: false });
    const inserted = await call(
      { kind: 'replace-bases', start: 0, end: 0, bases: 'TTAACC', expectedBases: '' },
      initial
    );
    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(originalDisk);
    const unversioned = await client.callTool({
      name: 'sequence_document',
      arguments: { documentId, operation: { kind: 'save' } },
    });
    expect(unversioned.isError).toBe(true);
    expect(JSON.stringify(unversioned)).toContain('STALE_SEQUENCE');
    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(originalDisk);
    const annotated = await call(
      {
        kind: 'add-annotation',
        annotation: { name: 'Agent parity', type: 'misc_feature', start: 1, end: 6, direction: 1 },
      },
      inserted
    );
    expect(annotated).toMatchObject({ dirty: true });
    const stale = await client.callTool({
      name: 'sequence_document',
      arguments: { documentId, expectedVersion: initial.version, operation: { kind: 'discard' } },
    });
    expect(stale.isError).toBe(true);
    expect(JSON.stringify(stale)).toContain('STALE_SEQUENCE');
    expect(
      await page.evaluate(
        (id) => window.__test!.getSequenceStore().sequences[id].sequence.slice(0, 6),
        documentId
      )
    ).toBe('TTAACC');
    const saved = await call(
      { kind: 'save', message: 'E2E-3215 agent sequence edit proof' },
      annotated
    );
    expect(saved).toMatchObject({
      saved: true,
      dirty: false,
      history: expect.objectContaining({ status: 'committed' }),
    });
    expect(saved.nextMutationInput).toEqual({ documentId, expectedVersion: saved.version });
    const disk = readFileSync(workspace.gbFile, 'utf8');
    expect(disk).not.toBe(originalDisk);
    expect(disk).toContain('Agent parity');
    expect(
      execFileSync('git', ['rev-parse', 'HEAD'], { cwd: workspace.dir, encoding: 'utf8' }).trim()
    ).not.toBe(originalHead);
    await page
      .locator('[role="tab"][data-tab-id]')
      .filter({ hasText: /pUC19/ })
      .locator('button')
      .click();
    await expect(page.getByTestId('sequence-viewer-container')).toHaveCount(0);
    await sequenceFixtureTreeItem(page, workspace.dir, workspace.gbFile).dblclick();
    const reopenObservation = await page.evaluate((id) => {
      const store = window.__test!.getSequenceStore();
      return {
        loaded: window.__test!.getLoadedSequences(),
        sequence: store.sequences[id],
        testApiKeys: Object.keys(window.__test!),
        tabs: [...document.querySelectorAll('[role="tab"][data-tab-id]')].map((tab) => ({
          id: tab.getAttribute('data-tab-id'),
          label: tab.textContent,
        })),
      };
    }, documentId);
    await test.info().attach('sequence-reopen-immediate-state', {
      body: JSON.stringify(reopenObservation),
      contentType: 'application/json',
    });
    await expect(page.getByTestId('sequence-viewer-container'))
      .toBeVisible()
      .catch(async (error: unknown) => {
        await test.info().attach('sequence-reopen-failure-state', {
          body: JSON.stringify({
            canvas: await client.callTool({
              name: 'app_views',
              arguments: { operation: { kind: 'inspect' } },
            }),
            loaded: await page.evaluate(() => window.__test!.getLoadedSequences()),
            errors,
          }),
          contentType: 'application/json',
        });
        throw error;
      });
    expect(await page.evaluate(() => window.__test!.getLoadedSequences().activeDocumentId)).toBe(
      documentId
    );
    const reopened = await call({ kind: 'inspect' });
    expect(reopened).toMatchObject({
      dirty: false,
      bases: { text: expect.stringMatching(/^TTAACC/) },
      annotations: expect.arrayContaining([
        expect.objectContaining({ name: 'Agent parity', start: 1, end: 6, direction: 1 }),
      ]),
    });
    const diskSequence = parseGenBankFull(disk);
    const annotation = diskSequence.annotations?.find((item) => item.name === 'Agent parity');
    expect(annotation).toMatchObject({ direction: 1 });
    expect(
      scoreAgentControlScenario('sequence-edit-save-reopen', {
        prefix: (reopened.bases as { text: string }).text.slice(0, 6),
        diskPrefix: diskSequence.sequence.slice(0, 6),
        annotation: annotation && {
          name: annotation.name,
          start: annotation.start,
          end: annotation.end,
        },
        dirty: reopened.dirty,
        saved: saved.saved,
        sameDocument: reopened.documentId === documentId,
        historyChanged:
          execFileSync('git', ['rev-parse', 'HEAD'], {
            cwd: workspace.dir,
            encoding: 'utf8',
          }).trim() !== originalHead,
      })
    ).toMatchObject({ passed: true, failures: [] });
    expect(errors).toEqual([]);
  } finally {
    await client.close();
  }
});

test('an agent curates native alignment history with revision conflicts and durable readback', async ({
  page,
  workspace,
  electronApp,
}) => {
  test.setTimeout(150_000);
  await expect
    .poll(
      () =>
        electronApp.evaluate(
          () =>
            (
              globalThis as unknown as {
                __waypointTest: { getSidecarSessionState(): { state: string } };
              }
            ).__waypointTest.getSidecarSessionState().state
        ),
      { timeout: 45_000 }
    )
    .toBe('ready');
  await sequenceFixtureTreeItem(page, workspace.dir, workspace.gbFile).dblclick();
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
  const documentId = await page.evaluate(
    () => window.__test!.getLoadedSequences().activeDocumentId
  );
  const client = createMcpTestClient({ name: 'e2e3215-alignment-proof', version: '1.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  async function call(operation: Record<string, unknown>, expectedRevision?: unknown) {
    const response = await client.callTool({
      name: 'alignment_session',
      arguments: { documentId, operation, expectedRevision },
    });
    expect(response.isError, JSON.stringify(response)).not.toBe(true);
    const content = response.structuredContent as { ok: boolean; result: Record<string, unknown> };
    expect(content, JSON.stringify(response)).toMatchObject({ ok: true });
    return content.result;
  }
  try {
    const initial = await call({ kind: 'inspect' });
    let current = await call(
      { kind: 'create', name: 'Agent verification', mode: 'one-per-clone' },
      initial.revision
    );
    const sessionId = current.sessionId;
    current = await call(
      { kind: 'rename-session', sessionId, name: 'Reviewed verification' },
      current.revision
    );
    current = await call({ kind: 'archive-session', sessionId, archived: true }, current.revision);
    current = await call({ kind: 'archive-session', sessionId, archived: false }, current.revision);
    const live = await call({ kind: 'inspect', sessionId });
    const liveSession = (
      live.sessions as Array<{ id: unknown; name: string; archived: boolean }>
    )[0];
    await expect
      .poll(() => {
        try {
          const saved = JSON.parse(readSavedAlignmentHistory(workspace.gbFile)) as {
            sessions: Array<{ id: unknown; name: string; archived?: boolean }>;
          };
          const session = saved.sessions.find((item) => item.id === sessionId);
          return session
            ? { id: session.id, name: session.name, archived: Boolean(session.archived) }
            : null;
        } catch {
          return null;
        }
      })
      .toEqual({ id: liveSession.id, name: liveSession.name, archived: liveSession.archived });
    const beforeStale = readSavedAlignmentHistory(workspace.gbFile);
    const stale = await client.callTool({
      name: 'alignment_session',
      arguments: {
        documentId,
        expectedRevision: initial.revision,
        operation: { kind: 'remove-session', sessionId },
      },
    });
    expect(stale.isError).toBe(true);
    expect(JSON.stringify(stale)).toContain('STALE_ALIGNMENT');
    expect(readSavedAlignmentHistory(workspace.gbFile)).toBe(beforeStale);
    const disk = JSON.parse(beforeStale);
    const savedSession = disk.sessions.find((item: { id: unknown }) => item.id === sessionId);
    expect(
      scoreAgentControlScenario('alignment-session-lifecycle', {
        name: savedSession.name,
        archived: Boolean(savedSession.archived),
        diskMatchesLive:
          savedSession.id === liveSession.id &&
          savedSession.name === liveSession.name &&
          Boolean(savedSession.archived) === liveSession.archived,
        sameDocument: disk.reference.documentId === documentId,
        staleRejected:
          stale.isError === true && readSavedAlignmentHistory(workspace.gbFile) === beforeStale,
      })
    ).toMatchObject({ passed: true, failures: [] });
  } finally {
    await client.close();
  }
});

test('an agent creates, edits, archives and relocates a native Registry record without losing identity', async ({
  page,
  workspace,
  electronApp,
}) => {
  test.setTimeout(150_000);
  await expect
    .poll(
      () =>
        electronApp.evaluate(
          () =>
            (
              globalThis as unknown as {
                __waypointTest: { getSidecarSessionState(): { state: string } };
              }
            ).__waypointTest.getSidecarSessionState().state
        ),
      { timeout: 45_000 }
    )
    .toBe('ready');
  const client = createMcpTestClient({ name: 'e2e3215-registry-proof', version: '1.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  async function call(name: string, operation: Record<string, unknown>) {
    const response = await client.callTool({ name, arguments: { operation } });
    expect(response.isError, JSON.stringify(response)).not.toBe(true);
    const content = response.structuredContent as { ok: boolean; result: Record<string, unknown> };
    expect(content, JSON.stringify(response)).toMatchObject({ ok: true });
    return content.result;
  }
  const entityId = randomUUID();
  try {
    const created = await call('registry_records', {
      kind: 'create',
      entityId,
      entityKind: 'strain',
      name: 'Agent reagent',
      fields: { genotypeCanonical: 'test fixture', notes: 'Agent parity' },
    });
    let entity = created.entity as {
      id: string;
      eventSeq: number;
      name: string;
      tombstone: boolean;
    };
    expect(entity.id).toBe(entityId);
    const initialEventSeq = entity.eventSeq;
    const oldPath = created.relativePath as string;
    const edit = {
      kind: 'update',
      entityId,
      expectedEventSeq: entity.eventSeq,
      operationId: randomUUID(),
      name: 'Reviewed reagent',
    };
    entity = (await call('registry_records', edit)).entity as typeof entity;
    expect((await call('registry_records', edit)).entity).toEqual(entity);
    const beforeStale = readFileSync(join(workspace.dir, oldPath), 'utf8');
    const stale = await client.callTool({
      name: 'registry_records',
      arguments: {
        operation: {
          kind: 'update',
          entityId,
          expectedEventSeq: initialEventSeq,
          operationId: randomUUID(),
          name: 'Lost human work',
        },
      },
    });
    expect(stale.isError).toBe(true);
    expect(JSON.stringify(stale)).toContain('STALE_RECORD');
    expect(readFileSync(join(workspace.dir, oldPath), 'utf8')).toBe(beforeStale);
    entity = (
      await call('registry_records', {
        kind: 'archive',
        entityId,
        expectedEventSeq: entity.eventSeq,
        operationId: randomUUID(),
      })
    ).entity as typeof entity;
    expect(entity.tombstone).toBe(true);
    entity = (
      await call('registry_records', {
        kind: 'restore',
        entityId,
        expectedEventSeq: entity.eventSeq,
        operationId: randomUUID(),
      })
    ).entity as typeof entity;
    const durable = JSON.parse(readFileSync(join(workspace.dir, oldPath), 'utf8'));
    const history = await call('registry_records', { kind: 'history', entityId });
    expect(
      scoreAgentControlScenario('registry-record-lifecycle', {
        name: entity.name,
        diskMatchesRegistry: durable.id === entity.id && durable.name === entity.name,
        archived: entity.tombstone,
        staleRejected: stale.isError === true,
        historyRecorded: (history.total as number) >= 4,
      })
    ).toMatchObject({ passed: true, failures: [] });
    await call('workspace_files', { kind: 'create-folder', path: 'Reviewed records' });
    const initial = await call('workspace_files', { kind: 'inspect', path: oldPath });
    const newPath = `Reviewed records/${oldPath}`;
    const relocated = await call('workspace_files', {
      kind: 'relocate',
      path: oldPath,
      destination: newPath,
      expectedRevision: initial.revision,
    });
    const staleMove = await client.callTool({
      name: 'workspace_files',
      arguments: {
        operation: {
          kind: 'relocate',
          path: newPath,
          destination: oldPath,
          expectedRevision: initial.revision,
        },
      },
    });
    expect(staleMove.isError).toBe(true);
    expect(JSON.stringify(staleMove)).toContain('STALE_FILE');
    const reopenedResponse = await client.callTool({
      name: 'lims_open_entity',
      arguments: { entityId },
    });
    expect(reopenedResponse.isError, JSON.stringify(reopenedResponse)).not.toBe(true);
    await expect(page.getByRole('tab').filter({ hasText: 'Reviewed reagent' })).toBeVisible();
    const reopened = await call('registry_records', { kind: 'inspect', entityId });
    expect(JSON.parse(readFileSync(join(workspace.dir, newPath), 'utf8')).fields).toEqual(
      (reopened.entity as { fields: unknown }).fields
    );
    expect(
      scoreAgentControlScenario('workspace-relocate', {
        oldPathExists: existsSync(join(workspace.dir, oldPath)),
        newPathExists: existsSync(join(workspace.dir, newPath)),
        sameEntity:
          (reopened.entity as { id: string }).id === entityId &&
          JSON.parse(readFileSync(join(workspace.dir, newPath), 'utf8')).id === entityId,
        staleRejected: staleMove.isError === true,
        visibleAfterReopen: await page
          .getByRole('tab')
          .filter({ hasText: 'Reviewed reagent' })
          .isVisible(),
      })
    ).toMatchObject({ passed: true, failures: [] });
    expect(relocated.path).toBe(newPath);
  } finally {
    await client.close();
  }
});

test('an agent and a person edit the same native notebook, table and saved package', async ({
  page,
  workspace,
  electronApp,
}) => {
  test.setTimeout(150_000);
  await expect
    .poll(
      () =>
        electronApp.evaluate(
          () =>
            (
              globalThis as unknown as {
                __waypointTest: { getSidecarSessionState(): { state: string } };
              }
            ).__waypointTest.getSidecarSessionState().state
        ),
      { timeout: 45_000 }
    )
    .toBe('ready');
  const client = createMcpTestClient({ name: 'e2e3215-notebook-proof', version: '1.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  async function call(name: string, args: Record<string, unknown>) {
    const response = await client.callTool({ name, arguments: args });
    expect(response.isError, JSON.stringify(response)).not.toBe(true);
    const content = response.structuredContent as { ok: boolean; result: Record<string, unknown> };
    expect(content, JSON.stringify(response)).toMatchObject({ ok: true });
    return content.result;
  }
  try {
    const created = await call('notebook_document', {
      operation: { kind: 'create', title: 'Agent notebook' },
    });
    const pageId = created.pageId as string;
    expect(created).toMatchObject({ created: true, saved: true });
    expect(created.nextInspectionInput).toEqual({
      pageId,
      operation: { kind: 'inspect', limit: 1 },
    });
    const packageRoot = join(workspace.dir, 'Agent notebook');
    expect(existsSync(join(packageRoot, '.forge', 'notebook.json'))).toBe(true);
    await call('open_tab', { type: 'page', entityId: pageId, label: 'Agent notebook' });
    const editor = page.locator('.ProseMirror[contenteditable="true"]');
    await expect(editor).toBeVisible();
    await editor.fill('Human observations');
    const inspected = await call(
      'notebook_document',
      created.nextInspectionInput as Record<string, unknown>
    );
    expect(JSON.stringify(inspected.blocks)).toContain('Human observations');
    await call('notebook_document', {
      pageId,
      expectedRevision: inspected.revision,
      operation: {
        kind: 'splice-blocks',
        index: inspected.blockCount,
        deleteCount: 0,
        blocks: [
          {
            type: 'paragraph',
            content: [{ type: 'text', text: 'Agent observations', marks: [{ type: 'bold' }] }],
          },
          {
            type: 'embed',
            attrs: {
              type: 'table',
              version: 1,
              refId: 'parity-table',
              data: {
                id: 'parity-table',
                rows: 1,
                cols: 2,
                cells: [
                  [
                    { type: 'text', value: 'sample A' },
                    { type: 'formula', value: '=2+3' },
                  ],
                ],
              },
            },
          },
          { type: 'paragraph' },
        ],
      },
    });
    await expect(editor).toContainText('Human observations');
    await expect(editor).toContainText('Agent observations');
    const beforeTable = await call('notebook_document', {
      pageId,
      operation: { kind: 'inspect' },
    });
    const insertedTable = await call('notebook_document', {
      pageId,
      expectedRevision: beforeTable.revision,
      operation: {
        kind: 'insert-table',
        index: beforeTable.blockCount,
        rows: 3,
        columns: 2,
      },
    });
    const insertedTableId = insertedTable.tableId as string;
    expect(
      await call('notebook_document', {
        pageId,
        operation: { kind: 'table', tableId: insertedTableId, command: { kind: 'inspect' } },
      })
    ).toMatchObject({ rows: 3, columns: 2 });
    await page
      .locator('[data-embed-type="table"]')
      .first()
      .getByRole('button', { name: 'Open in panel', exact: true })
      .click();
    await expect(page.getByRole('tab').filter({ hasText: 'Table' }).first()).toBeVisible();
    const expanded = await call('app_views', { operation: { kind: 'inspect' } });
    const expandedTabs = (
      expanded.panels as Array<{ tabs: Array<{ type: string; entityId: string }> }>
    ).flatMap((panel) => panel.tabs);
    const notebookTabs = expandedTabs.filter((tab) => tab.type === 'page');
    expect(notebookTabs).toHaveLength(1);
    expect(expandedTabs).toContainEqual(
      expect.objectContaining({
        type: 'table',
        entityId: `notebook-table:${encodeURIComponent(notebookTabs[0].entityId)}:parity-table`,
      })
    );
    const expectedCells = [
      [
        { type: 'text', value: 'sample B' },
        { type: 'formula', value: '=2+3', computed: 5 },
      ],
    ];
    let revision = insertedTable.revision;
    for (const command of [
      { kind: 'set-cell', row: 0, column: 0, value: 'sample B' },
      { kind: 'undo' },
      { kind: 'redo' },
    ]) {
      const result = await call('notebook_document', {
        pageId,
        expectedRevision: revision,
        operation: { kind: 'table', tableId: 'parity-table', command },
      });
      revision = result.revision;
    }
    expect(
      await call('notebook_document', {
        pageId,
        operation: { kind: 'table', tableId: 'parity-table', command: { kind: 'inspect' } },
      })
    ).toMatchObject({ rows: 1, columns: 2, cells: expectedCells });
    const savedReference = await call('create_reference', {
      entityType: 'notebook',
      displayLabel: 'Native notebook evidence',
      locator: `entity://notebook/${pageId}`,
    });
    const referenceUri = `dnaforge-chat://reference/${savedReference.referenceId}`;
    const beforeReference = await call('notebook_document', {
      pageId,
      operation: { kind: 'inspect' },
    });
    const insertedReference = await call('notebook_document', {
      pageId,
      expectedRevision: beforeReference.revision,
      operation: {
        kind: 'insert-reference',
        index: beforeReference.blockCount,
        referenceId: savedReference.referenceId,
      },
    });
    const legacyReference = await call('notebook_document', {
      pageId,
      expectedRevision: insertedReference.revision,
      operation: {
        kind: 'splice-blocks',
        index: Number(beforeReference.blockCount) + 1,
        deleteCount: 0,
        blocks: [
          {
            type: 'paragraph',
            content: [
              {
                type: 'text',
                text: 'Same saved evidence',
                marks: [{ type: 'link', attrs: { href: referenceUri } }],
              },
            ],
          },
        ],
      },
    });
    revision = legacyReference.revision;
    const notebookTab = (
      expanded.panels as Array<{ tabs: Array<{ id: string; entityId: string }> }>
    )
      .flatMap((panel) => panel.tabs)
      .find((tab) => tab.entityId === pageId);
    expect(notebookTab).toBeDefined();
    await call('app_views', { operation: { kind: 'activate', tabId: notebookTab!.id } });
    await expect(editor).toBeVisible();
    const referenceChips = editor.locator('[data-reference-uri] [data-testid="mention-chip"]');
    await expect(referenceChips).toHaveCount(2);
    await expect(editor.locator('a[href^="dnaforge-chat:"]')).toHaveCount(0);
    expect(
      await call('notebook_document', {
        pageId,
        expectedRevision: revision,
        operation: { kind: 'save' },
      })
    ).toMatchObject({ saved: true, dirty: false });
    const markdownPath = join(packageRoot, 'Agent notebook.md');
    const markdown = readFileSync(markdownPath, 'utf8');
    const payloads = new Map(
      notebookPayloadPathsFromMarkdown(markdown).map((path) => [
        path,
        readFileSync(join(dirname(markdownPath), path), 'utf8'),
      ])
    );
    const durable = parseNotebookMarkdown({ markdown, payloads });
    expect(JSON.stringify(durable.content)).toContain('Human observations');
    expect(JSON.stringify(durable.content)).toContain('Agent observations');
    expect(
      durable.content.content
        ?.flatMap((block) => block.content ?? [])
        .filter((node) => node.type === 'mention' && node.attrs?.referenceUri === referenceUri)
    ).toHaveLength(2);
    expect(
      [...payloads.values()].some((payload) =>
        JSON.stringify(JSON.parse(payload).node).includes('"referenceUri"')
      )
    ).toBe(true);
    const cells = durable.content.content?.find((node) => node.attrs?.refId === 'parity-table')
      ?.attrs?.data.cells;
    expect(cells).toMatchObject([[{ value: 'sample B' }, { value: '=2+3' }]]);
    expect(
      durable.content.content?.find((node) => node.attrs?.refId === insertedTableId)
    ).toMatchObject({ attrs: { data: { rows: 3, cols: 2 } } });
    const canvas = await call('app_views', { operation: { kind: 'inspect' } });
    const tabs = (
      canvas.panels as Array<{ tabs: Array<{ id: string; entityId: string }> }>
    ).flatMap((panel) => panel.tabs);
    const tabId = tabs.find((tab) => tab.entityId === pageId)!.id;
    await call('app_views', { operation: { kind: 'close', tabId } });
    await expect(editor).toHaveCount(0);
    await page.getByRole('treeitem', { name: 'Agent notebook', exact: true }).dblclick();
    await expect(editor).toContainText('Agent observations');
    await expect(referenceChips).toHaveCount(2);
    await expect(editor.locator('a[href^="dnaforge-chat:"]')).toHaveCount(0);
    const reopened = await call('notebook_document', { pageId, operation: { kind: 'inspect' } });
    expect(reopened).toMatchObject({ pageId, dirty: false });
    expect(
      await call('notebook_document', {
        pageId,
        operation: { kind: 'table', tableId: 'parity-table', command: { kind: 'inspect' } },
      })
    ).toMatchObject({ rows: 1, columns: 2, cells: expectedCells });
    expect(
      await call('notebook_document', {
        pageId,
        operation: { kind: 'table', tableId: insertedTableId, command: { kind: 'inspect' } },
      })
    ).toMatchObject({ rows: 3, columns: 2 });
    expect(
      scoreAgentControlScenario('notebook-human-agent-table', {
        humanText: durable.content.content?.[0]?.content?.[0]?.text,
        agentText: durable.content.content?.[1]?.content?.[0]?.text,
        firstCell: cells?.[0]?.[0]?.value,
        formula: cells?.[0]?.[1]?.value,
        dirty: reopened.dirty,
        sameDocument: reopened.pageId === pageId,
      })
    ).toMatchObject({ passed: true, failures: [] });
  } finally {
    await client.close();
  }
});
