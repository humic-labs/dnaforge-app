// @electron-lane linux
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, statSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Page } from '@playwright/test';
import type { AnnotationFeature } from '@waypoint/api-client';
import { parseGenBankFull, serializeGenBank } from '@waypoint/sequence-utils';
import { z } from 'zod';
import {
  parseSequencePackageDocument,
  sequencePackagePaths,
} from '../../apps/desktop/src/db/sequence-package';
import { expect, openSequenceDocument, test } from './electron-fixtures';
import { recordedAnnotationReceipt } from './helpers/annotation-recorded-receipt';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { wrapNucleotidePoints } from '../helpers/wrap-viewer';

const featureSchema = z
  .object({
    name: z.string(),
    start: z.number(),
    end: z.number(),
    strand: z.number(),
  })
  .passthrough();
const inspectionSchema = z.object({
  operationId: z.string(),
  operationVersion: z.number(),
  resultSha256: z.string(),
  targetDocumentId: z.string(),
  targetDocumentRevision: z.string(),
  applicable: z.boolean(),
  coordinates: z.enum(['exact', 'mapped']),
  transitionCount: z.number(),
  blockReason: z.string().nullish(),
  candidates: z.array(
    z.object({
      id: z.string(),
      feature: featureSchema,
      sourceFeature: featureSchema,
      substitutionOverlap: z.boolean(),
    })
  ),
});
const ownerSchema = z.object({
  documentId: z.string(),
  dirty: z.boolean(),
  model: z.object({
    sequence: z.string(),
    length: z.number(),
    circular: z.boolean(),
    annotations: z.array(z.unknown()),
  }),
});

async function ownerSnapshot(page: Page) {
  return ownerSchema.parse(
    await page.evaluate(() => {
      const bridge = window.__test;
      if (!bridge) throw new Error('Native sequence inspection is unavailable');
      const documentId = bridge.getLoadedSequences().activeDocumentId;
      if (!documentId) throw new Error('Native sequence document is unavailable');
      const store = bridge.getSequenceStore();
      return {
        documentId,
        dirty: store.dirtyPaths[documentId] === true,
        model: store.sequences[documentId],
      };
    })
  );
}

async function reconcileImportedProject(page: Page, workspaceRoot: string): Promise<void> {
  await page.evaluate(
    (root) =>
      new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          window.removeEventListener('waypoint:workspace-reconciled', onReconciled);
          window.clearTimeout(timeout);
        };
        const onReconciled = (event: Event) => {
          const detail: unknown = event instanceof CustomEvent ? event.detail : undefined;
          if (
            typeof detail !== 'object' ||
            detail === null ||
            Reflect.get(detail, 'workspaceRoot') !== root
          )
            return;
          cleanup();
          resolve();
        };
        const timeout = window.setTimeout(() => {
          cleanup();
          reject(new Error(`Workspace reconcile did not complete for ${root}`));
        }, 30_000);
        window.addEventListener('waypoint:workspace-reconciled', onReconciled);
        window.dispatchEvent(
          new CustomEvent('waypoint:workspace-files-changed', { detail: { workspaceRoot: root } })
        );
      }),
    workspaceRoot
  );
}

test.use({ sidecarOwnership: 'electron' });

