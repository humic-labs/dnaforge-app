// @electron-lane linux
import { sequenceDisplayName } from '../../apps/desktop/src/shared/sequence-presentation';
import { existsSync, readFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import type { TestWorkspace } from './fixtures/git-workspace';
import { resolveMigratedFixtureSequence } from './helpers/workspace-file-tree-readiness';
import {
  CONVERSATION_TITLE_REQUEST_MARKER,
  applyProviderConfig,
  approveExpectedToolMutations,
  sendWhenReady,
} from './helpers/ai-tool-call-mock';

type Candidate = {
  candidateId: string;
  binding: { start: number; end: number; strand: 1 | -1 };
  tm: {
    model: { kind: 'local'; algorithm: 'santalucia98' | 'santalucia-owczarzy' };
    source: 'call-override' | 'reaction' | 'user-setting' | 'default';
  };
};

type DesignOutput = {
  designed: true;
  designId: string;
  pairs: Array<{ forward: Candidate; reverse: Candidate }>;
};

type SaveOutput = {
  saved: true;
  candidateId: string;
  primerId: string;
  artifactRevision: number;
};

type MutationOutput = {
  status: 'created' | 'updated';
  primerId: string;
  bindingId: string;
  artifactRevision: number;
};

type ReadOutput = {
  found: true;
  primerId: string;
  artifactRevision: number;
  bindings: Array<{ id: string }>;
};

type ModifiedPrimerMutationOutput = {
  changed: true;
  primerId: string;
  artifactRevision: number;
  sequence: { bases: string };
  idtNotation: string;
};

type ModifiedPrimerReadOutput = {
  found: true;
  primerId: string;
  artifactRevision: number;
  sequence: { bases: string };
  idtNotation: string;
};

async function waitForPackagedSequence(workspace: TestWorkspace): Promise<void> {
  await expect
    .poll(
      () => {
        try {
          const product = resolveMigratedFixtureSequence(workspace.dir, workspace.gbFile);
          const root = dirname(product);
          return root !== workspace.dir && existsSync(join(root, '.forge', 'plasmid.json'))
            ? product
            : null;
        } catch {
          return null;
        }
      },
      { message: `waiting for ${workspace.gbFile} to become a sequence package`, timeout: 30_000 }
    )
    .not.toBeNull();
  workspace.gbFile = resolveMigratedFixtureSequence(workspace.dir, workspace.gbFile);
}

test.describe('hosted primer lifecycle', () => {
  test('@ai-eval @tripwire executes the shared design/save/add/update/read factories in one agent turn', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(180_000);
    await waitForPackagedSequence(workspace);
    const fileName = basename(workspace.gbFile);
    await page.evaluate(() => {
      const app = window as unknown as {
        __test?: {
          setPrimerTmModel(model: { kind: 'local'; algorithm: 'santalucia-owczarzy' }): void;
          getPrimerTmModel(): { model: unknown; explicit: boolean };
        };
      };
      app.__test?.setPrimerTmModel({ kind: 'local', algorithm: 'santalucia-owczarzy' });
      const saved = app.__test?.getPrimerTmModel();
      if (!saved?.explicit) throw new Error('The test Tm preference was not persisted explicitly.');
    });
    await fileTreeItemByName(page, fileName).first().dblclick();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 20_000 });
    const sourceDocument = await page.evaluate(async (path) => {
      const result = await (
        window as unknown as {
          __test?: {
            openFileAndGetDocument(filePath: string): Promise<{
              tabId: string;
              documentId: string;
            }>;
          };
        }
      ).__test?.openFileAndGetDocument(path);
      if (!result) throw new Error(`Sequence identity missing for ${path}`);
      return result;
    }, workspace.gbFile);
    const transcript = await installPrimerLifecycleModel(page, sourceDocument.documentId);
    await setupHostedChat(page);

    const prompt = `Design one PCR primer pair around bases 500-700 of ${fileName}, save both primers, attach both exact sites, update the forward binding in place, then read both primers back.`;
    const approvals = approveExpectedToolMutations(page, [
      'save_designed_primer',
      'save_designed_primer',
      'add_primer_binding',
      'add_primer_binding',
      'update_primer_binding',
    ]);
    await sendWhenReady(page, prompt);
    await approvals;

    await expect.poll(transcript.requestCount, { timeout: 30_000 }).toBeGreaterThan(0);
    await expect.poll(transcript.requestCount, { timeout: 30_000 }).toBe(9);
    await expect(page.getByText('Primer lifecycle completed with stable identities.')).toBeVisible({
      timeout: 15_000,
    });
    expect(transcript.requestCount()).toBe(9);
    expect(transcript.finalState()).toMatchObject({
      forwardRevision: 3,
      reverseRevision: 2,
      forwardBindingStable: true,
      readbacks: 2,
    });

    const processToggle = page.getByTestId('agent-trace-group-toggle').last();
    await expect(processToggle).toBeVisible();
    await processToggle.click();
    const process = page.getByTestId('agent-trace-group-content').last();
    await expect(process.locator('[data-tool-name="design_primers"]')).toHaveCount(1);
    await expect(process.locator('[data-tool-name="save_designed_primer"]')).toHaveCount(2);
    await expect(process.locator('[data-tool-name="add_primer_binding"]')).toHaveCount(2);
    await expect(process.locator('[data-tool-name="update_primer_binding"]')).toHaveCount(1);
    await expect(process.locator('[data-tool-name="get_primer"]')).toHaveCount(2);
    await expect(process.locator('[data-tool-status="failed"]')).toHaveCount(0);
    await expect(process.locator('[data-tool-status="completed"]')).toHaveCount(8);

    await page.locator(`[role="tab"][data-tab-label="${sequenceDisplayName(fileName)}"]`).click();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 20_000 });
    await page.getByTestId('toolbar-primers').click();
    await expect(page.getByTestId('primers-drawer')).toBeVisible();
    await expect(
      page.getByTestId('primers-list').locator(':scope > [data-testid^="primer-row-"]')
    ).toHaveCount(2, { timeout: 15_000 });
    await expect(page.getByText('pUC19_Hosted_F', { exact: true })).toBeVisible();
    await expect(page.getByText('pUC19_Hosted_R', { exact: true })).toBeVisible();

    expect(workspace.git('status --porcelain')).toBe('');
    const subjects = workspace.git('log --format=%s -8');
    expect(subjects).toContain('Add primer pUC19_Hosted_F');
    expect(subjects).toContain('Add primer pUC19_Hosted_R');
    expect(subjects).toContain('Update primer pUC19_Hosted_F');
  });

  test('@ai-eval lets the hosted agent create and revise exact IDT RNA notation', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(120_000);
    const idtNotation = '/5Phos/rArCrGrUrArC/iSp18/rGrUrArCrGrU/3SpC3/';
    const updatedNotation = '/5Phos/rArCrGrUrArC/iSpC3/rGrUrArCrGrU/3Sp18/';
    await waitForPackagedSequence(workspace);
    const transcript = await installModifiedPrimerModel(page, idtNotation, updatedNotation);
    await setupHostedChat(page);

    const prompt =
      'Find the valid internal IDT spacer codes, create an RNA oligo in exact IDT notation, read it back, change its internal spacer, and verify the revised oligo.';
    const approvals = approveExpectedToolMutations(page, ['create_primer', 'update_primer']);
    await sendWhenReady(page, prompt);
    await approvals;

    await expect.poll(transcript.requestCount, { timeout: 30_000 }).toBe(6);
    await expect(page.getByText('Modified primer lifecycle completed.')).toBeVisible({
      timeout: 15_000,
    });
    expect(transcript.finalState()).toMatchObject({
      revision: 2,
      idtNotation: updatedNotation,
      naturalBases: 'ACGUACGUACGU',
      readbacks: 2,
    });

    const processToggle = page.getByTestId('agent-trace-group-toggle').last();
    await processToggle.click();
    const process = page.getByTestId('agent-trace-group-content').last();
    await expect(process.locator('[data-tool-name="list_oligo_modifications"]')).toHaveCount(1);
    await expect(process.locator('[data-tool-name="create_primer"]')).toHaveCount(1);
    await expect(process.locator('[data-tool-name="update_primer"]')).toHaveCount(1);
    await expect(process.locator('[data-tool-name="get_primer"]')).toHaveCount(2);
    await expect(process.locator('[data-tool-status="failed"]')).toHaveCount(0);
    await expect(process.locator('[data-tool-status="completed"]')).toHaveCount(5);

    const artifactPath = join(workspace.dir, 'primers/hosted-modified.primer.json');
    const artifact = JSON.parse(readFileSync(artifactPath, 'utf8')) as {
      artifactRevision: number;
      sequence: { bases: string };
      oligo?: { orderType?: string; notation: string };
      computed: { tmC: number | null };
      metadata: { actor: string };
    };
    expect(artifact).toMatchObject({
      artifactRevision: 2,
      sequence: { bases: 'ACGUACGUACGU' },
      oligo: { orderType: 'rna', notation: updatedNotation },
      computed: { tmC: null },
      metadata: { actor: 'agent' },
    });
    expect(workspace.git('status --porcelain')).toBe('');
    expect(workspace.git('log -1 --format=%s -- primers/hosted-modified.primer.json')).toBe(
      'Update primer Hosted modified primer'
    );
  });
});

