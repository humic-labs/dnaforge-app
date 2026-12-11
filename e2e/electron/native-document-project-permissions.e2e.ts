// @electron-lane linux
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { CallToolResultSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, relative, sep } from 'node:path';
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { recordedAnnotationReceipt } from './helpers/annotation-recorded-receipt';
import { setWorkspaceIdentityFixture } from './helpers/workspace-identity-fixture';
import { setWorkspaceSyncRoleFixture } from './helpers/native-fixture-sql';
import { waitForWorkspaceReconcileIdle } from './helpers/openable-workspace-sequence';
import { jsonAttachment } from '../helpers/test-attachments';

const inspectionSchema = z.object({
  applicable: z.boolean(),
  operationVersion: z.number(),
  resultSha256: z.string(),
  targetDocumentRevision: z.string(),
  candidates: z.array(z.object({ id: z.string() })),
});
const blockedApplySchema = z.object({
  ok: z.literal(false),
  status: z.literal('failed'),
  toolName: z.literal('operations.annotation.apply'),
  error: z.object({
    code: z.literal('MANAGED_ANNOTATION_APPLY_BLOCKED'),
    message: z.string(),
    retriable: z.literal(false),
    details: z.object({
      actionId: z.string().min(1),
      operationId: z.string().min(1),
      stateMayHaveChanged: z.literal(false),
      outcome: z.object({ status: z.literal('blocked'), reason: z.string() }),
    }),
  }),
});

test.use({ sidecarOwnership: 'electron' });

