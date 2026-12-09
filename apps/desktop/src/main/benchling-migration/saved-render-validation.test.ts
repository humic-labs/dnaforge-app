import { describe, expect, it, vi } from 'vitest';
import {
  BENCHLING_MIGRATION_RENDER_VALIDATION_VERSION,
  type MigrationRenderValidationItem,
  type MigrationRenderValidationRequest,
} from '../../shared/benchling-migration-render-validation';
import { validateMigrationRenderRequestInMain } from './main-render-validation';
import { buildNotebookPackageMetadata } from '../../shared/notebook-package';
import { serializeNotebookMarkdown } from '../../shared/notebook-markdown-codec';

const REQUEST_ID = '123e4567-e89b-42d3-a456-426614174000';

describe('saved import destination validation', () => {
  it.each([false, true])(
    'validates canonical Markdown instead of an empty metadata projection (damaged=%s)',
    async (damaged) => {
      const files = new Map<string, string>();
      const request = requestFor([
        item(
          'source-notebook',
          'destination-notebook',
          'Notebook/.forge/notebook.json',
          'notebook'
        ),
      ]);
      const identity = { id: 'notebook-1', title: 'Notebook', formatVersion: 2 };
      files.set(
        '/ws/Notebook/.forge/notebook.json',
        JSON.stringify(
          buildNotebookPackageMetadata({ ...identity, markdownFileName: 'Notebook.md' })
        )
      );
      const serialized = serializeNotebookMarkdown({
        identity,
        content: {
          type: 'doc',
          content: [
            { type: 'paragraph', content: [{ type: 'text', text: 'Actual notebook body' }] },
          ],
        },
        roots: { workspaceRoot: '/ws', packageRoot: '/ws/Notebook' },
      });
      for (const payload of serialized.payloads)
        files.set(`/ws/Notebook/${payload.relativePath}`, payload.content);
      const mismatchedIdentity = serialized.markdown.replace(
        '"id":"notebook-1"',
        '"id":"different-notebook"'
      );
      if (mismatchedIdentity === serialized.markdown)
        throw new Error('Canonical notebook fixture identity was not found.');
      files.set('/ws/Notebook/Notebook.md', damaged ? mismatchedIdentity : serialized.markdown);
      const response = await validateMigrationRenderRequestInMain(request, {
        fs: fixtureFs(files),
      });
      expect(response.checks[0].passed, JSON.stringify(response.checks[0])).toBe(!damaged);
    }
  );

  it('isolates malformed legacy notebook metadata from other saved files', async () => {
    const files = new Map([
      ['/ws/Notebook/.forge/notebook.json', '{"schema":"wrong"}'],
      ['/ws/notes.txt', 'Ordinary notes'],
    ]);
    const request = requestFor([
      item('notebook', 'notebook-id', 'Notebook/.forge/notebook.json', 'notebook'),
      item('notes', 'notes-id', 'notes.txt', 'text'),
    ]);
    const response = await validateMigrationRenderRequestInMain(request, { fs: fixtureFs(files) });
    expect(response.checks.map(({ sourceObjectId, passed }) => [sourceObjectId, passed])).toEqual([
      ['notebook', false],
      ['notes', true],
    ]);
  });

  it('opens a catalog-only record through the native resolver without reading a file', async () => {
    const fs = { exists: vi.fn(), readFile: vi.fn(), readTextFile: vi.fn() };
    const request = {
      ...requestFor([]),
      items: [
        {
          sourceObjectId: 'strain-source',
          destinationObjectId: 'strain-destination',
          projection: 'native',
          converterId: 'benchling-native-v1',
          surface: 'lims_registry',
          catalogRecord: {
            kind: 'strain',
            name: 'Native strain',
            fields: {},
          },
        },
      ],
    } satisfies MigrationRenderValidationRequest;
    const response = await validateMigrationRenderRequestInMain(request, { fs });
    expect(response.checks).toEqual([
      { sourceObjectId: 'strain-source', surface: 'lims_registry', passed: true },
    ]);
    expect(fs.readFile).not.toHaveBeenCalled();
    expect(fs.readTextFile).not.toHaveBeenCalled();
  });

  it('rejects a catalog sequence that resolves to a file surface', async () => {
    const fs = { exists: vi.fn(), readFile: vi.fn(), readTextFile: vi.fn() };
    const request: MigrationRenderValidationRequest = {
      ...requestFor([]),
      items: [
        {
          sourceObjectId: 'catalog-sequence',
          destinationObjectId: 'catalog-id',
          projection: 'native',
          converterId: 'native-v2',
          surface: 'lims_registry',
          catalogRecord: {
            kind: 'dna_sequence',
            name: 'Not a catalog record',
            fields: {
              sequence: {
                mode: 'file',
                documentId: 'file-id',
                relPath: 'sequence.gb',
                topology: 'linear',
                length: 4,
              },
            },
          },
        },
      ],
    };
    const response = await validateMigrationRenderRequestInMain(request, { fs });
    expect(response.checks[0].passed).toBe(false);
    expect(fs.readFile).not.toHaveBeenCalled();
    expect(fs.readTextFile).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'validates custom record fields against their portable schema (malformed=%s)',
    async (malformed) => {
      const fs = { exists: vi.fn(), readFile: vi.fn(), readTextFile: vi.fn() };
      const request: MigrationRenderValidationRequest = {
        ...requestFor([]),
        items: [
          {
            sourceObjectId: 'custom-source',
            destinationObjectId: 'custom-destination',
            projection: 'native',
            converterId: 'benchling-native-registry-v1',
            surface: 'lims_registry',
            catalogRecord: {
              kind: 'custom_reagent',
              name: 'Reagent',
              fields: { amount: malformed ? 'invalid number' : 0 },
              schemaSnapshot: {
                schemaId: 'custom-reagent-schema',
                schemaRevisionId: 'custom-reagent-v1',
                name: 'custom_reagent',
                displayName: 'Reagent',
                baseKind: 'record',
                version: 1,
                fields: [
                  { key: 'amount', label: 'Amount', type: 'number' },
                  { key: 'missing', label: 'Missing source value', type: 'text', required: true },
                ],
              },
            },
          },
        ],
      };
      const response = await validateMigrationRenderRequestInMain(request, { fs });
      expect(response.checks[0]?.passed, JSON.stringify(response.checks)).toBe(!malformed);
      expect(fs.readFile).not.toHaveBeenCalled();
      expect(fs.readTextFile).not.toHaveBeenCalled();
    }
  );

  it('accepts the current fallback projection when its exception badge is present', async () => {
    const files = new Map([
      [
        '/ws/artifact.md',
        '# Unsupported object\n\n> **Native conversion exception**\n\nPreserved content.\n',
      ],
    ]);
    const request = requestFor([
      {
        ...item('source-artifact', 'destination-artifact', 'artifact.md', 'artifact'),
        projection: 'fallback',
        converterId: 'benchling-artifact-card',
      },
    ]);
    const response = await validateMigrationRenderRequestInMain(request, { fs: fixtureFs(files) });

    expect(response.checks.find((check) => check.sourceObjectId === 'source-artifact')).toEqual({
      sourceObjectId: 'source-artifact',
      surface: 'artifact',
      passed: true,
    });
  });

  it('validates in bounded parallel while preserving deterministic check order', async () => {
    const files = new Map(
      Array.from({ length: 40 }, (_, index) => [`/ws/text-${index}.txt`, `Text ${index}`] as const)
    );
    const fs = fixtureFs(files);
    let activeReads = 0;
    let maximumConcurrentReads = 0;
    const response = await validateMigrationRenderRequestInMain(textRequest(files.size), {
      fs: {
        ...fs,
        async readTextFile(path) {
          activeReads += 1;
          maximumConcurrentReads = Math.max(maximumConcurrentReads, activeReads);
          try {
            await new Promise((resolvePromise) => setTimeout(resolvePromise, 10));
            return await fs.readTextFile(path);
          } finally {
            activeReads -= 1;
          }
        },
      },
    });

    expect(maximumConcurrentReads).toBe(16);
    expect(activeReads).toBe(0);
    expect(response.checks.map((check) => check.sourceObjectId)).toEqual(
      Array.from({ length: files.size }, (_, index) => `source-text-${index}`)
    );
  });
});

function requestFor(items: MigrationRenderValidationItem[]): MigrationRenderValidationRequest {
  return {
    version: BENCHLING_MIGRATION_RENDER_VALIDATION_VERSION,
    requestId: REQUEST_ID,
    runId: 'migration-run-1',
    workspaceId: 'workspace-1',
    workspaceRoot: '/ws',
    items,
  };
}

function textRequest(count: number): MigrationRenderValidationRequest {
  return requestFor(
    Array.from({ length: count }, (_, index) =>
      item(`source-text-${index}`, `destination-text-${index}`, `text-${index}.txt`, 'text')
    )
  );
}

function item(
  sourceObjectId: string,
  destinationObjectId: string,
  destinationPath: string,
  surface: MigrationRenderValidationItem['surface']
): MigrationRenderValidationItem {
  return {
    sourceObjectId,
    destinationObjectId,
    destinationPath,
    projection: 'native',
    converterId: `converter-${surface}`,
    surface,
  };
}

function fixtureFs(files: Map<string, string>) {
  return {
    async readTextFile(path: string) {
      const content = files.get(path);
      if (content === undefined) throw new Error(`Missing fixture ${path}`);
      return content;
    },
    async readFile(path: string) {
      const content = files.get(path);
      if (content === undefined) throw new Error(`Missing fixture ${path}`);
      return new TextEncoder().encode(content);
    },
    exists: async (path: string) => files.has(path),
  };
}