async function installModifiedPrimerModel(
  page: Page,
  idtNotation: string,
  updatedNotation: string
): Promise<{
  requestCount: () => number;
  finalState: () => {
    revision: number | null;
    idtNotation: string | null;
    naturalBases: string | null;
    readbacks: number;
  };
}> {
  let requestCount = 0;
  let created: ModifiedPrimerMutationOutput | null = null;
  let updated: ModifiedPrimerMutationOutput | null = null;
  const readbacks: ModifiedPrimerReadOutput[] = [];

  const nextResponse = (body: unknown): string => {
    const messageBody =
      body && typeof body === 'object' && Array.isArray((body as { messages?: unknown }).messages)
        ? (body as { messages: unknown[] }).messages
        : body;
    const records = collectRecords(messageBody);
    let response: string;
    switch (requestCount) {
      case 0:
        response = toolCallSse('list_oligo_modifications', {
          vendor: 'idt',
          orderType: 'rna',
          placement: 'internal',
          query: 'spacer',
        });
        break;
      case 1: {
        const catalog = requireRecord<{
          orderType: string;
          modifications: Array<{ code: string; supportedOrderTypes: string[] }>;
        }>(
          records,
          (value) => value.orderType === 'rna' && Array.isArray(value.modifications),
          'modification catalog'
        );
        expect(catalog.modifications).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              code: 'iSp18',
              supportedOrderTypes: expect.arrayContaining(['rna']),
            }),
            expect.objectContaining({
              code: 'iSpC3',
              supportedOrderTypes: expect.arrayContaining(['rna']),
            }),
          ])
        );
        response = toolCallSse('create_primer', {
          name: 'Hosted modified primer',
          artifactPath: 'primers/hosted-modified.primer.json',
          oligo: { vendor: 'idt', orderType: 'rna', notation: idtNotation },
        });
        break;
      }
      case 2:
        created = requireRecord<ModifiedPrimerMutationOutput>(
          records,
          (value) => value.changed === true && value.artifactRevision === 1,
          'modified primer creation'
        );
        response = toolCallSse('get_primer', { primerId: created.primerId });
        break;
      case 3: {
        const read = requireRecord<ModifiedPrimerReadOutput>(
          records,
          (value) => value.found === true && value.primerId === created?.primerId,
          'created modified-primer readback'
        );
        expect(read).toMatchObject({
          artifactRevision: 1,
          sequence: { bases: 'ACGUACGUACGU' },
          idtNotation,
        });
        readbacks.push(read);
        response = toolCallSse('update_primer', {
          primerId: read.primerId,
          expectedArtifactRevision: read.artifactRevision,
          oligo: { vendor: 'idt', orderType: 'rna', notation: updatedNotation },
        });
        break;
      }
      case 4:
        updated = requireRecord<ModifiedPrimerMutationOutput>(
          records,
          (value) =>
            value.changed === true &&
            value.primerId === created?.primerId &&
            value.artifactRevision === 2,
          'modified primer update'
        );
        response = toolCallSse('get_primer', { primerId: updated.primerId });
        break;
      case 5: {
        const read = requireRecord<ModifiedPrimerReadOutput>(
          records,
          (value) => value.found === true && value.artifactRevision === 2,
          'updated modified-primer readback'
        );
        expect(read).toMatchObject({
          primerId: created?.primerId,
          sequence: { bases: 'ACGUACGUACGU' },
          idtNotation: updatedNotation,
        });
        readbacks.push(read);
        response = textSse('Modified primer lifecycle completed.');
        break;
      }
      default:
        throw new Error(`Unexpected modified-primer hosted request ${requestCount + 1}.`);
    }
    requestCount += 1;
    return response;
  };

  await page.exposeFunction('__e2e2242NextModifiedPrimerLlmResponse', nextResponse);
  await page.evaluate(
    ({ titleRequestMarker, titleSse }) => {
      const app = window as unknown as {
        __e2e2242NextModifiedPrimerLlmResponse(body: unknown): Promise<string>;
      };
      const originalFetch = window.fetch.bind(window);
      window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('api.anthropic.com/v1/models')) {
          return new Response(
            JSON.stringify({
              data: [{ id: 'claude-sonnet-4-20250514', display_name: 'Claude Sonnet' }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('api.anthropic.com/v1/messages')) {
          const rawBody = typeof init?.body === 'string' ? init.body : null;
          const body = rawBody ? (JSON.parse(rawBody) as unknown) : null;
          const sseBody = rawBody?.includes(titleRequestMarker)
            ? titleSse
            : await app.__e2e2242NextModifiedPrimerLlmResponse(body);
          return new Response(sseBody, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          });
        }
        return originalFetch(input, init);
      };
    },
    {
      titleRequestMarker: CONVERSATION_TITLE_REQUEST_MARKER,
      titleSse: textSse('Primer design and lifecycle'),
    }
  );

  return {
    requestCount: () => requestCount,
    finalState: () => ({
      revision: updated?.artifactRevision ?? null,
      idtNotation: updated?.idtNotation ?? null,
      naturalBases: updated?.sequence.bases ?? null,
      readbacks: readbacks.length,
    }),
  };
}

