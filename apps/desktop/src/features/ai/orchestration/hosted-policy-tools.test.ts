import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { asSchema } from 'ai';
import { z } from 'zod';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import { useCanvasStore } from '../../canvas/store';
import { useDesignStore } from '../../design/public/store';
import {
  ALLOWED_RENDERER_TOOLS,
  rendererToolSdkInputSchema,
  type RendererToolDefinition,
} from '../../agent-bridge/renderer-tools';
import { mockUUID, resetCanvasStore } from '../tools/test-helpers';
import { useWorkspaceStore } from '../../../stores/workspaceStore';
import {
  createHostedPolicyTools,
  dispatchLocally,
  dispatchViaSidecar,
  hostedToolRequiresUserApproval,
  normalizeHostedRendererToolInput,
  toCanonicalHostedToolName,
  toHostedProviderToolName,
  SIDECAR_ROUTED_TOOLS,
} from './hosted-policy-tools';
import { TEST_AGENT_CALLER } from '../../../test/fixtures/agent-caller';
import { resolveCurrentAgentCaller } from '../../../services/agent-caller';
import { createCreateReferenceTool } from '../tools/create-reference';

const { confirmDialog, ensureDesignArtifact, resolveRendererToolAuthorizationSpy } = vi.hoisted(
  () => ({
    confirmDialog: vi.fn(async () => true),
    ensureDesignArtifact: vi.fn(async () => '/lab/project/designs/test.dnaforge-design.json'),
    resolveRendererToolAuthorizationSpy: vi.fn(),
  })
);
vi.mock('../../../components/confirm-dialog-store', () => ({ confirmDialog }));
vi.mock('../../design/materialize-design-artifact', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../../design/materialize-design-artifact')>();
  return { ...actual, ensureDesignArtifact };
});
vi.mock('../../../services/agent-caller', async () => {
  const { TEST_AGENT_CALLER } = await import('../../../test/fixtures/agent-caller');
  return { resolveCurrentAgentCaller: vi.fn(async () => TEST_AGENT_CALLER) };
});
vi.mock('../../agent-bridge/renderer-tools', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../agent-bridge/renderer-tools')>();
  resolveRendererToolAuthorizationSpy.mockImplementation(actual.resolveRendererToolAuthorization);
  return {
    ...actual,
    resolveRendererToolAuthorization: resolveRendererToolAuthorizationSpy,
  };
});

mockUUID();

it('publishes an explicit object type for every shared provider tool input', () => {
  const missing = Object.values(ALLOWED_RENDERER_TOOLS)
    .filter((definition) => definition.exposure.kind === 'shared')
    .flatMap((definition) => {
      const schema = asSchema(rendererToolSdkInputSchema(definition)).jsonSchema;
      return schema.type === 'object'
        ? []
        : [{ name: definition.name, rootKeys: Object.keys(schema), type: schema.type }];
    });
  expect(missing).toEqual([]);
});

it('keeps provider input alternatives below the root object', () => {
  const invalid = Object.values(ALLOWED_RENDERER_TOOLS)
    .filter((definition) => definition.exposure.kind === 'shared')
    .flatMap((definition) => {
      const schema = asSchema(rendererToolSdkInputSchema(definition)).jsonSchema;
      return ['anyOf', 'allOf', 'oneOf'].some((key) => key in schema) ? [definition.name] : [];
    });
  expect(invalid).toEqual([]);
});

