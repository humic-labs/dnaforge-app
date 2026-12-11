// @electron-lane linux
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { basename, dirname, join, relative, sep } from 'node:path';
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { getApiUrl, waitForSidecar } from './helpers/accepted-assembly-mcp';
import { parseWorkspaceIdentity } from '../../packages/core/domain-services/src/scientific-documents';
import { workspaceScopeKey } from '../../apps/desktop/src/shared/workspace-scoped-identity';
import { annotationInputRevision } from '../../apps/desktop/src/features/sequence/annotation-input-revision';
import type { AnnotationDocumentInspection } from '@waypoint/api-client';
import { listAllTools } from './helpers/mcp-tool-list';

test.use({ sidecarOwnership: 'electron' });

for (const enrolled of [false, true]) {
  test(`an authorized agent inspects and saves a retained result with all sequence views closed (${enrolled ? 'accepted storage' : 'legacy storage'})`, async ({
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);
    await waitForSidecar(await getApiUrl(page));
    await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
    const documentId = await page.evaluate(
      () => window.__test!.getLoadedSequences().activeDocumentId
    );
    if (!documentId) throw new Error('The real fixture has no document identity.');
    const originalText = readFileSync(workspace.gbFile, 'utf8');
    const documentPath = relative(workspace.dir, workspace.gbFile).split(sep).join('/');
    let acceptedWorkspace: ReturnType<typeof parseWorkspaceIdentity> | null = null;
    let acceptedBeforeRevision: string | null = null;
    if (enrolled) {
      const row = await page.evaluate(
        async (root) =>
          (
            await window.electronAPI.db.select<{ id: number; repo_uuid: string | null }>(
              'SELECT id, repo_uuid FROM workspaces WHERE path = ?',
              [root]
            )
          )[0],
        workspace.dir
      );
      acceptedWorkspace = parseWorkspaceIdentity(workspaceScopeKey(row.repo_uuid, row.id));
      const enrollment = await page.evaluate(
        (input) => window.electronAPI.scientificObjects.submit(input),
        {
          workspaceRoot: workspace.dir,
          request: {
            workspace: acceptedWorkspace,
            operationId: 'enroll-native-annotation-apply',
            expectedHead: null,
            source: { kind: 'documents' as const, entries: [] },
          },
        }
      );
      expect(enrollment.delivery).toMatchObject({ kind: 'complete' });
      const result = await page.evaluate(
        (input) => window.electronAPI.scientificObjects.submit(input),
        {
          workspaceRoot: workspace.dir,
          request: {
            workspace: acceptedWorkspace,
            operationId: 'accept-native-annotation-apply',
            expectedHead: enrollment.currentHead,
            source: {
              kind: 'native-artifact' as const,
              expectedRevisionId: null,
              entry: {
                resourceId: documentId,
                path: documentPath,
                representation: { format: 'genbank-v1' as const, text: originalText },
                sequencePackageText: readFileSync(
                  join(dirname(workspace.gbFile), '.forge', 'plasmid.json'),
                  'utf8'
                ),
              },
            },
          },
        }
      );
      expect(result).toMatchObject({
        receipt: { outcome: 'changed' },
        delivery: { kind: 'complete' },
      });
      const before = await page.evaluate(
        (input) => window.electronAPI.scientificObjects.read(input),
        {
          workspaceRoot: workspace.dir,
          request: { workspace: acceptedWorkspace, resourceId: documentId },
        }
      );
      if (!before) throw new Error('The enrolled annotation baseline is unavailable.');
      acceptedBeforeRevision = before.revisionId;
    }

    const request = await page.evaluate((id) => {
      const sequence = window.__test!.getSequenceStore().sequences[id];
      if (!sequence) throw new Error('The real fixture sequence is not loaded.');
      return { sequence: sequence.sequence, linear: !sequence.circular };
    }, documentId);
    const marker = 'E2E2728_managed_MCP_saved';
    const client = new Client({ name: 'e2e2728-managed-result-proof', version: '0.0.0' });
    await client.connect(await createElectronMcpStdioTransport(page));
    async function call(name: string, args: Record<string, unknown>) {
      const response = await client.callTool({ name, arguments: args });
      expect(response.isError, JSON.stringify(response)).not.toBe(true);
      expect(response.structuredContent, JSON.stringify(response)).toBeDefined();
      return response.structuredContent!;
    }
    try {
      const tools = (await listAllTools(client)).tools.map((tool) => tool.name);
      expect(tools).toContain('operations.annotation.inspect');
      expect(tools).toContain('operations.annotation.apply');
      const catalog = await call('operations.discover', {});
      const imported = await call('operations.annotation.import_recorded', {
        subject: { scope_id: catalog.scope_id, subject_id: documentId },
        receipt: {
          schema_version: 1,
          run_id: randomUUID(),
          tool: { name: 'dnaforge-annotation', version: '0.1.0' },
          outcome: 'succeeded',
          started_at: '2026-09-09T12:00:00+00:00',
          finished_at: '2026-09-09T12:01:00+00:00',
          input: {
            path: '/reported/input.fasta',
            sequence_id: 'pUC19',
            sequence_length: request.sequence.length,
            revision: await annotationInputRevision(request),
          },
          output: { format: 'json', path: '/reported/result.json' },
          request,
          runtime: {
            data_dir: '/reported/references',
            executables: {
              blastn: '/reported/blastn',
              diamond: '/reported/diamond',
              cmscan: '/reported/cmscan',
            },
            temp_dir: null,
            threads: 1,
            database_config: null,
          },
          reference_data: { manifest: '/reported/databases.yml', versions: {} },
          result: {
            sequence_length: request.sequence.length,
            error: null,
            features: [
              {
                name: marker,
                accession: '',
                start: 50,
                end: 150,
                strand: 1,
                identity: 100,
                coverage: 100,
                fragment: false,
                type: 'misc_feature',
                description: 'Deterministic retained-result save fixture',
                ref_start: 1,
                ref_end: 101,
                ref_length: 101,
                db_source: 'nucleotide',
              },
            ],
          },
        },
      });
      expect(imported).toMatchObject({
        origin: 'recorded',
        state: 'succeeded',
        actor_kind: 'agent',
        channel: 'agent',
      });
      const operationId = imported.id;
      expect(typeof operationId).toBe('string');
      await page
        .locator('[role="tab"][data-tab-id]')
        .filter({ hasText: /pUC19/ })
        .locator('button')
        .click();
      await expect(page.getByTestId('sequence-viewer-container')).toHaveCount(0);
      const inspected = await call('operations.annotation.inspect', {
        operationId,
        targetDocumentId: documentId,
      });
      expect(inspected).toMatchObject({ ok: true });
      const inspection = inspected.result as AnnotationDocumentInspection;
      expect(inspection).toMatchObject({
        applicable: true,
        operationId,
        targetDocumentId: documentId,
      });
      expect(inspection.candidates).toHaveLength(1);
      const applied = await call('operations.annotation.apply', {
        operationId,
        targetDocumentId: documentId,
        expectedOperationVersion: inspection.operationVersion,
        expectedResultSha256: inspection.resultSha256,
        expectedTargetDocumentRevision: inspection.targetDocumentRevision,
        selectedCandidateIds: [inspection.candidates[0].id],
      });
      expect(applied).toMatchObject({ ok: true, result: { status: 'saved' } });
      expect(applied.actionId).toEqual(expect.any(String));
      const history = await call('operations.actions', { operation_id: operationId });
      expect(history.actions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: applied.actionId,
            action: 'apply_to_document',
            actor_kind: 'agent',
            actor_id: imported.actor_id,
            channel: 'agent',
            outcome: 'document_saved',
          }),
        ])
      );
      await expect.poll(() => readFileSync(workspace.gbFile, 'utf8')).toContain(marker);
      await expect
        .poll(() =>
          execFileSync('git', ['-C', workspace.dir, 'show', `HEAD:${documentPath}`], {
            encoding: 'utf8',
          })
        )
        .toContain(marker);
      const saved = readFileSync(workspace.gbFile, 'utf8');
      expect(saved).toContain(String(operationId));
      expect(saved).toContain(String(applied.actionId));
      if (acceptedWorkspace) {
        const accepted = await page.evaluate(
          (input) => window.electronAPI.scientificObjects.read(input),
          {
            workspaceRoot: workspace.dir,
            request: { workspace: acceptedWorkspace, resourceId: documentId },
          }
        );
        expect(accepted?.revisionId).not.toBe(acceptedBeforeRevision);
        expect(accepted?.representation?.text).toBe(saved);
        const historical = await page.evaluate(
          (input) => window.electronAPI.scientificObjects.read(input),
          {
            workspaceRoot: workspace.dir,
            request: {
              workspace: acceptedWorkspace,
              resourceId: documentId,
              revisionId: acceptedBeforeRevision!,
            },
          }
        );
        expect(historical?.representation?.text).toBe(originalText);
        expect(workspace.git('status --porcelain')).toBe('');
        expect(workspace.git('show --name-only --pretty=format: HEAD')).toContain(
          '.dnaforge/history/sequence-edits/'
        );
      }

      await expect(page.getByTestId('sequence-viewer-container')).toHaveCount(0);
      await page.reload();
      await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
      await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate(
            ({ id, marker }) =>
              window
                .__test!.getSequenceStore()
                .savedSequences[id]?.annotations?.filter((annotation) => annotation.name === marker)
                .length,
            { id: documentId, marker }
          )
        )
        .toBe(1);
    } finally {
      await client.close();
    }
  });
}