async function installPrimerLifecycleModel(
  page: Page,
  targetDocumentId: string
): Promise<{
  requestCount: () => number;
  finalState: () => {
    forwardRevision: number | null;
    reverseRevision: number | null;
    forwardBindingStable: boolean;
    readbacks: number;
  };
}> {
  let requestCount = 0;
  let design: DesignOutput | null = null;
  let forwardSaved: SaveOutput | null = null;
  let reverseSaved: SaveOutput | null = null;
  let forwardAdded: MutationOutput | null = null;
  let reverseAdded: MutationOutput | null = null;
  let forwardUpdated: MutationOutput | null = null;
  const readbacks = new Map<string, ReadOutput>();

  const nextResponse = (body: unknown): string => {
    const messageBody =
      body && typeof body === 'object' && Array.isArray((body as { messages?: unknown }).messages)
        ? (body as { messages: unknown[] }).messages
        : body;
    const records = collectRecords(messageBody);
    let response: string;
    switch (requestCount) {
      case 0:
        response = toolCallSse('design_primers', {
          documentId: targetDocumentId,
          target: { start: 500, end: 700 },
          application: 'pcr',
          numReturn: 1,
        });
        break;
      case 1: {
        design = requireRecord<DesignOutput>(records, (value) => value.designed === true, 'design');
        expect(design.pairs[0].forward.tm).toMatchObject({
          model: { kind: 'local', algorithm: 'santalucia-owczarzy' },
          source: 'user-setting',
        });
        expect(design.pairs[0].reverse.tm).toMatchObject({
          model: { kind: 'local', algorithm: 'santalucia-owczarzy' },
          source: 'user-setting',
        });
        response = toolCallSse('save_designed_primer', {
          designId: design.designId,
          candidateId: design.pairs[0].forward.candidateId,
          name: 'pUC19_Hosted_F',
          artifactPath: 'primers/pUC19_Hosted_F.primer.json',
        });
        break;
      }
      case 2: {
        const candidateId = requireDesign(design).pairs[0].forward.candidateId;
        forwardSaved = requireRecord<SaveOutput>(
          records,
          (value) => value.saved === true && value.candidateId === candidateId,
          'forward save'
        );
        response = toolCallSse('save_designed_primer', {
          designId: requireDesign(design).designId,
          candidateId: requireDesign(design).pairs[0].reverse.candidateId,
          name: 'pUC19_Hosted_R',
          artifactPath: 'primers/pUC19_Hosted_R.primer.json',
        });
        break;
      }
      case 3: {
        const candidateId = requireDesign(design).pairs[0].reverse.candidateId;
        reverseSaved = requireRecord<SaveOutput>(
          records,
          (value) => value.saved === true && value.candidateId === candidateId,
          'reverse save'
        );
        response = toolCallSse(
          'add_primer_binding',
          bindingInput(
            requireSave(forwardSaved),
            requireDesign(design).pairs[0].forward,
            targetDocumentId
          )
        );
        break;
      }
      case 4:
        forwardAdded = requireRecord<MutationOutput>(
          records,
          (value) =>
            value.status === 'created' && value.primerId === requireSave(forwardSaved).primerId,
          'forward add'
        );
        response = toolCallSse(
          'add_primer_binding',
          bindingInput(
            requireSave(reverseSaved),
            requireDesign(design).pairs[0].reverse,
            targetDocumentId
          )
        );
        break;
      case 5:
        reverseAdded = requireRecord<MutationOutput>(
          records,
          (value) =>
            value.status === 'created' && value.primerId === requireSave(reverseSaved).primerId,
          'reverse add'
        );
        response = toolCallSse('update_primer_binding', {
          ...bindingInput(
            {
              ...requireSave(forwardSaved),
              artifactRevision: requireMutation(forwardAdded).artifactRevision,
            },
            requireDesign(design).pairs[0].forward,
            targetDocumentId
          ),
          bindingId: requireMutation(forwardAdded).bindingId,
          maxMismatches: 1,
        });
        break;
      case 6:
        forwardUpdated = requireRecord<MutationOutput>(
          records,
          (value) =>
            value.status === 'updated' && value.primerId === requireSave(forwardSaved).primerId,
          'forward update'
        );
        response = toolCallSse('get_primer', { primerId: requireSave(forwardSaved).primerId });
        break;
      case 7: {
        const primerId = requireSave(forwardSaved).primerId;
        readbacks.set(
          primerId,
          requireRecord<ReadOutput>(
            records,
            (value) => value.found === true && value.primerId === primerId,
            'forward readback'
          )
        );
        response = toolCallSse('get_primer', { primerId: requireSave(reverseSaved).primerId });
        break;
      }
      case 8: {
        const primerId = requireSave(reverseSaved).primerId;
        readbacks.set(
          primerId,
          requireRecord<ReadOutput>(
            records,
            (value) => value.found === true && value.primerId === primerId,
            'reverse readback'
          )
        );
        response = textSse('Primer lifecycle completed with stable identities.');
        break;
      }
      default:
        throw new Error(`Unexpected hosted primer lifecycle request ${requestCount + 1}.`);
    }
    requestCount += 1;
    return response;
  };

  await page.exposeFunction('__e2e2049NextPrimerLlmResponse', nextResponse);
  await page.evaluate(
    ({ titleRequestMarker, titleSse }) => {
      const app = window as unknown as {
        __e2e2049NextPrimerLlmResponse(body: unknown): Promise<string>;
      };
      const originalFetch = window.fetch.bind(window);
      window.fetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('api.anthropic.com/v1/models')) {
          return new Response(
            JSON.stringify({
              data: [{ id: 'claude-sonnet-4-20250514', display_name: 'Claude Sonnet' }],
            }),
            { status: 200, headers: { 'Content-Type': 'application/json' } }
          );
        }
        if (url.includes('api.anthropic.com/v1/messages')) {
          const rawBody = typeof init?.body === 'string' ? init.body : null;
          const body = rawBody ? (JSON.parse(rawBody) as unknown) : null;
          const sseBody = rawBody?.includes(titleRequestMarker)
            ? titleSse
            : await app.__e2e2049NextPrimerLlmResponse(body);
          return new Response(sseBody, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          });
        }
        return originalFetch(input, init);
      };
    },
    {
      titleRequestMarker: CONVERSATION_TITLE_REQUEST_MARKER,
      titleSse: textSse('Primer design and lifecycle'),
    }
  );

  return {
    requestCount: () => requestCount,
    finalState: () => ({
      forwardRevision: forwardUpdated?.artifactRevision ?? null,
      reverseRevision: reverseAdded?.artifactRevision ?? null,
      forwardBindingStable:
        forwardAdded !== null &&
        forwardUpdated !== null &&
        forwardAdded.bindingId === forwardUpdated.bindingId,
      readbacks: readbacks.size,
    }),
  };
}