it('preserves file document union branches, defaults and runtime refusals in provider schemas', async () => {
  const definition = ALLOWED_RENDERER_TOOLS.file_document;
  const projected = asSchema(rendererToolSdkInputSchema(definition));
  const validateJson = new AjvJsonSchemaValidator().getValidator(projected.jsonSchema);
  const valid = [
    { target: { path: '/lab/project/notes.py' }, operation: { kind: 'inspect' } },
    {
      target: { documentId: 'file-document:exact' },
      expectedRevision: 'revision-one',
      operation: { kind: 'replace-string', oldText: 'agent draft', newText: 'agent durable' },
    },
    { project: '/lab/project', operation: { kind: 'list-dirty' } },
    { tabId: 'legacy-tab', expectedRevision: 'revision-one', operation: { kind: 'save' } },
  ];
  for (const input of valid) {
    expect(validateJson(input).valid).toBe(true);
    const result = await projected.validate!(input);
    expect(result.success).toBe(true);
    if (result.success) expect(result.value).toEqual(definition.inputSchema.parse(input));
  }
  for (const input of [
    { operation: { kind: 'save' } },
    { target: { path: '/lab/project/notes.py' }, tabId: 'legacy-tab', operation: { kind: 'save' } },
    { target: { path: '/lab/project/notes.py' }, operation: { kind: 'not-an-operation' } },
    { target: { path: '/lab/project/notes.py' }, operation: { kind: 'inspect', offset: -1 } },
    {
      target: { path: '/lab/project/notes.py' },
      operation: { kind: 'replace-string', oldText: '', newText: 'replacement' },
    },
    { target: { path: '/lab/project/notes.py' }, operation: { kind: 'list-dirty' } },
    { project: '/lab/project', operation: { kind: 'save' } },
    {
      project: '/lab/project',
      expectedRevision: 'revision-one',
      operation: { kind: 'list-dirty' },
    },
    null,
    [],
  ]) {
    expect(definition.inputSchema.safeParse(input).success).toBe(false);
    expect((await projected.validate!(input)).success).toBe(false);
  }
});

it('does not narrow mixed object and primitive input unions', async () => {
  const schema = asSchema(
    rendererToolSdkInputSchema({
      ...ALLOWED_RENDERER_TOOLS.file_document,
      inputSchema: z.union([z.object({ query: z.string() }), z.literal('legacy')]),
    })
  );
  expect(schema.jsonSchema.type).toBeUndefined();
  expect((await schema.validate!('legacy')).success).toBe(true);
  expect((await schema.validate!({ query: 'value' })).success).toBe(true);
});

const folders = [{ path: '/lab/project', name: 'project', addedAt: 1 }];
const VALID_TICKET_EXPIRY = '2999-01-01T00:00:00.000Z';
const sharedRendererNames = Object.values(ALLOWED_RENDERER_TOOLS)
  .filter((definition) => definition.exposure.kind === 'shared')
  .map((definition) => definition.name);
