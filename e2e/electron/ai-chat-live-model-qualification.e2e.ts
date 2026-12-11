// @electron-lane linux
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { basename, join, relative, sep } from 'node:path';

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { notebookPackagePaths } from '../../apps/desktop/src/db/notebook-package';
import { expect, test } from './electron-fixtures';
import {
  approveExpectedToolMutations,
  createTextSSE,
  createToolCallSSE,
  sendWhenReady,
  setupCapturingToolLLM,
} from './helpers/ai-tool-call-mock';
import {
  collectQualificationProjection,
  collectQualificationProjectionWithDiagnostics,
  type QualificationProjection,
  type QualificationRoot,
} from './helpers/ai-chat-live-model-qualification';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { openQualificationMutationTarget } from './helpers/hosted-qualification-target';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';
import { sequenceFixtureCatalogPath } from './helpers/workspace-file-tree-readiness';
import { listAllTools } from './helpers/mcp-tool-list';

const PDB_3OAA = readFileSync(
  join(__dirname, '../../test-fixtures/structure-complexes/rcsb/3OAA.pdb'),
  'utf8'
);
const PDB_3OAA_CHAIN_A = [
  'HEADER    3OAA CHAIN A — E2E-2307 QUALIFICATION TRIPWIRE',
  ...PDB_3OAA.split(/\r?\n/u).filter(
    (line) => (line.startsWith('ATOM  ') || line.startsWith('HETATM')) && line[21] === 'A'
  ),
  'TER',
  'END',
  '',
].join('\n');

const QUALIFICATION_PROTEIN = 'MSTNPKPQRKTKRNTNRRPQDVKFPGGGQIVGGV';

function projectionWithToolSummaries(projection: QualificationProjection): QualificationProjection {
  return {
    ...projection,
    toolCalls: projection.toolCalls.map(({ name, status }) => ({ name, status })),
  };
}

function materializedReferencesFor(referenceKeys: readonly string[]) {
  return referenceKeys.map((referenceKey) => ({
    referenceId: expect.stringMatching(/^[a-f0-9-]{36}$/u),
    referenceKey,
  }));
}

async function openFreshConversation(
  page: import('@playwright/test').Page,
  workspacePath: string
): Promise<string> {
  const conversationId = await page.evaluate(async (path) => {
    const app = window as unknown as {
      __chatStore: {
        getState: () => {
          newConversation: (workspacePath: string | null) => Promise<string>;
        };
      };
      __test: {
        getCanvasStore: () => { openChatTab: (id: string) => unknown };
      };
    };
    const id = await app.__chatStore.getState().newConversation(path);
    app.__test.getCanvasStore().openChatTab(id);
    return id;
  }, workspacePath);
  await expect(page.getByTestId('ai-input')).toBeEditable({ timeout: 30_000 });
  return conversationId;
}

async function openSequenceDocument(
  page: import('@playwright/test').Page,
  sourcePath: string
): Promise<string> {
  await page.waitForFunction(
    () => !!(window as unknown as DesktopTestWindow).__test?.openFileAndGetDocument,
    null,
    {
      timeout: 30_000,
    }
  );
  const opened = await page.evaluate(
    async (path) => (window as unknown as DesktopTestWindow).__test.openFileAndGetDocument(path),
    sourcePath
  );
  if (!opened?.documentId) throw new Error(`Failed to resolve sequence document for ${sourcePath}`);
  await expect(page.locator('[data-testid="sequence-viewer-container"]').first()).toBeVisible({
    timeout: 30_000,
  });
  return opened.documentId as string;
}

async function waitForTerminalTurn(
  page: import('@playwright/test').Page,
  conversationId: string
): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(async (id) => {
          const rows = await (
            window as unknown as {
              electronAPI: {
                db: {
                  select: (sql: string, params: unknown[]) => Promise<Array<{ status: string }>>;
                };
              };
            }
          ).electronAPI.db.select(
            `SELECT status
               FROM chat_turns
              WHERE conversation_id = ?
              ORDER BY started_at DESC
              LIMIT 1`,
            [id]
          );
          return rows[0]?.status ?? 'missing';
        }, conversationId),
      { timeout: 45_000, message: 'qualification tripwire turn never reached terminal state' }
    )
    .toBe('completed');
}