async function setupHostedChat(page: Page): Promise<void> {
  await applyProviderConfig(page);
  await page.evaluate(() => {
    const app = window as unknown as {
      __test?: { openChatTab(): void };
    };
    app.__test?.openChatTab();
  });
  await applyProviderConfig(page);
  await expect(page.getByTestId('ai-input')).toBeEditable({ timeout: 30_000 });
}

function bindingInput(saved: SaveOutput, candidate: Candidate, targetDocumentId: string) {
  return {
    primerId: saved.primerId,
    targetDocumentId,
    start: candidate.binding.start,
    end: candidate.binding.end,
    strand: candidate.binding.strand,
    expectedArtifactRevision: saved.artifactRevision,
    maxMismatches: 0,
  };
}

function collectRecords(
  value: unknown,
  records: Array<Record<string, unknown>> = []
): Array<Record<string, unknown>> {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/error|fail|invalid|save|candidate|design/i.test(trimmed) && trimmed.length <= 4_000) {
      records.push({ __diagnosticText: trimmed });
    }
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
      try {
        collectRecords(JSON.parse(trimmed) as unknown, records);
      } catch {}
    }
    return records;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => collectRecords(item, records));
    return records;
  }
  if (!value || typeof value !== 'object') return records;
  const record = value as Record<string, unknown>;
  records.push(record);
  Object.values(record).forEach((item) => collectRecords(item, records));
  return records;
}

