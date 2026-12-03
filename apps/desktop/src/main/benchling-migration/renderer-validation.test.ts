import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Worker } from 'node:worker_threads';
import { serializeGenBank, type AnnotatedSequence } from '@waypoint/sequence-utils';
import { describe, expect, it, vi } from 'vitest';
import { buildNotebookPackageMetadata } from '../../db/notebook-package';
import { serializeNotebookMarkdown } from '../../db/notebook-markdown-codec';
import type {
  MigrationRun,
  ProjectionReceipt,
  SourceObject,
} from '../../shared/benchling-migration';
import {
  buildRendererValidationRequest,
  createRendererMigrationRenderValidator,
} from './renderer-validation';

const REQUEST_ID = '123e4567-e89b-42d3-a456-426614174000';

describe('renderer migration validation request builder', () => {
  it('sends the real native registration input for pathless catalog records', async () => {
    const input = validationInput(['source-0']);
    input.run.createdAt = '2026-08-29T12:00:00.000Z';
    input.receipts = [
      {
        ...receipt('source-0', 0),
        destination: {
          kind: 'catalog-record',
          parentRelativePath: '',
          displayName: 'Strain A',
          catalogType: 'sample',
          presentationKind: 'strain',
        },
        nativeRepresentation: 'strain',
      },
    ];
    const source = {
      id: 'source-0',
      stableId: 'bfi_STRAINAA',
      sourceType: 'strain',
      name: 'Strain A',
      metadata: {},
      content: {
        kind: 'benchling_strain',
        displayName: 'Strain A',
        fields: [{ label: 'Genotype', value: 'deltaX', position: 0 }],
      },
    } as SourceObject;
    input.receipts[0] = {
      ...input.receipts[0],
      catalogPayload: {
        sourceObjectId: source.id,
        providerStableId: source.stableId,
        sourceType: source.sourceType,
        name: source.name,
        registryId: null,
        metadata: source.metadata,
        content: source.content,
      },
    } as ProjectionReceipt;
    source.content = {};
    const request = await buildRendererValidationRequest(
      { ...input, sourceObjects: [source] },
      REQUEST_ID,
      {
        assertContainedRegularFile: async () => {
          throw new Error('Catalog records must not read files.');
        },
      }
    );
    expect(request.items[0]).toMatchObject({
      surface: 'lims_registry',
      catalogRecord: { kind: 'strain', name: 'Strain A' },
    });
    expect(request.items[0]).not.toHaveProperty('destinationPath');
  });

  it('checks contained paths with bounded concurrency and preserves item order', async () => {
    const selectedSourceObjectIds = Array.from({ length: 40 }, (_, index) => `source-${index}`);
    let active = 0;
    let maximumActive = 0;
    const request = await buildRendererValidationRequest(
      validationInput(selectedSourceObjectIds),
      REQUEST_ID,
      {
        assertContainedRegularFile: async () => {
          active += 1;
          maximumActive = Math.max(maximumActive, active);
          await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
          active -= 1;
        },
      }
    );

    expect(maximumActive).toBe(16);
    expect(active).toBe(0);
    expect(request.items.map((item) => item.sourceObjectId)).toEqual(selectedSourceObjectIds);
  });

  it('reports the first path failure by input order rather than completion order', async () => {
    const input = validationInput(['source-0', 'source-1']);
    await expect(
      buildRendererValidationRequest(input, REQUEST_ID, {
        assertContainedRegularFile: async (_workspacePath, path) => {
          if (path.endsWith('0.txt')) {
            await new Promise((resolvePromise) => setTimeout(resolvePromise, 20));
            throw new Error('first path failed');
          }
          throw new Error('second path failed sooner');
        },
      })
    ).rejects.toThrow('first path failed');
  });

  it('validates all surfaces in the main process without an open BrowserWindow and isolates failures', async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'benchling-main-render-validation-'));
    try {
      await mkdir(join(workspaceRoot, 'Notebook', '.forge'), { recursive: true });
      await mkdir(join(workspaceRoot, 'Proteins'), { recursive: true });

      const sequence: AnnotatedSequence = {
        id: 'seq-1',
        name: 'pTest',
        sequence: 'ATGGCCATTGTAATGGGCCGCTGAAAGGGTGCCCGATAG',
        length: 39,
        isCircular: true,
        annotations: [],
      };
      await writeFile(join(workspaceRoot, 'sequence.gb'), serializeGenBank(sequence), 'utf8');

      const notebookIdentity = { id: 'notebook-1', title: 'Notebook', formatVersion: 2 };
      await writeFile(
        join(workspaceRoot, 'Notebook', '.forge', 'notebook.json'),
        JSON.stringify(
          buildNotebookPackageMetadata({ ...notebookIdentity, markdownFileName: 'Notebook.md' })
        ),
        'utf8'
      );
      const serializedNotebook = serializeNotebookMarkdown({
        identity: notebookIdentity,
        content: {
          type: 'doc',
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: 'Main-process validated note' }] },
          ],
        },
        roots: { workspaceRoot, packageRoot: join(workspaceRoot, 'Notebook') },
      });
      await writeFile(join(workspaceRoot, 'Notebook', 'Notebook.md'), serializedNotebook.markdown, 'utf8');
      for (const payload of serializedNotebook.payloads) {
        const payloadPath = join(workspaceRoot, 'Notebook', payload.relativePath);
        await mkdir(dirname(payloadPath), { recursive: true });
        await writeFile(payloadPath, payload.content, 'utf8');
      }

      await writeFile(join(workspaceRoot, 'Proteins', 'protein.faa'), '>prot-1 Protein\nMKTV\n', 'utf8');
      await writeFile(
        join(workspaceRoot, 'protocol.dnaforge-protocol.json'),
        JSON.stringify({
          schema: 'dnaforge.protocol.v1',
          kind: 'protocol',
          id: 'protocol-1',
          title: 'Cloning protocol',
          version: { sourceVersionId: 'v1' },
          inputs: [],
          outputs: [],
          steps: [
            {
              id: 'step-1',
              ordinal: 1,
              title: 'Digest',
              content: {
                type: 'doc',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Incubate at 37C.' }] }],
              },
            },
          ],
        }),
        'utf8'
      );
      await writeFile(
        join(workspaceRoot, 'artifact.md'),
        '# Preserved\n\n> **Native conversion exception**\n\nFallback text.\n',
        'utf8'
      );
      await writeFile(
        join(workspaceRoot, 'report.html'),
        '<!doctype html><html><body><script>throw new Error("must not run")</script><figure><figcaption>Report</figcaption></figure></body></html>',
        'utf8'
      );
      await writeFile(join(workspaceRoot, 'notes.txt'), 'Plain text notes', 'utf8');
      await writeFile(join(workspaceRoot, 'broken.faa'), '>broken\n   \n', 'utf8');
      await writeFile(
        join(workspaceRoot, 'registry.json'),
        JSON.stringify({
          kind: 'waypoint.benchling-registry-projection',
          version: 2,
          converterId: 'benchling-registry-v1',
          destinationWorkspaceId: 'workspace-1',
          schemas: [
            {
              sourceRevisionId: 'rev-1',
              destinationSchemaId: 'schema-1',
              destinationSchemaRevisionId: 'dest-rev-1',
              materialization: {
                defineSchema: {
                  id: 'schema-1',
                  fields: [
                    { key: 'benchling_source_object_id', label: 'Source ID', type: 'text', required: true },
                  ],
                },
              },
            },
          ],
          relationshipTypes: [],
          records: [
            {
              sourceObjectId: 'src-staged-lims',
              destinationEntityId: 'dest-staged-lims',
              sourceSchemaRevisionId: 'rev-1',
              desiredRegistryId: 'REG-1',
              materialization: {
                registerEntity: {
                  id: 'dest-staged-lims',
                  kind: 'plasmid',
                  name: 'Staged plasmid',
                  schemaRevisionId: 'dest-rev-1',
                  registrationStatus: 'registered',
                  fields: { benchling_source_object_id: 'src-staged-lims' },
                },
              },
            },
          ],
          excludedSources: [],
        }),
        'utf8'
      );

      const strainSource = {
        id: 'src-catalog',
        stableId: 'bfi_STRAIN01',
        sourceType: 'strain',
        name: 'Strain A',
        metadata: {},
        content: {
          kind: 'benchling_strain',
          displayName: 'Strain A',
          fields: [{ label: 'Genotype', value: 'deltaX', position: 0 }],
        },
      } as SourceObject;

      const receipts: ProjectionReceipt[] = [
        { ...receipt('src-seq', 0), destinationPath: 'sequence.gb', destinationObjectId: 'dest-seq' },
        { ...receipt('src-note', 1), destinationPath: 'Notebook/.forge/notebook.json', destinationObjectId: 'dest-note' },
        { ...receipt('src-prot', 2), destinationPath: 'Proteins/protein.faa', destinationObjectId: 'dest-prot' },
        { ...receipt('src-doc', 3), destinationPath: 'protocol.dnaforge-protocol.json', destinationObjectId: 'dest-doc' },
        {
          ...receipt('src-art', 4),
          destinationPath: 'artifact.md',
          destinationObjectId: 'dest-art',
          projection: 'artifact',
          converterId: 'benchling-artifact-card',
        },
        { ...receipt('src-html', 5), destinationPath: 'report.html', destinationObjectId: 'dest-html' },
        { ...receipt('src-txt', 6), destinationPath: 'notes.txt', destinationObjectId: 'dest-txt' },
        {
          ...receipt('src-staged-lims', 7),
          destinationPath: 'registry.json',
          destinationObjectId: 'dest-staged-lims',
          converterId: 'benchling-registry-v1',
        },
        {
          ...receipt('src-catalog', 8),
          destinationObjectId: 'dest-catalog',
          destination: {
            kind: 'catalog-record',
            parentRelativePath: '',
            displayName: 'Strain A',
            catalogType: 'sample',
            presentationKind: 'strain',
          },
          nativeRepresentation: 'strain',
          catalogPayload: {
            sourceObjectId: strainSource.id,
            providerStableId: strainSource.stableId,
            sourceType: strainSource.sourceType,
            name: strainSource.name,
            registryId: null,
            metadata: strainSource.metadata,
            content: strainSource.content,
          },
        } as ProjectionReceipt,
        { ...receipt('src-broken', 9), destinationPath: 'broken.faa', destinationObjectId: 'dest-broken' },
      ];

      const progress: Array<{ completed: number; total: number }> = [];
      const validator = createRendererMigrationRenderValidator(() => null);
      const checks = await validator({
        run: {
          id: 'migration-run-1',
          workspaceId: 'workspace-1',
          workspacePath: workspaceRoot,
          createdAt: '2026-08-29T12:00:00.000Z',
        } as MigrationRun,
        sourceObjects: [strainSource],
        receipts,
        resolutions: [],
        selectedSourceObjectIds: receipts.map((entry) => entry.sourceObjectId),
        onProgress: (update) => progress.push(update),
      });

      expect(checks.filter((check) => check.sourceObjectId !== 'src-broken')).toEqual(
        receipts
          .filter((entry) => entry.sourceObjectId !== 'src-broken')
          .map((entry) => ({ sourceObjectId: entry.sourceObjectId, passed: true }))
      );
      expect(checks.find((check) => check.sourceObjectId === 'src-broken')).toMatchObject({
        sourceObjectId: 'src-broken',
        passed: false,
      });
      expect(progress).toEqual([
        { completed: 0, total: receipts.length },
        { completed: receipts.length, total: receipts.length },
      ]);
    } finally {
      await rm(workspaceRoot, { recursive: true, force: true });
    }
  });

  it('terminates a stalled validation worker on timeout and fails closed without hanging', async () => {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'benchling-main-render-timeout-'));
    try {
      await writeFile(join(workspaceRoot, 'notes.txt'), 'Hello', 'utf8');
      const terminate = vi.fn(async () => 0);
      const createWorker = (): Worker => {
        const fake = new EventEmitter() as unknown as Worker;
        fake.postMessage = vi.fn();
        fake.terminate = terminate;
        return fake;
      };
      const validator = createRendererMigrationRenderValidator(() => null, {
        timeoutMs: 25,
        createWorker,
      });
      const checks = await validator({
        run: {
          id: 'migration-run-1',
          workspaceId: 'workspace-1',
          workspacePath: workspaceRoot,
        } as MigrationRun,
        sourceObjects: [],
        receipts: [{ ...receipt('src-txt', 0), destinationPath: 'notes.txt' }],
        resolutions: [],
        selectedSourceObjectIds: ['src-txt'],
      });
      expect(terminate).toHaveBeenCalledOnce();
      expect(checks).toEqual([
        {
          sourceObjectId: 'src-txt',
          passed: false,
          message: 'Destination render validation failed closed: Destination render validation timed out.',
        },
      ]);
    } finally {
      await rm(workspaceRoot, { recursive: true, force: true });
    }
  });
});

function validationInput(selectedSourceObjectIds: string[]) {
  return {
    run: {
      id: 'migration-run-1',
      workspaceId: 'workspace-1',
      workspacePath: '/workspace',
    } as MigrationRun,
    sourceObjects: [],
    receipts: selectedSourceObjectIds.map(receipt),
    resolutions: [],
    selectedSourceObjectIds,
  };
}

function receipt(sourceObjectId: string, index: number): ProjectionReceipt {
  return {
    id: `receipt-${index}`,
    runId: 'migration-run-1',
    sourceObjectId,
    destinationObjectId: `destination-${index}`,
    destinationPath: `Benchling Imports/Text/object-${index}/object-${index}.txt`,
    projection: 'native',
    converterId: 'benchling-text-v1',
    converterVersion: '1',
    sourceHash: 'a'.repeat(64),
    destinationHash: 'b'.repeat(64),
    warnings: [],
    exception: null,
    createdAt: '2026-08-25T00:00:00.000Z',
  };
}