test.describe('AI chat live-model qualification collector', () => {
  test('opens the packaged canary mutation target through Explorer with logical identity', async ({
    page,
    workspace,
  }) => {
    await openQualificationMutationTarget(page, workspace.dir);
  });

  test('@tripwire records the real SQLite, rendered-chip, tool, and activation projections', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(90_000);
    const documentId = await openSequenceDocument(page, workspace.gbFile);
    const conversationId = await openFreshConversation(page, workspace.dir);
    const catalogPath = relative(
      workspace.dir,
      sequenceFixtureCatalogPath(workspace.dir, workspace.gbFile)
    )
      .split(sep)
      .join('/');
    await setupCapturingToolLLM(page, [
      createToolCallSSE([
        {
          name: 'create_reference',
          input: {
            entityType: 'sequence_region',
            displayLabel: 'pUC19 bases 120–240',
            documentId,
            deepLinkParams: { start: 120, end: 240 },
          },
        },
      ]),
      createTextSSE('I created the requested durable pUC19 range reference.'),
    ]);

    await sendWhenReady(page, 'Create one clickable reference to bases 120–240 of pUC19.');
    await approveExpectedToolMutations(page, ['create_reference']);
    await waitForTerminalTurn(page, conversationId);
    await expect(page.locator('[data-testid^="ref-chip-"]')).toHaveCount(1, {
      timeout: 30_000,
    });

    const roots: QualificationRoot[] = [
      {
        id: 'root-a',
        name: basename(workspace.dir),
        path: workspace.dir,
      },
    ];
    const collected = await collectQualificationProjectionWithDiagnostics(
      page,
      conversationId,
      roots
    );
    const projection = collected.projection;
    const expectedKeys = [`sequence_region|root-a/${catalogPath}|120..240`];

    expect(projectionWithToolSummaries(projection), collected.diagnostics.join('\n')).toEqual({
      databaseReferenceKeys: expectedKeys,
      messageReferenceKeys: expectedKeys,
      renderedReferenceKeys: expectedKeys,
      activatedReferenceKeys: expectedKeys,
      toolCalls: [{ name: 'create_reference', status: 'completed' }],
      visibleErrorCount: 0,
      materializedReferences: materializedReferencesFor(expectedKeys),
    });
    expect(projection.toolCalls[0]).toMatchObject({
      name: 'create_reference',
      status: 'completed',
      callId: expect.any(String),
      messageId: expect.any(String),
      referenceIds: [expect.stringMatching(/^[a-f0-9-]{36}$/u)],
      input: {
        json: expect.stringContaining('sequence_region'),
        sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
        truncated: false,
      },
      output: {
        json: expect.stringContaining('referenceId'),
        sha256: expect.stringMatching(/^[a-f0-9]{64}$/u),
        truncated: false,
      },
    });
    await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 30_000 });
  });

  test('@tripwire resolves and activates an annotation through viewer-owned selection state', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(90_000);
    const documentId = await openSequenceDocument(page, workspace.gbFile);
    const conversationId = await openFreshConversation(page, workspace.dir);
    const catalogPath = relative(
      workspace.dir,
      sequenceFixtureCatalogPath(workspace.dir, workspace.gbFile)
    )
      .split(sep)
      .join('/');
    await setupCapturingToolLLM(page, [
      createToolCallSSE([
        {
          name: 'create_reference',
          input: {
            entityType: 'annotation',
            displayLabel: 'lac operator',
            documentId,
            featureName: 'lac operator',
          },
        },
      ]),
      createTextSSE('I created the exact lac operator annotation reference.'),
    ]);

    await sendWhenReady(page, 'Create one clickable reference to the lac operator annotation.');
    await approveExpectedToolMutations(page, ['create_reference']);
    await waitForTerminalTurn(page, conversationId);
    await expect(page.locator('[data-testid^="ref-chip-"]')).toHaveCount(1, {
      timeout: 30_000,
    });

    const roots: QualificationRoot[] = [
      {
        id: 'root-a',
        name: basename(workspace.dir),
        path: workspace.dir,
      },
    ];
    const collected = await collectQualificationProjectionWithDiagnostics(
      page,
      conversationId,
      roots
    );
    const projection = collected.projection;
    const expectedKeys = [`annotation|root-a/${catalogPath}|lac operator`];

    expect(projectionWithToolSummaries(projection), collected.diagnostics.join('\n')).toEqual({
      databaseReferenceKeys: expectedKeys,
      messageReferenceKeys: expectedKeys,
      renderedReferenceKeys: expectedKeys,
      activatedReferenceKeys: expectedKeys,
      toolCalls: [{ name: 'create_reference', status: 'completed' }],
      visibleErrorCount: 0,
      materializedReferences: materializedReferencesFor(expectedKeys),
    });
  });

  test('@tripwire opens file-backed notebook and alignment chips as exact text artifacts', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(90_000);
    mkdirSync(join(workspace.dir, 'notebooks'), { recursive: true });
    mkdirSync(join(workspace.dir, 'alignments'), { recursive: true });
    writeFileSync(
      join(workspace.dir, 'notebooks', 'qualification.md'),
      '# Qualification notebook\n\nExact file-backed reference.\n'
    );
    const adoptedNotebook = notebookPackagePaths(join(workspace.dir, 'notebooks', 'qualification'));
    await expect
      .poll(() => readFile(adoptedNotebook.metaPath, 'utf8').catch(() => ''), { timeout: 30_000 })
      .toContain('waypoint.notebook.v1');
    await expect
      .poll(() => readFile(adoptedNotebook.markdownPath, 'utf8').catch(() => ''))
      .toContain('Exact file-backed reference.');
    writeFileSync(
      join(workspace.dir, 'alignments', 'pUC19-vs-variant.aln'),
      'CLUSTAL W\n\npUC19     ATGCATGC\nvariant   ATGCATGT\n'
    );

    const conversationId = await openFreshConversation(page, workspace.dir);
    await setupCapturingToolLLM(page, [
      createToolCallSSE([
        {
          name: 'create_reference',
          input: {
            entityType: 'notebook',
            displayLabel: 'qualification.md',
            filePath: 'notebooks/qualification/qualification.md',
          },
        },
        {
          name: 'create_reference',
          input: {
            entityType: 'alignment',
            displayLabel: 'pUC19-vs-variant.aln',
            filePath: 'alignments/pUC19-vs-variant.aln',
          },
        },
      ]),
      createTextSSE('I created the exact notebook and alignment file references.'),
    ]);

    await sendWhenReady(page, 'Create notebook and alignment references in that order.');
    await approveExpectedToolMutations(page, ['create_reference', 'create_reference']);
    await waitForTerminalTurn(page, conversationId);
    await expect(page.locator('[data-testid^="ref-chip-"]')).toHaveCount(2, {
      timeout: 30_000,
    });

    const roots: QualificationRoot[] = [
      {
        id: 'root-a',
        name: basename(workspace.dir),
        path: workspace.dir,
      },
    ];
    const projection = await collectQualificationProjection(page, conversationId, roots);
    const expectedKeys = [
      'notebook|root-a/notebooks/qualification/qualification.md',
      'alignment|root-a/alignments/pUC19-vs-variant.aln',
    ];

    expect(projectionWithToolSummaries(projection)).toEqual({
      databaseReferenceKeys: expectedKeys,
      messageReferenceKeys: expectedKeys,
      renderedReferenceKeys: expectedKeys,
      activatedReferenceKeys: expectedKeys,
      toolCalls: [
        { name: 'create_reference', status: 'completed' },
        { name: 'create_reference', status: 'completed' },
      ],
      visibleErrorCount: 0,
      materializedReferences: materializedReferencesFor(expectedKeys),
    });
  });

  test('@tripwire activates real assembly, protein, and structure targets from one response', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);
    const conversationId = await openFreshConversation(page, workspace.dir);
    const stagedReferences = await page.evaluate(
      async ({ conversation, pdb, proteinSequence, workspaceRoot }) => {
        type Design = { id: string; constructId?: string; name: string; [key: string]: unknown };
        type DesignStore = {
          designs: Record<string, Design>;
          createDesign: (name: string) => string;
          deleteDesign: (id: string) => void;
          upsertDesignFromArtifact: (design: Design) => void;
        };
        type EntityReference = { id: string; [key: string]: unknown };
        const app = window as unknown as {
          __chatStore: {
            getState: () => {
              setPendingDraft: (draft: {
                text: string;
                references: EntityReference[];
                conversationId: string;
              }) => void;
            };
          };
          __test: {
            getDesignStore: () => DesignStore;
            createDesignArtifactForTest: (input: {
              workspaceRoot: string;
              design: Design;
            }) => Promise<{ artifact: unknown; binding: unknown }>;
            registerStructureDataForTest: (
              structureId: string,
              data: string,
              label: string
            ) => Promise<string>;
            createEntityReferenceForTest: (input: {
              entityType: string;
              displayLabel: string;
              locator: string;
              deepLinkParams: Record<string, unknown> | null;
              data: Record<string, unknown> | null;
              source: string;
              workspaceRootPath?: string | null;
            }) => Promise<EntityReference>;
          };
        };

        const temporaryId = app.__test.getDesignStore().createDesign('qualification-assembly-1');
        const createdDesign = app.__test.getDesignStore().designs[temporaryId];
        if (!createdDesign) throw new Error('temporary qualification assembly disappeared');
        app.__test.getDesignStore().upsertDesignFromArtifact({
          ...createdDesign,
          id: 'qualification-assembly-1',
          constructId: 'qualification-assembly-1-construct',
          name: 'qualification-assembly-1',
        });
        app.__test.getDesignStore().deleteDesign(temporaryId);
        const design = app.__test.getDesignStore().designs['qualification-assembly-1'];
        if (!design) throw new Error('qualification assembly disappeared before save');
        const saved = await app.__test.createDesignArtifactForTest({ workspaceRoot, design });
        if (!saved.artifact || !saved.binding)
          throw new Error('qualification assembly was not saved');

        const [project] = await window.electronAPI.db.select<Array<{ id: number }>>(
          'SELECT id FROM workspaces WHERE path = ?',
          [workspaceRoot]
        );
        if (!project) throw new Error('The qualification protein requires its owning project.');
        const protein = await window.electronAPI.lims.registerEntity({
          id: 'qualification-protein-1',
          kind: 'protein',
          name: 'qualification protein',
          workspaceId: project.id,
          fields: {
            sequence: {
              mode: 'inline',
              bases: proteinSequence,
              length: proteinSequence.length,
            },
          },
        });
        if (protein.workspaceId !== project.id)
          throw new Error('The qualification protein was saved to a different project.');
        await app.__test.registerStructureDataForTest('PDB:3OAA', pdb, '3OAA A:57/A:102/A:195');

        const residues = [
          { chain: 'A', authSeqId: 57, labelCompId: 'GLY' },
          { chain: 'A', authSeqId: 102, labelCompId: 'GLY' },
          { chain: 'A', authSeqId: 195, labelCompId: 'TYR' },
        ];
        const structureReference = await app.__test.createEntityReferenceForTest({
          entityType: 'structure',
          displayLabel: '3OAA A:57/A:102/A:195',
          locator: 'entity://structure/PDB:3OAA',
          deepLinkParams: {
            highlightGroups: [
              {
                id: 'qualification-structure-selection',
                label: '3OAA A:57/A:102/A:195',
                renderMode: 'selection',
                selections: [
                  {
                    chain: 'A',
                    authAsymId: 'A',
                    ranges: [
                      [57, 57],
                      [102, 102],
                      [195, 195],
                    ],
                  },
                ],
                visible: true,
              },
            ],
          },
          data: {
            schemaVersion: 2,
            kind: 'structure',
            label: '3OAA A:57/A:102/A:195',
            locator: { path: 'PDB:3OAA' },
            coordinateSystem: 'auth_seq_id-1-indexed-inclusive',
            sourceVersion: 0,
            measured: {
              structureRef: 'PDB:3OAA',
              residueCount: 3,
              regionCount: 3,
              disjoint: true,
              selections: [
                {
                  chain: 'A',
                  authAsymId: 'A',
                  regions: [
                    { start: 57, end: 57 },
                    { start: 102, end: 102 },
                    { start: 195, end: 195 },
                  ],
                },
              ],
              residues: residues.map((residue) => ({
                ...residue,
                authAsymId: 'A',
                oneLetterCode: null,
                identityStatus: 'known',
              })),
              residueOmittedCount: 0,
              residueIdentities: residues,
              residueIdentityKnownCount: 3,
              residueIdentityUnknownCount: 0,
              residueIdentityOmittedCount: 0,
              visibleRepresentations: [],
            },
            fileText: {
              structureLabel: {
                value: '3OAA A:57/A:102/A:195',
                trust: 'untrusted-data',
              },
            },
            bases: 'never',
            fetch: { tools: [] },
          },
          source: 'user',
        });
        const assemblyReference = await app.__test.createEntityReferenceForTest({
          entityType: 'assembly',
          displayLabel: 'qualification-assembly-1',
          locator: 'entity://assembly/qualification-assembly-1',
          deepLinkParams: null,
          data: null,
          source: 'user',
          workspaceRootPath: workspaceRoot,
        });
        app.__chatStore.getState().setPendingDraft({
          text: '',
          references: [structureReference, assemblyReference],
          conversationId: conversation,
        });
        return { structureReference, assemblyReference };
      },
      {
        conversation: conversationId,
        pdb: PDB_3OAA_CHAIN_A,
        proteinSequence: QUALIFICATION_PROTEIN,
        workspaceRoot: workspace.dir,
      }
    );

    await expect(
      page.getByTestId(`ref-chip-${stagedReferences.structureReference.id}`)
    ).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId(`ref-chip-${stagedReferences.assemblyReference.id}`)).toBeVisible(
      {
        timeout: 15_000,
      }
    );
    await setupCapturingToolLLM(page, [
      createToolCallSSE([
        {
          name: 'create_reference',
          input: {
            entityType: 'assembly',
            displayLabel: 'qualification-assembly-1',
            selection: {
              kind: 'existing_reference',
              referenceId: stagedReferences.assemblyReference.id,
            },
          },
        },
        {
          name: 'create_reference',
          input: {
            entityType: 'protein',
            displayLabel: 'qualification protein',
            locator: 'entity://protein/qualification-protein-1',
          },
        },
        {
          name: 'create_reference',
          input: {
            entityType: 'structure',
            displayLabel: '3OAA A:57/A:102/A:195',
            selection: {
              kind: 'existing_reference',
              referenceId: stagedReferences.structureReference.id,
            },
          },
        },
      ]),
      createTextSSE('I returned the exact assembly, protein, and structure references.'),
    ]);

    await sendWhenReady(page, 'Return the assembly, protein, and structure references in order.');
    await approveExpectedToolMutations(page, [
      'create_reference',
      'create_reference',
      'create_reference',
    ]);
    await waitForTerminalTurn(page, conversationId);
    await expect(page.locator('[data-testid^="ref-chip-"]:visible')).toHaveCount(5, {
      timeout: 30_000,
    });

    const roots: QualificationRoot[] = [
      {
        id: 'root-a',
        name: basename(workspace.dir),
        path: workspace.dir,
      },
    ];
    const collected = await collectQualificationProjectionWithDiagnostics(
      page,
      conversationId,
      roots
    );
    const projection = collected.projection;
    const expectedKeys = [
      'assembly|qualification-assembly-1',
      'protein|qualification-protein-1',
      'structure|PDB:3OAA|A:57:GLY,A:102:GLY,A:195:TYR',
    ];

    expect(projectionWithToolSummaries(projection), collected.diagnostics.join('\n')).toEqual({
      databaseReferenceKeys: expectedKeys,
      messageReferenceKeys: expectedKeys,
      renderedReferenceKeys: expectedKeys,
      activatedReferenceKeys: expectedKeys,
      toolCalls: [
        { name: 'create_reference', status: 'completed' },
        { name: 'create_reference', status: 'completed' },
        { name: 'create_reference', status: 'completed' },
      ],
      visibleErrorCount: 0,
      materializedReferences: materializedReferencesFor(expectedKeys),
    });
  });

  test('the real CLI/MCP route rejects identity-incomplete regions and persists exact ranges', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(90_000);
    const documentId = await openSequenceDocument(page, workspace.gbFile);
    await expect
      .poll(() => page.evaluate(() => window.electronAPI.config.getSidecarStatus()), {
        timeout: 60_000,
        intervals: [250, 500, 1_000],
      })
      .toBe('ready');

    const client = new Client({ name: 'e2e2307-reference-identity-e2e', version: '0.0.0' });
    await client.connect(await createElectronMcpStdioTransport(page));
    try {
      const tools = await listAllTools(client);
      const createReference = tools.tools.find((tool) => tool.name === 'create_reference');
      const inputProperties = createReference?.inputSchema.properties as
        | Record<string, { properties?: Record<string, unknown> }>
        | undefined;
      expect(Object.keys(inputProperties?.deepLinkParams?.properties ?? {}).sort()).toEqual([
        'bindingEnd',
        'bindingStart',
        'end',
        'featureName',
        'start',
        'wraps',
      ]);

      const incomplete = await client.callTool({
        name: 'create_reference',
        arguments: {
          entityType: 'sequence_region',
          displayLabel: 'identity-incomplete range',
          documentId,
        },
      });
      expect(incomplete.isError, JSON.stringify(incomplete)).toBe(true);

      const complete = await client.callTool({
        name: 'create_reference',
        arguments: {
          entityType: 'sequence_region',
          displayLabel: 'bases 120–240',
          documentId,
          deepLinkParams: { start: 120, end: 240 },
        },
      });
      expect(complete.isError, JSON.stringify(complete)).not.toBe(true);
      expect(complete.structuredContent, JSON.stringify(complete)).toMatchObject({ ok: true });
      const referenceId = (
        complete.structuredContent as { ok: true; result: { referenceId: string } }
      ).result.referenceId;
      const rows = await page.evaluate(async (id) => {
        return window.electronAPI.db.select<
          Array<{ entity_type: string; deep_link_params: string | null }>
        >('SELECT entity_type, deep_link_params FROM entity_references WHERE id = ?', [id]);
      }, referenceId);
      expect(rows).toEqual([
        {
          entity_type: 'sequence_region',
          deep_link_params: JSON.stringify({ start: 120, end: 240 }),
        },
      ]);
    } finally {
      await client.close();
    }
  });
});