function requireRecord<T>(
  records: Array<Record<string, unknown>>,
  predicate: (record: Record<string, unknown>) => boolean,
  label: string
): T {
  const record = [...records].reverse().find(predicate);
  if (!record) {
    const diagnostics = records
      .filter(
        (candidate) =>
          'saved' in candidate ||
          'changed' in candidate ||
          'code' in candidate ||
          'candidateId' in candidate ||
          'primerId' in candidate ||
          '__diagnosticText' in candidate
      )
      .slice(-12)
      .map((candidate) => ({
        saved: candidate.saved,
        changed: candidate.changed,
        code: candidate.code,
        message: candidate.message,
        candidateId: candidate.candidateId,
        primerId: candidate.primerId,
        text: candidate.__diagnosticText,
      }));
    throw new Error(
      `Mock model did not receive the completed ${label} tool result. ` +
        `Relevant records: ${JSON.stringify(diagnostics)}`
    );
  }
  return record as T;
}

function requireDesign(value: DesignOutput | null): DesignOutput {
  if (!value) throw new Error('Primer design output is unavailable.');
  return value;
}

function requireSave(value: SaveOutput | null): SaveOutput {
  if (!value) throw new Error('Primer save output is unavailable.');
  return value;
}

function requireMutation(value: MutationOutput | null): MutationOutput {
  if (!value) throw new Error('Primer binding mutation output is unavailable.');
  return value;
}