describe('hosted agent policy tools', () => {
  it('advertises whole sequence references by stable document identity across tool transports', () => {
    const providerTool = createHostedPolicyTools(folders, {
      turnId: 'sequence-reference',
    }).create_reference;
    const description = providerTool.description;

    expect(description).toContain('whole sequence document');
    expect(description).toContain('entityType:"sequence"');
    expect(description).toContain('documentId');
    expect(description).toContain('resourceUri');
    expect(description).toContain('non-sequence workspace file or folder');
    expect(description).toBe(createCreateReferenceTool(folders).description);
  });

  it('derives managed-operation routing from the shared catalog', () => {
    expect([...SIDECAR_ROUTED_TOOLS].sort()).toEqual([
      'administration',
      'analyze_clone',
      'analyze_ngs_reads',
      'file_document',
      'import_review',
      'notebook_document',
      'operations.alignment-coverage-preparation.start',
      'operations.alignment-index-preparation.start',
      'operations.annotation.apply',
      'operations.annotation.inspect',
      'operations.genome-indexing.start',
      'operations.track-registration.start',
      'operations.variant-source-preparation.start',
      'project_history',
      'run_msa',
      'search_primer_matches',
      'search_workspace',
      'sequence_document',
      'start_variant_calls',
    ]);
    expect(
      ALLOWED_RENDERER_TOOLS['operations.alignment-coverage-preparation.start'].sidecarOrchestrated
    ).toBe(true);
    expect(
      ALLOWED_RENDERER_TOOLS['operations.alignment-index-preparation.start'].sidecarOrchestrated
    ).toBe(true);
    expect(ALLOWED_RENDERER_TOOLS['operations.annotation.inspect'].sidecarOrchestrated).toBe(true);
    expect(ALLOWED_RENDERER_TOOLS['operations.annotation.apply'].sidecarOrchestrated).toBe(true);
    expect(ALLOWED_RENDERER_TOOLS['operations.genome-indexing.start'].sidecarOrchestrated).toBe(
      true
    );
    expect(
      ALLOWED_RENDERER_TOOLS['operations.variant-source-preparation.start'].sidecarOrchestrated
    ).toBe(true);
    expect(ALLOWED_RENDERER_TOOLS.run_msa.sidecarOrchestrated).toBe(true);
    expect(ALLOWED_RENDERER_TOOLS.apply_annotation_output.sidecarOrchestrated).toBe(false);
  });
  it('normalizes gateway arguments with the same schema used for renderer execution', () => {
    const raw = {
      entityType: 'sequence',
      displayLabel: 'pUC19',
      documentId: 'sequence-document-puc19',
    };

    expect(normalizeHostedRendererToolInput('create_reference', raw)).toEqual({
      ...raw,
      deepLinkParams: {},
    });
    expect(() =>
      normalizeHostedRendererToolInput('create_reference', { ...raw, unexpected: true })
    ).toThrow(/schema validation/i);
    expect(normalizeHostedRendererToolInput('native_file_read', raw)).toBe(raw);
    expect(
      normalizeHostedRendererToolInput('external_xref', {
        provider: 'uniprot',
        external_id: 'P12345',
      })
    ).toEqual({ provider: 'uniprot', external_id: 'P12345' });
  });

  it('uses existing grants for ordinary mutations and preserves explicit finalization approval', () => {
    expect(hostedToolRequiresUserApproval('create_design')).toBe(false);
    expect(hostedToolRequiresUserApproval('revise_protocol_step')).toBe(false);
    expect(hostedToolRequiresUserApproval('remove_design_region')).toBe(false);
    expect(hostedToolRequiresUserApproval('create_primer')).toBe(false);
    expect(hostedToolRequiresUserApproval('classify_fasta')).toBe(false);
    expect(hostedToolRequiresUserApproval('finalize_paper_protocol')).toBe(true);
    expect(hostedToolRequiresUserApproval('finalize_design_assembly')).toBe(true);
    expect(hostedToolRequiresUserApproval('list_files')).toBe(false);
    expect(hostedToolRequiresUserApproval('not_a_tool')).toBe(true);
  });

  it('exposes every renderer tool through a collision-free provider-safe name', () => {
    const hosted = createHostedPolicyTools(folders, { turnId: 'turn-complete-catalog' });
    const expectedNames = sharedRendererNames.map(toHostedProviderToolName);

    expect(Object.keys(hosted).sort()).toEqual(expectedNames.sort());
    expect(Object.keys(hosted).every((name) => /^[a-zA-Z0-9_-]{1,128}$/.test(name))).toBe(true);
    expect(hosted.remove_design_region).toBeDefined();
    expect(hosted.assembly_set_editable_field).toBeDefined();
    expect(hosted.external_fetch).toBeDefined();
    expect(hosted.external_xref).toBeDefined();
    expect(hosted['external.fetch']).toBeUndefined();
    expect(hosted.run_msa).toBeDefined();
    expect(hosted.mol_open_drawer).toBeDefined();
    expect(toCanonicalHostedToolName('assembly_set_editable_field')).toBe(
      'assembly.setEditableField'
    );
    expect(toCanonicalHostedToolName('external_fetch')).toBe('external.fetch');
  });

  it('retains canonical names for the Hosted gateway ticket protocol', () => {
    const hosted = createHostedPolicyTools(folders, {
      turnId: 'turn-canonical-catalog',
      toolNameFormat: 'canonical',
    });

    expect(Object.keys(hosted).sort()).toEqual(sharedRendererNames.slice().sort());
    expect(hosted['assembly.setEditableField']).toBeDefined();
    expect(hosted['external.fetch']).toBeDefined();
  });

  beforeEach(() => {
    confirmDialog.mockReset().mockResolvedValue(true);
    vi.mocked(resolveCurrentAgentCaller).mockReset().mockResolvedValue(TEST_AGENT_CALLER);
    resolveRendererToolAuthorizationSpy.mockClear();
    resetCanvasStore();
    useWorkspaceStore.setState(useWorkspaceStore.getInitialState(), true);
    (globalThis as unknown as { electronAPI?: unknown }).electronAPI = {
      config: { getApiUrl: vi.fn(async () => 'http://127.0.0.1:8123') },
    };
  });

  afterEach(() => {
    delete (globalThis as unknown as { electronAPI?: unknown }).electronAPI;
    vi.unstubAllGlobals();
  });

  describe('local dispatch — the default transport ', () => {
    it('runs a read-only local tool in-process with no network call', async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      useWorkspaceStore.setState({ folders });
      const tools = createHostedPolicyTools(folders, { turnId: 'turn-hosted-1' });

      const result = await tools.get_workspace.execute!(
        {},
        { toolCallId: 'tool-call-1', messages: [], abortSignal: new AbortController().signal }
      );

      expect(result).toMatchObject({ folders: [{ name: 'project', path: '/lab/project' }] });
      expect(resolveRendererToolAuthorizationSpy).toHaveBeenCalledTimes(1);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('fails unknown local tools through the canonical bridge instead of a wrapper policy', async () => {
      await expect(
        dispatchLocally('not_a_tool', {}, { toolCallId: 'unknown-local-tool' })
      ).rejects.toMatchObject({
        name: 'HostedToolExecutionError',
        code: 'UNKNOWN_TOOL',
      });
    });

    it('runs a mutating local tool through the shared capability/audit engine, without a network hop', async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);
      const auditSpy = vi.spyOn(console, 'info').mockImplementation(() => {});
      const tools = createHostedPolicyTools(folders, { turnId: 'turn-hosted-2' });

      const result = await tools.open_tab.execute!(
        { type: 'design', entityId: 'design-1', label: 'My Design' },
        { toolCallId: 'tool-call-2', messages: [], abortSignal: new AbortController().signal }
      );

      expect(result).toMatchObject({ tabId: expect.any(String) });
      const allTabs = Object.values(useCanvasStore.getState().panels).flatMap(
        (panel) => panel.tabs
      );
      expect(allTabs).toHaveLength(1);
      expect(allTabs[0]).toMatchObject({ type: 'design', entityId: 'design-1' });
      expect(fetchMock).not.toHaveBeenCalled();

      expect(auditSpy).toHaveBeenCalledWith(
        '[agent-bridge] renderer audit',
        expect.objectContaining({ tool_name: 'open_tab', status: 'completed' })
      );
      auditSpy.mockRestore();
    });

    it('applies mutating tool calls from one step in the order the model issued them', async () => {
      useWorkspaceStore.setState({ folders });
      const execution = ALLOWED_RENDERER_TOOLS.create_reference.execution;
      if (execution.kind !== 'sdk') throw new Error('create_reference must use an SDK tool.');
      const started: string[] = [];
      const finish = new Map<string, () => void>();
      const factory = vi.spyOn(execution, 'createTool').mockImplementation(() => ({
        resultContract: 'explicit-v1',
        execute: (input: { displayLabel: string }) => {
          started.push(input.displayLabel);
          return new Promise((resolve) =>
            finish.set(input.displayLabel, () =>
              resolve({ ok: true, referenceId: input.displayLabel })
            )
          );
        },
      }));
      try {
        const tools = createHostedPolicyTools(folders, { turnId: 'turn-ordered-mutations' });
        const settled: string[] = [];
        const call = (label: string) =>
          Promise.resolve(
            tools.create_reference.execute!(
              { entityType: 'notebook', displayLabel: label, filePath: `notebooks/${label}.md` },
              { toolCallId: label, messages: [] }
            )
          ).then((output) => {
            settled.push(label);
            return output;
          });
        const first = call('first');
        const second = call('second');
        await vi.waitFor(() => expect(started).toEqual(['first']));
        await new Promise((resolve) => setTimeout(resolve, 20));
        expect(started).toEqual(['first']);
        finish.get('first')?.();
        await vi.waitFor(() => expect(started).toEqual(['first', 'second']));
        finish.get('second')?.();
        await expect(Promise.all([first, second])).resolves.toEqual([
          expect.objectContaining({ referenceId: 'first' }),
          expect.objectContaining({ referenceId: 'second' }),
        ]);
        expect(settled).toEqual(['first', 'second']);
      } finally {
        factory.mockRestore();
      }
    });

    it('executes an ordinary Direct API mutation under its current grant without another prompt', async () => {
      confirmDialog.mockResolvedValueOnce(false);
      useWorkspaceStore.setState({ folders });
      const tools = createHostedPolicyTools(folders, { turnId: 'turn-direct-mutation' });
      const result = await tools.create_design.execute!(
        { name: 'Direct API design', assemblyMethod: 'gibson', open: true },
        { toolCallId: 'tool-direct-mutation', messages: [] }
      );

      expect(confirmDialog).not.toHaveBeenCalled();
      expect(vi.mocked(resolveCurrentAgentCaller)).toHaveBeenCalledOnce();
      expect(result).toMatchObject({ designId: expect.any(String) });
      expect(
        Object.values(useCanvasStore.getState().panels).flatMap((panel) => panel.tabs)
      ).toHaveLength(1);
    });

    it('serializes concurrent explicit finalization prompts without canceling an earlier request', async () => {
      useWorkspaceStore.setState({ folders });
      vi.mocked(resolveCurrentAgentCaller).mockResolvedValue({
        ...TEST_AGENT_CALLER,
        effectiveCapabilities: [...TEST_AGENT_CALLER.effectiveCapabilities, 'finalize-protocol'],
      });
      const pendingApprovals: Array<(confirmed: boolean) => void> = [];
      confirmDialog.mockImplementation(
        () => new Promise<boolean>((resolve) => pendingApprovals.push(resolve))
      );
      const tools = createHostedPolicyTools(folders, { turnId: 'turn-concurrent-finalizations' });
      const args = {
        path: 'protocols/Protocol/.forge/protocol.json',
        expectedRevision: 1,
        previewFingerprint: `sha256:${'a'.repeat(64)}`,
        idempotencyKey: 'finalization-intent',
      };
      const first = tools.finalize_paper_protocol.execute!(args, {
        toolCallId: 'first-finalization',
        messages: [],
      });
      const second = tools.finalize_paper_protocol.execute!(args, {
        toolCallId: 'second-finalization',
        messages: [],
      });
      await vi.waitFor(() => expect(confirmDialog).toHaveBeenCalledTimes(1));
      expect(vi.mocked(resolveCurrentAgentCaller)).toHaveBeenCalledTimes(2);
      pendingApprovals[0]?.(false);
      await vi.waitFor(() => expect(confirmDialog).toHaveBeenCalledTimes(2));
      pendingApprovals[1]?.(false);
      await expect(Promise.all([first, second])).resolves.toEqual([
        expect.objectContaining({ __dnaforgeHostedExecutionDenied: true }),
        expect.objectContaining({ __dnaforgeHostedExecutionDenied: true }),
      ]);
    });

    it('does not finalize when the user declines an explicitly authorized finalization', async () => {
      confirmDialog.mockResolvedValueOnce(false);
      vi.mocked(resolveCurrentAgentCaller).mockResolvedValue({
        ...TEST_AGENT_CALLER,
        effectiveCapabilities: [...TEST_AGENT_CALLER.effectiveCapabilities, 'finalize-protocol'],
      });
      useWorkspaceStore.setState({ folders });
      const factory = vi.spyOn(
        ALLOWED_RENDERER_TOOLS.finalize_paper_protocol.execution,
        'createTool'
      );
      try {
        const tools = createHostedPolicyTools(folders, { turnId: 'turn-finalization-denied' });
        const result = await tools.finalize_paper_protocol.execute!(
          {
            path: 'protocols/Protocol/.forge/protocol.json',
            expectedRevision: 1,
            previewFingerprint: `sha256:${'a'.repeat(64)}`,
            idempotencyKey: 'declined-finalization',
          },
          { toolCallId: 'declined-finalization', messages: [] }
        );
        expect(result).toMatchObject({ __dnaforgeHostedExecutionDenied: true });
        expect(confirmDialog).toHaveBeenCalledOnce();
        expect(vi.mocked(resolveCurrentAgentCaller)).toHaveBeenCalledOnce();
        expect(factory).not.toHaveBeenCalled();
      } finally {
        factory.mockRestore();
      }
    });

    it('rechecks the current grant after an explicit finalization approval wait', async () => {
      useWorkspaceStore.setState({ folders });
      vi.mocked(resolveCurrentAgentCaller)
        .mockResolvedValue({
          ...TEST_AGENT_CALLER,
          effectiveCapabilities: TEST_AGENT_CALLER.effectiveCapabilities.filter(
            (capability) => capability !== 'finalize-protocol'
          ),
        })
        .mockResolvedValueOnce({
          ...TEST_AGENT_CALLER,
          effectiveCapabilities: [...TEST_AGENT_CALLER.effectiveCapabilities, 'finalize-protocol'],
        });
      let decide: ((confirmed: boolean) => void) | undefined;
      confirmDialog.mockImplementationOnce(
        () =>
          new Promise<boolean>((resolve) => {
            decide = resolve;
          })
      );
      const factory = vi.spyOn(
        ALLOWED_RENDERER_TOOLS.finalize_paper_protocol.execution,
        'createTool'
      );
      try {
        const tools = createHostedPolicyTools(folders, { turnId: 'turn-finalization-revoked' });
        const call = tools.finalize_paper_protocol.execute!(
          {
            path: 'protocols/Protocol/.forge/protocol.json',
            expectedRevision: 1,
            previewFingerprint: `sha256:${'a'.repeat(64)}`,
            idempotencyKey: 'revoked-finalization',
          },
          { toolCallId: 'revoked-finalization', messages: [] }
        );
        const rejected = expect(call).rejects.toMatchObject({ code: 'INSUFFICIENT_SCOPE' });
        await vi.waitFor(() => expect(confirmDialog).toHaveBeenCalledOnce());
        expect(vi.mocked(resolveCurrentAgentCaller)).toHaveBeenCalledOnce();
        decide?.(true);
        await rejected;
        expect(vi.mocked(resolveCurrentAgentCaller)).toHaveBeenCalledTimes(2);
        expect(factory).not.toHaveBeenCalled();
      } finally {
        factory.mockRestore();
      }
    });

    it('reports an already-stopped Direct API tool as stopped instead of user-declined', async () => {
      const controller = new AbortController();
      controller.abort();
      const tools = createHostedPolicyTools(folders, { turnId: 'turn-direct-stopped' });

      const result = await tools.get_workspace.execute!(
        {},
        {
          toolCallId: 'tool-direct-stopped',
          messages: [],
          abortSignal: controller.signal,
        }
      );

      expect(result).toEqual({
        __dnaforgeHostedExecutionFailure: true,
        code: 'STOPPED',
        message: 'Stopped before this tool ran.',
      });
      await expect(
        tools.get_workspace.toModelOutput!({
          toolCallId: 'tool-direct-stopped',
          input: {},
          output: result,
        })
      ).resolves.toEqual({
        type: 'error-text',
        value: 'Stopped before this tool ran.',
      });
    });

    it('does not prompt for a read-only Hosted tool', async () => {
      useWorkspaceStore.setState({ folders });
      const tools = createHostedPolicyTools(folders, { turnId: 'turn-hosted-read' });

      await tools.get_workspace.execute!({}, { toolCallId: 'tool-read', messages: [] });

      expect(confirmDialog).not.toHaveBeenCalled();
    });

    it('grants primer writes without granting general workspace writes', async () => {
      useWorkspaceStore.setState({ folders });

      const tools = createHostedPolicyTools(folders, { turnId: 'turn-hosted-write-scope' });
      const call = tools.save_designed_primer.execute!(
        {
          designId: `sha256:${'a'.repeat(64)}`,
          candidateId: 'missing-candidate',
          name: 'Primer F',
          artifactPath: 'primers/primer-f.primer.json',
        },
        { toolCallId: 'tool-write-scope', messages: [] }
      );

      await expect(call).rejects.toMatchObject({
        name: 'HostedToolExecutionError',
        code: 'PRIMER_DESIGN_EXPIRED',
        details: { changed: false, stateChanged: false, partialEffects: [] },
      });

      expect(TEST_AGENT_CALLER.effectiveCapabilities).toContain('edit-primers');
      expect(TEST_AGENT_CALLER.effectiveCapabilities).not.toContain('write-workspace');
    });

    it('throws a HostedToolExecutionError carrying an audit id when the shared policy engine rejects a local call', async () => {
      const fetchMock = vi.fn();
      vi.stubGlobal('fetch', fetchMock);

      const tools = createHostedPolicyTools(folders, { turnId: 'turn-hosted-3' });

      const call = tools.save_active_residue_selection.execute!(
        { structureRef: 'structure:1ABC', name: 'Pocket' },
        { toolCallId: 'tool-call-3', messages: [], abortSignal: new AbortController().signal }
      );

      await expect(call).rejects.toMatchObject({
        name: 'HostedToolExecutionError',
        code: 'NO_WORKSPACE',
        auditId: expect.any(String),
      });
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('does not synthesize finalize permission for the hosted in-app route', async () => {
      useWorkspaceStore.setState({ folders });
      const tools = createHostedPolicyTools(folders, { turnId: 'turn-hosted-finalize-denied' });
      const call = tools.finalize_design_assembly.execute!(
        {
          designId: 'design-1',
          expectedDesignVersion: 1,
          previewFingerprint: `sha256:${'a'.repeat(64)}`,
          idempotencyKey: 'must-not-self-grant',
        },
        { toolCallId: 'tool-finalize-denied', messages: [] }
      );
      await expect(call).rejects.toMatchObject({
        name: 'HostedToolExecutionError',
        code: 'INSUFFICIENT_SCOPE',
      });
      expect(confirmDialog).not.toHaveBeenCalled();
    });
  });

  describe('sidecar dispatch for catalog-marked tools', () => {
    it('keeps notebook edits on the native route when that route fails', async () => {
      const local = vi.spyOn(ALLOWED_RENDERER_TOOLS.notebook_document.execution, 'createTool');
      try {
        const fetchMock = vi.fn().mockRejectedValue(new TypeError('offline'));
        vi.stubGlobal('fetch', fetchMock);
        const tools = createHostedPolicyTools(folders, { turnId: 'notebook-turn' });
        await expect(
          tools.notebook_document.execute!(
            { pageId: 'notebook', expectedRevision: 'current', operation: { kind: 'save' } },
            { toolCallId: 'save', messages: [] }
          )
        ).rejects.toThrow();
        expect(fetchMock).toHaveBeenCalledOnce();
        expect(JSON.parse(fetchMock.mock.calls[0][1].body).params.name).toBe('notebook_document');
        expect(local).not.toHaveBeenCalled();
      } finally {
        local.mockRestore();
      }
    });

    it('posts to /mcp/call with least-privilege capabilities', async () => {
      const fetchMock = vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              ok: true,
              status: 'completed',
              result: { ok: true, result: { ok: true, viewerId: 'viewer-1' }, audit_id: 'audit-1' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
      );
      vi.stubGlobal('fetch', fetchMock);

      const result = await dispatchViaSidecar(
        'mol_set_color',
        { viewerId: 'viewer-1', color: { mode: 'uniform', value: '#00ff00' } },
        { turnId: 'turn-hosted-4' },
        { toolCallId: 'tool-call-4', abortSignal: new AbortController().signal }
      );

      expect(result).toEqual({ ok: true, viewerId: 'viewer-1' });
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0];
      expect(url).toBe('http://127.0.0.1:8123/mcp/call');
      const headers = new Headers(init?.headers);
      expect(headers.get('X-DNAForge-Session')).toBeNull();
      expect(headers.get('X-DNAForge-Agent-Identity')).toBe('local-in-app-chat');
      expect(headers.get('X-DNAForge-Turn-Id')).toBe('turn-hosted-4');
      expect(headers.get('Idempotency-Key')).toBe('hosted:turn-hosted-4:mol_set_color:tool-call-4');
      const providedScopes = JSON.parse(
        String(headers.get('X-DNAForge-Agent-Capabilities'))
      ) as string[];
      expect(providedScopes).toContain('read-workspace');
      expect(providedScopes).not.toEqual(
        ALLOWED_RENDERER_TOOLS.mol_set_color.required_capabilities
      );
      expect(resolveRendererToolAuthorizationSpy).not.toHaveBeenCalled();
    });

    it('namespaces idempotency keys per tool within the same turn', async () => {
      const fetchMock = vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              ok: true,
              status: 'completed',
              result: { ok: true, result: { ok: true }, audit_id: 'audit-idempotency' },
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          )
      );
      vi.stubGlobal('fetch', fetchMock);
      const context = {
        toolCallId: 'provider-scoped-1',
        abortSignal: new AbortController().signal,
      };

      await dispatchViaSidecar(
        'mol_set_color',
        { viewerId: 'viewer-1', color: { mode: 'uniform', value: '#00ff00' } },
        { turnId: 'turn-shared-id' },
        context
      );
      await dispatchViaSidecar(
        'mol_set_representation',
        { viewerId: 'viewer-1', representation: 'surface' },
        { turnId: 'turn-shared-id' },
        context
      );

      const keys = fetchMock.mock.calls.map(([, init]) =>
        new Headers(init?.headers).get('Idempotency-Key')
      );
      expect(keys).toEqual([
        'hosted:turn-shared-id:mol_set_color:provider-scoped-1',
        'hosted:turn-shared-id:mol_set_representation:provider-scoped-1',
      ]);
    });

    it('throws a hosted tool error when the sidecar reports a domain failure', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            new Response(
              JSON.stringify({
                ok: false,
                status: 'failed',
                jobId: 'action-partial-1',
                error: {
                  code: 'SAVE_ARTIFACT_FAILED',
                  domain: 'core',
                  message: 'The selection artifact was created, but viewer projection failed.',
                  retriable: false,
                  details: {
                    stateChanged: true,
                    partialEffects: [{ kind: 'saved-selection-created', id: 'selection-1' }],
                    renderer_audit_id: 'renderer-audit-1',
                  },
                },
              }),
              { status: 200, headers: { 'Content-Type': 'application/json' } }
            )
        )
      );

      const call = dispatchViaSidecar(
        'save_active_residue_selection',
        { structureRef: 'structure:1ABC', name: 'Pocket' },
        { turnId: 'turn-hosted-5' },
        { toolCallId: 'tool-call-5', abortSignal: new AbortController().signal }
      );

      await expect(call).rejects.toMatchObject({
        name: 'HostedToolExecutionError',
        code: 'SAVE_ARTIFACT_FAILED',
        retriable: false,
        actionId: 'action-partial-1',
        auditId: 'renderer-audit-1',
        details: {
          stateChanged: true,
          partialEffects: [{ kind: 'saved-selection-created', id: 'selection-1' }],
          renderer_audit_id: 'renderer-audit-1',
        },
      });
      await expect(call).rejects.toThrow(
        /SAVE_ARTIFACT_FAILED.*stateChanged.*true.*partialEffects.*saved-selection-created/s
      );
    });

    it('reports the actual successful HTTP status for a malformed failure envelope', async () => {
      vi.stubGlobal(
        'fetch',
        vi.fn(
          async () =>
            new Response(JSON.stringify({ ok: false, status: 'failed' }), {
              status: 201,
              headers: { 'Content-Type': 'application/json' },
            })
        )
      );

      const call = dispatchViaSidecar(
        'mol_set_color',
        { viewerId: 'viewer-1', color: { mode: 'uniform', value: '#00ff00' } },
        { turnId: 'turn-status' },
        { toolCallId: 'tool-status', abortSignal: new AbortController().signal }
      );

      await expect(call).rejects.toThrow('Shared agent dispatcher returned HTTP 201.');
    });
  });

  it('wraps every canonical renderer tool with policy — none is exposed as ambient .execute', () => {
    const hosted = createHostedPolicyTools(folders, {
      turnId: 'turn-hosted-6',
      toolNameFormat: 'canonical',
    });

    expect(Object.keys(hosted).sort()).toEqual(sharedRendererNames.slice().sort());
    for (const [rendererName, definition] of Object.entries(ALLOWED_RENDERER_TOOLS).filter(
      ([, candidate]) => candidate.exposure.kind === 'shared'
    )) {
      expect(hosted[rendererName]).toBeDefined();
      expect(asSchema(hosted[rendererName]!.inputSchema!).jsonSchema).toEqual(
        asSchema(rendererToolSdkInputSchema(definition)).jsonSchema
      );
      expect(hosted[rendererName]?.description).toBe(definition.description);
      if (definition.execution.kind === 'custom') {
        expect(hosted[rendererName]?.execute).not.toBe(definition.execution.handler);
      }
    }
  });
});