test('native annotation owner keeps viewer inspection readable and honors current promotion through save and reopen', async ({
  page,
  workspace,
  electronApp,
}, info) => {
  test.setTimeout(120_000);
  await expect
    .poll(
      () =>
        electronApp.evaluate(() => {
          const bridge = globalThis as typeof globalThis & {
            __waypointTest: { getSidecarSessionState(): { state: string } };
          };
          return bridge.__waypointTest.getSidecarSessionState().state;
        }),
      { timeout: 45_000 }
    )
    .toBe('ready');
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
  await expect(page.getByTestId('sequence-edit-button')).toBeEnabled({ timeout: 30_000 });
  const document = await page.evaluate(async () => {
    const bridge = window.__test;
    if (
      !bridge ||
      !('getLoadedSequences' in bridge) ||
      typeof bridge.getLoadedSequences !== 'function' ||
      !('getSequenceStore' in bridge) ||
      typeof bridge.getSequenceStore !== 'function'
    )
      throw new Error('Native test bridge is unavailable.');
    const loaded: unknown = bridge.getLoadedSequences();
    if (
      !loaded ||
      typeof loaded !== 'object' ||
      !('activeDocumentId' in loaded) ||
      typeof loaded.activeDocumentId !== 'string' ||
      !loaded.activeDocumentId
    )
      throw new Error('Fixture sequence is not loaded.');
    const id = loaded.activeDocumentId;
    const store: unknown = bridge.getSequenceStore();
    if (
      !store ||
      typeof store !== 'object' ||
      !('sequences' in store) ||
      !store.sequences ||
      typeof store.sequences !== 'object'
    )
      throw new Error('Fixture sequence store is unavailable.');
    const sequence: unknown = Reflect.get(store.sequences, id);
    if (
      !sequence ||
      typeof sequence !== 'object' ||
      !('sequence' in sequence) ||
      typeof sequence.sequence !== 'string'
    )
      throw new Error('Fixture sequence is not loaded.');
    const files = await window.electronAPI.db.select<
      Array<{ id: number; path: string; repo_uuid: string | null }>
    >(
      `SELECT w.id,w.path,w.repo_uuid FROM catalog_entity_files f JOIN workspaces w ON w.id=f.workspace_id WHERE f.entity_id=? AND f.status='current'`,
      [id]
    );
    if (files.length !== 1) throw new Error('Fixture sequence has no unique native project owner.');
    const owner = files[0];
    return {
      id,
      workspaceId: owner.id,
      root: owner.path,
      workspaceUuid: owner.repo_uuid,
      request: {
        sequence: sequence.sequence,
        linear: !('circular' in sequence ? sequence.circular : undefined),
      },
    };
  });
  await waitForWorkspaceReconcileIdle(page, document.root);
  await setWorkspaceIdentityFixture(electronApp, {
    workspaceId: document.workspaceId,
    workspaceRoot: document.root,
    workspaceUuid: document.workspaceUuid ?? randomUUID(),
  });
  await setWorkspaceSyncRoleFixture(electronApp, {
    workspaceId: document.workspaceId,
    role: 'viewer',
  });
  const client = new Client({ name: 'e2e2716-native-document-authority', version: '0.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  const call = async (name: string, args: Record<string, unknown>) => {
    const response = await client.callTool({ name, arguments: args });
    expect(response.isError, JSON.stringify(response)).not.toBe(true);
    if (!response.structuredContent) throw new Error(`No structured native result from ${name}.`);
    return z.record(z.unknown()).parse(response.structuredContent);
  };
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', document.root, ...args], { encoding: 'utf8' });
  const marker = 'E2E2716_native_current_project_authority';
  try {
    const catalog = await call('operations.discover', {});
    const imported = await call('operations.annotation.import_recorded', {
      subject: { scope_id: catalog.scope_id, subject_id: document.id },
      receipt: await recordedAnnotationReceipt({
        request: document.request,
        features: [
          {
            name: marker,
            type: 'misc_feature',
            start: 50,
            end: 150,
            strand: 1,
            identity: 100,
            coverage: 100,
            fragment: false,
            ref_start: 1,
            ref_end: 101,
            ref_length: 101,
            db_source: 'nucleotide',
          },
        ],
      }),
    });
    const operationId = z.string().parse(imported.id);
    const inspect = async () => {
      const inspected = await call('operations.annotation.inspect', {
        operationId,
        targetDocumentId: document.id,
      });
      expect(inspected).toMatchObject({ ok: true });
      return inspectionSchema.parse(inspected.result);
    };
    const applyArguments = (inspection: z.infer<typeof inspectionSchema>) => ({
      operationId,
      targetDocumentId: document.id,
      expectedOperationVersion: inspection.operationVersion,
      expectedResultSha256: inspection.resultSha256,
      expectedTargetDocumentRevision: inspection.targetDocumentRevision,
      selectedCandidateIds: inspection.candidates.map((candidate) => candidate.id),
    });
    const apply = (inspection: z.infer<typeof inspectionSchema>) =>
      call('operations.annotation.apply', applyArguments(inspection));
    const viewerInspection = await inspect();
    expect(viewerInspection.applicable).toBe(true);
    expect(viewerInspection.candidates).toHaveLength(1);
    const before = readFileSync(workspace.gbFile, 'utf8');
    const headBefore = git('rev-parse', 'HEAD').trim();
    const blockedResponse = CallToolResultSchema.parse(
      await client.callTool({
        name: 'operations.annotation.apply',
        arguments: applyArguments(viewerInspection),
      })
    );
    expect(blockedResponse.isError, JSON.stringify(blockedResponse)).toBe(true);
    const blockedText = blockedResponse.content.find((block) => block.type === 'text');
    if (!blockedText || blockedText.type !== 'text')
      throw new Error(
        'Expected the structured annotation Apply rejection in the MCP text envelope.'
      );
    const blocked = blockedApplySchema.parse(JSON.parse(blockedText.text));
    expect(blocked).toMatchObject({
      error: {
        message: expect.stringContaining('view only'),
        details: {
          operationId,
          outcome: { status: 'blocked', reason: expect.stringContaining('view only') },
        },
      },
    });
    expect(blocked.error.message).toBe(blocked.error.details.outcome.reason);
    const blockedActionId = blocked.error.details.actionId;
    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(before);
    expect(git('rev-parse', 'HEAD').trim()).toBe(headBefore);
    const blockedHistory = await call('operations.actions', { operation_id: operationId });
    expect(blockedHistory.actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: blockedActionId,
          action: 'apply_to_document',
          outcome: 'document_blocked',
        }),
      ])
    );
    await setWorkspaceSyncRoleFixture(electronApp, {
      workspaceId: document.workspaceId,
      role: 'editor',
    });
    const editorInspection = await inspect();
    expect(editorInspection).toEqual(viewerInspection);
    const saved = await apply(editorInspection);
    expect(saved).toMatchObject({
      ok: true,
      result: { status: 'saved', checkpoint: { status: 'committed' }, lineage: 'recorded' },
    });
    const bytes = readFileSync(workspace.gbFile, 'utf8');
    expect(bytes).toContain(marker);
    expect(bytes).toContain(operationId);
    expect(bytes).toContain(String(saved.actionId));
    expect(
      git('show', `HEAD:${relative(document.root, workspace.gbFile).split(sep).join('/')}`)
    ).toBe(bytes);
    expect(git('rev-parse', 'HEAD').trim()).not.toBe(headBefore);
    await page.reload();
    await expect
      .poll(() =>
        page.evaluate(
          ({ id, marker }) => {
            const bridge = window.__test;
            if (
              !bridge ||
              !('getSequenceStore' in bridge) ||
              typeof bridge.getSequenceStore !== 'function'
            )
              return undefined;
            const store: unknown = bridge.getSequenceStore();
            if (
              !store ||
              typeof store !== 'object' ||
              !('savedSequences' in store) ||
              !store.savedSequences ||
              typeof store.savedSequences !== 'object'
            )
              return undefined;
            const saved: unknown = Reflect.get(store.savedSequences, id);
            if (
              !saved ||
              typeof saved !== 'object' ||
              !('annotations' in saved) ||
              !Array.isArray(saved.annotations)
            )
              return undefined;
            return saved.annotations.filter(
              (annotation: unknown) =>
                annotation !== null &&
                typeof annotation === 'object' &&
                'name' in annotation &&
                annotation.name === marker
            ).length;
          },
          { id: document.id, marker }
        )
      )
      .toBe(1);
    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(bytes);
    const history = await call('operations.actions', { operation_id: operationId });
    expect(history.actions).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: blockedActionId, outcome: 'document_blocked' }),
        expect.objectContaining({ id: saved.actionId, outcome: 'document_saved' }),
      ])
    );
    await info.attach(
      'native-project-annotation-authority',
      jsonAttachment({
        documentId: document.id,
        workspaceId: document.workspaceId,
        viewerInspection,
        blocked,
        editorInspection,
        saved,
        blockedHistory,
        history,
        before,
        after: bytes,
        headBefore,
        headAfter: git('rev-parse', 'HEAD').trim(),
      })
    );
  } finally {
    await client.close();
  }
});