test('native retained circular candidates refuse rebase after a managed sequence Save', async ({
  noWorkspacePage: page,
  noWorkspaceElectronApp: electronApp,
}, info) => {
  test.setTimeout(120_000);
  await page.setViewportSize({ width: 1024, height: 768 });
  await page.evaluate(() => Reflect.set(window, '__canvasDrawnRowDiagnostics', true));
  const sequence = 'AAACCCCCCATG';
  const content = serializeGenBank(
    {
      id: 'circular-rebase-template',
      name: 'Circular rebase template',
      sequence,
      length: sequence.length,
      circular: true,
      annotations: [],
    },
    { date: new Date('2026-01-01T00:00:00Z') }
  );
  const opened = z.object({ productPath: z.string(), rootPath: z.string() }).parse(
    await page.evaluate(async (bytes) => {
      function record(value: unknown): value is Record<string, unknown> {
        return typeof value === 'object' && value !== null;
      }
      async function call(owner: unknown, name: string, ...args: unknown[]): Promise<unknown> {
        if (!record(owner) || typeof owner[name] !== 'function')
          throw new Error(`Native rebase fixture method ${name} is unavailable`);
        return Reflect.apply(owner[name], owner, args);
      }
      const api: unknown = Reflect.get(window, 'electronAPI');
      const bridge: unknown = Reflect.get(window, '__test');
      if (!record(api)) throw new Error('Native project factory is unavailable');
      const project = await call(api.workspace, 'createEmptyWorkspace', {
        name: 'Circular retained candidate refusal',
      });
      if (!record(project) || typeof project.rootPath !== 'string')
        throw new Error('Native project creation failed');
      await call(bridge, 'mountFolderInPlace', project.rootPath);
      const imported = await call(api.workspace, 'importSequenceFromContent', {
        targetRoot: project.rootPath,
        relativePath: 'circular-rebase-template.gb',
        content: bytes,
        collisionPolicy: 'refuse',
      });
      if (
        !record(imported) ||
        imported.kind !== 'imported' ||
        !Array.isArray(imported.packageProductPaths) ||
        imported.packageProductPaths.length !== 1 ||
        typeof imported.packageProductPaths[0] !== 'string'
      )
        throw new Error('Native fixture requires one managed sequence product');
      await call(bridge, 'waitForWorkspaceReconcileIdle', project.rootPath);
      return { productPath: imported.packageProductPaths[0], rootPath: project.rootPath };
    }, content)
  );
  await reconcileImportedProject(page, opened.rootPath);
  const loaded = z
    .object({ documentId: z.string() })
    .parse(await openSequenceDocument(page, opened.productPath));
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
  await expect(page.getByText('Read Only', { exact: true })).toHaveCount(0);
  const paths = sequencePackagePaths(dirname(opened.productPath));
  const physical = () => ({
    product: readFileSync(opened.productPath, 'utf8'),
    productMtimeNs: statSync(opened.productPath, { bigint: true }).mtimeNs.toString(),
    marker: readFileSync(paths.metaPath, 'utf8'),
    markerMtimeNs: statSync(paths.metaPath, { bigint: true }).mtimeNs.toString(),
  });
  const git = () => ({
    head: execFileSync('git', ['-C', opened.rootPath, 'rev-parse', 'HEAD'], { encoding: 'utf8' }),
    count: execFileSync('git', ['-C', opened.rootPath, 'rev-list', '--count', 'HEAD'], {
      encoding: 'utf8',
    }),
    status: execFileSync(
      'git',
      [
        '--no-optional-locks',
        '-C',
        opened.rootPath,
        'status',
        '--porcelain=v1',
        '--untracked-files=all',
      ],
      { encoding: 'utf8' }
    ),
  });
  const initial = await ownerSnapshot(page);
  expect(initial).toEqual({
    documentId: loaded.documentId,
    dirty: false,
    model: { sequence, length: 12, circular: true, annotations: [] },
  });
  const originalPhysical = physical();
  expect(parseSequencePackageDocument(originalPhysical.marker).id).toBe(loaded.documentId);
  const client = new Client({ name: 'e2e3368-circular-rebase-proof', version: '0.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  async function call(name: string, args: Record<string, unknown>) {
    const response = await client.callTool({ name, arguments: args });
    expect(response.isError, JSON.stringify(response)).not.toBe(true);
    return response.structuredContent;
  }
  try {
    const catalog = z.object({ scope_id: z.string() }).parse(await call('operations.discover', {}));
    const directions: Array<1 | -1> = [1, -1];
    const operations = [];
    for (const strand of directions) {
      const feature: AnnotationFeature = {
        name: strand === 1 ? 'retained forward origin CDS' : 'retained reverse origin CDS',
        accession: '',
        start: 10,
        end: 3,
        strand,
        identity: 100,
        coverage: 100,
        fragment: false,
        type: 'CDS',
        description: 'Synthetic retained circular candidate',
        ref_start: 1,
        ref_end: 6,
        ref_length: 6,
        db_source: 'nucleotide',
      };
      const imported = z
        .object({
          id: z.string(),
          origin: z.literal('recorded'),
          state: z.literal('succeeded'),
          actor_kind: z.literal('agent'),
          actor_id: z.string(),
          channel: z.literal('agent'),
        })
        .parse(
          await call('operations.annotation.import_recorded', {
            subject: { scope_id: catalog.scope_id, subject_id: loaded.documentId },
            receipt: await recordedAnnotationReceipt({
              request: { sequence, linear: false },
              features: [feature],
            }),
          })
        );
      const target = { operationId: imported.id, targetDocumentId: loaded.documentId };
      const before = z
        .object({ ok: z.literal(true), result: inspectionSchema })
        .parse(await call('operations.annotation.inspect', target)).result;
      expect(before).toMatchObject({
        ...target,
        applicable: true,
        coordinates: 'exact',
        transitionCount: 0,
      });
      expect(before.candidates).toHaveLength(1);
      expect(before.candidates[0].feature).toEqual(feature);
      expect(before.candidates[0].sourceFeature).toEqual(feature);
      operations.push({ imported, target, feature, before });
    }
    await info.attach('circular-rebase-before-save', {
      body: JSON.stringify({ initial, originalPhysical, operations }),
      contentType: 'application/json',
    });
    await page.getByTestId('sequence-edit-button').click();
    await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
    const [point] = await wrapNucleotidePoints(page, [7]);
    if (!point) throw new Error('Native insertion point is not painted');
    await page.getByTestId('sequence-canvas-interactive').click({ position: point });
    await page.keyboard.type('GGC');
    const expected = { sequence: 'AAACCCGGCCCCATG', length: 15, circular: true, annotations: [] };
    await expect.poll(async () => (await ownerSnapshot(page)).model).toEqual(expected);
    expect((await ownerSnapshot(page)).dirty).toBe(true);
    await page.getByTestId('edit-mode-save-btn').click();
    await expect(page.getByTestId('edit-mode-bar')).not.toBeVisible();
    await expect.poll(async () => (await ownerSnapshot(page)).dirty).toBe(false);
    const saved = await ownerSnapshot(page);
    expect(saved).toEqual({ documentId: loaded.documentId, dirty: false, model: expected });
    const savedPhysical = physical();
    const persisted = parseGenBankFull(savedPhysical.product);
    expect({
      sequence: persisted.sequence,
      length: persisted.length,
      circular: persisted.circular,
      annotations: persisted.annotations,
    }).toEqual(expected);
    const savedPackage = parseSequencePackageDocument(savedPhysical.marker);
    expect(savedPackage.id).toBe(loaded.documentId);
    expect(savedPackage.product.sequenceChecksum).toBe(
      `sha256:${createHash('sha256').update(expected.sequence).digest('hex')}`
    );
    expect(savedPackage.product.genBankChecksum).toBe(
      `sha256:${createHash('sha256').update(savedPhysical.product).digest('hex')}`
    );
    expect(savedPhysical.product).not.toBe(originalPhysical.product);
    expect(savedPhysical.marker).not.toBe(originalPhysical.marker);
    await page.evaluate(async (rootPath) => {
      const bridge = window.__test;
      if (!bridge) throw new Error('Native workspace reconciliation is unavailable');
      await bridge.waitForWorkspaceReconcileIdle(rootPath);
    }, opened.rootPath);
    const savedGit = git();
    for (const line of savedGit.status.split('\n').filter(Boolean))
      expect(line).toMatch(/^ M \.waypoint\/lims\/(?:manifest\.json|log\/\d{4}-\d{2}\.jsonl)$/);
    const refusals = [];
    for (const operation of operations) {
      const after = z
        .object({ ok: z.literal(true), result: inspectionSchema })
        .parse(await call('operations.annotation.inspect', operation.target)).result;
      const reason = 'Origin-spanning annotations cannot be mapped through saved edits.';
      expect(after).toMatchObject({
        ...operation.target,
        applicable: false,
        coordinates: 'mapped',
        transitionCount: 1,
        blockReason: reason,
        operationVersion: operation.before.operationVersion,
        resultSha256: operation.before.resultSha256,
      });
      expect(after.targetDocumentRevision).not.toBe(operation.before.targetDocumentRevision);
      expect(after.candidates).toEqual(operation.before.candidates);
      const applied = await client.callTool({
        name: 'operations.annotation.apply',
        arguments: {
          ...operation.target,
          expectedOperationVersion: after.operationVersion,
          expectedResultSha256: after.resultSha256,
          expectedTargetDocumentRevision: after.targetDocumentRevision,
          selectedCandidateIds: after.candidates.map(({ id }) => id),
        },
      });
      expect(applied.isError, JSON.stringify(applied)).toBe(true);
      expect(JSON.stringify(applied)).toContain('MANAGED_ANNOTATION_APPLY_BLOCKED');
      expect(JSON.stringify(applied)).toContain(reason);
      const history = z
        .object({
          actions: z.array(
            z.object({
              id: z.string(),
              action: z.string(),
              outcome: z.string(),
              actor_kind: z.string(),
              actor_id: z.string(),
              channel: z.string(),
              details: z.record(z.union([z.string(), z.number(), z.boolean(), z.null()])),
            })
          ),
        })
        .parse(await call('operations.actions', { operation_id: operation.imported.id }));
      const actions = history.actions.filter(({ action }) => action === 'apply_to_document');
      expect(actions).toHaveLength(1);
      expect(actions[0]).toMatchObject({
        outcome: 'document_blocked',
        actor_kind: 'agent',
        actor_id: operation.imported.actor_id,
        channel: 'agent',
        details: {
          target_document_id: loaded.documentId,
          save_status: 'blocked',
          save_reason: reason,
        },
      });
      expect(
        Object.keys(actions[0].details).filter(
          (key) =>
            key.startsWith('write_') ||
            key.startsWith('checkpoint_') ||
            key.startsWith('selection_')
        )
      ).toEqual([]);
      expect(await ownerSnapshot(page)).toEqual(saved);
      expect(physical()).toEqual(savedPhysical);
      expect(git()).toEqual(savedGit);
      refusals.push({ strand: operation.feature.strand, after, applied, actions });
    }
    await info.attach('circular-rebase-refusals', {
      body: JSON.stringify({ saved, savedPhysical, savedGit, refusals }),
      contentType: 'application/json',
    });
    await electronApp.evaluate(({ Menu }) => {
      const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => {
        for (const item of items) {
          if (item.label === 'Close Tab') return item;
          const nested = find(item.submenu?.items ?? []);
          if (nested) return nested;
        }
        return undefined;
      };
      const command = find(Menu.getApplicationMenu()?.items ?? []);
      if (!command) throw new Error('Native Close Tab command is unavailable');
      command.click();
    });
    await expect(page.getByTestId('sequence-viewer-container')).not.toBeVisible();
    expect(
      z
        .object({ documentId: z.string() })
        .parse(await openSequenceDocument(page, opened.productPath)).documentId
    ).toBe(loaded.documentId);
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
    await expect.poll(() => ownerSnapshot(page)).toEqual(saved);
    expect(physical()).toEqual(savedPhysical);
    expect(git()).toEqual(savedGit);
    await info.attach('circular-rebase-reopen', {
      body: JSON.stringify({
        reopened: await ownerSnapshot(page),
        physical: physical(),
        git: git(),
      }),
      contentType: 'application/json',
    });
  } finally {
    await client.close();
  }
});