function toolCallSse(name: string, input: Record<string, unknown>): string {
  const messageId = `msg_${crypto.randomUUID()}`;
  const toolId = `toolu_${crypto.randomUUID()}`;
  return [
    sse('message_start', {
      type: 'message_start',
      message: {
        id: messageId,
        type: 'message',
        role: 'assistant',
        content: [],
        model: 'claude-sonnet-4-20250514',
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 100, output_tokens: 1 },
      },
    }),
    sse('content_block_start', {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'tool_use', id: toolId, name, input: {} },
    }),
    sse('content_block_delta', {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) },
    }),
    sse('content_block_stop', { type: 'content_block_stop', index: 0 }),
    sse('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: 'tool_use', stop_sequence: null },
      usage: { output_tokens: 50 },
    }),
    sse('message_stop', { type: 'message_stop' }),
  ].join('');
}

function textSse(text: string): string {
  const messageId = `msg_${crypto.randomUUID()}`;
  return [
    sse('message_start', {
      type: 'message_start',
      message: {
        id: messageId,
        type: 'message',
        role: 'assistant',
        content: [],
        model: 'claude-sonnet-4-20250514',
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 100, output_tokens: 1 },
      },
    }),
    sse('content_block_start', {
      type: 'content_block_start',
      index: 0,
      content_block: { type: 'text', text: '' },
    }),
    sse('content_block_delta', {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text },
    }),
    sse('content_block_stop', { type: 'content_block_stop', index: 0 }),
    sse('message_delta', {
      type: 'message_delta',
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 50 },
    }),
    sse('message_stop', { type: 'message_stop' }),
  ].join('');
}

function sse(event: string, data: unknown): string {
  return `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
}
