// @electron-lane linux
import { readFileSync } from 'fs';
import { join } from 'path';
import type { Page } from '@playwright/test';

import {
  PAPER_PROTOCOL_PACKAGE_NAME,
  PAPER_PROTOCOL_PDF_FILE_NAME,
} from '../../apps/desktop/src/test/scenarios/paper-protocol';
import { sha256PaperProtocolPayload } from '../../apps/desktop/src/features/scientific-document/paper-protocol-model';
import { ELECTRON_E2E_API_PORT, expect, test as base } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import {
  approveExpectedToolMutations,
  createTextSSE,
  createToolCallSSE,
  getCapturedToolRequests,
  sendWhenReady,
  setupCapturingToolLLM,
} from './helpers/ai-tool-call-mock';

const PROTOCOL_META_PATH = `${PAPER_PROTOCOL_PACKAGE_NAME}/.forge/protocol.json`;
const URL_CAPTURED_PDF_PATH = 'Sources/url-captured-paper.pdf';
const PROTOCOL_PACKAGE_LABEL =
  PAPER_PROTOCOL_PACKAGE_NAME.split('/').pop() ?? PAPER_PROTOCOL_PACKAGE_NAME;

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({
      name: 'paper-protocol',
      fixture: 'paperProtocolPdf',
    });
    await use(workspace);
    workspace.cleanup();
  },
});

async function waitForSidecar(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page
          .evaluate(async () => {
            const apiUrl = await window.electronAPI.config.getApiUrl();
            const response = await fetch(`${apiUrl}/health`);
            const health = (await response.json()) as { route_features?: unknown };
            return {
              status: response.status,
              ownsCurrentSession:
                Array.isArray(health.route_features) &&
                health.route_features.includes('auth.default-deny.v1'),
            };
          })
          .catch(() => ({ status: -1, ownsCurrentSession: false })),
      {
        timeout: 60_000,
        intervals: [250, 500, 1_000],
        message: `sidecar /health never came up on port ${ELECTRON_E2E_API_PORT}`,
      }
    )
    .toEqual({ status: 200, ownsCurrentSession: true });
}

test('paper-derived protocol URL capture preserves exact PDF bytes through Electron', async ({
  page,
  workspace,
}) => {
  await waitForSidecar(page);
  await page.evaluate(() => {
    (
      window as unknown as {
        __test?: { openChatTab: () => void };
      }
    ).__test?.openChatTab();
  });
  await setupCapturingToolLLM(page, [
    createToolCallSSE([
      {
        name: 'capture_paper_url',
        input: {
          url: 'https://1.1.1.1/e2e2315-paper.pdf',
          pdfOutputPath: URL_CAPTURED_PDF_PATH,
        },
      },
    ]),
    createTextSSE('Captured the paper as exact PDF bytes and kept its URL provenance.'),
  ]);

  await sendWhenReady(
    page,
    'Use https://1.1.1.1/e2e2315-paper.pdf as the paper source. Figure out its format.'
  );
  await approveExpectedToolMutations(page, ['capture_paper_url']);

  await expect(
    page.getByText('Captured the paper as exact PDF bytes and kept its URL provenance.')
  ).toBeVisible({ timeout: 30_000 });
  const trace = (await getCapturedToolRequests(page)).join('\n');
  const failureAt = trace.indexOf('DNAFORGE_TOOL_FAILURE');
  expect(
    failureAt,
    failureAt >= 0
      ? trace.slice(failureAt, failureAt + 2_000)
      : 'URL capture should complete without a dispatch failure.'
  ).toBe(-1);
  const capturedPath = join(workspace.dir, URL_CAPTURED_PDF_PATH);
  const fixtureBytes = readFileSync(join(workspace.dir, PAPER_PROTOCOL_PDF_FILE_NAME));
  await expect
    .poll(
      () => {
        try {
          return readFileSync(capturedPath).equals(fixtureBytes);
        } catch {
          return false;
        }
      },
      { timeout: 15_000 }
    )
    .toBe(true);

  expect(trace).toContain('capture_paper_url');
  expect(trace).toContain('https://1.1.1.1/e2e2315-paper.pdf');
  expect(trace).toContain(
    'sha256:ee66d2239b4b8134dc6d71873dbfae6c39c859353a361bdba59c977fa39eeb03'
  );
  expect(trace).toContain('\\"kind\\":\\"pdf\\"');
});

test('paper-derived protocol review opens and revises beside agent chat', async ({
  page,
  workspace,
}) => {
  await waitForSidecar(page);
  const agentEditedText = 'Agent revised the source-derived instructions after review.';
  const sourceSha256 = 'ee66d2239b4b8134dc6d71873dbfae6c39c859353a361bdba59c977fa39eeb03';
  const candidateSetId = `paper-set-${sourceSha256.slice(0, 24)}`;
  const candidateHash = await sha256PaperProtocolPayload({
    candidateSetId,
    ordinal: 1,
    label: 'paper-derived cloning protocol',
  });
  const candidateId = `paper-candidate-${candidateHash.slice('sha256:'.length, 'sha256:'.length + 24)}`;
  await page.evaluate(() => {
    (
      window as unknown as {
        __test?: { openChatTab: () => void };
      }
    ).__test?.openChatTab();
  });
  await setupCapturingToolLLM(page, [
    createToolCallSSE([
      {
        name: 'read_pdf',
        input: {
          path: PAPER_PROTOCOL_PDF_FILE_NAME,
          pageStart: 1,
          pageEnd: 2,
          maxCharacters: 50_000,
        },
      },
    ]),
    createToolCallSSE([
      {
        name: 'create_protocol_from_pdf',
        input: {
          pdfPath: PAPER_PROTOCOL_PDF_FILE_NAME,
          outputPath: PAPER_PROTOCOL_PACKAGE_NAME,
          title: 'Paper-derived cloning protocol',
          overview: 'Extracted from the supplied PDF. Missing cited details remain explicit holes.',
          steps: [
            {
              title: 'Protein Purification',
              instructions:
                'Cells were lysed in 20 mM Tris at 4 C and centrifuged for 30 min. The cleared lysate was retained on ice.',
              sourceStatus: 'source',
              evidenceBlockIds: ['p1-b4'],
            },
            {
              title: 'Resolved reference: Table S3',
              instructions: 'Primer pExample_F was used at 10 uM.',
              sourceStatus: 'resolved',
              evidenceBlockIds: ['p2-b2'],
            },
            {
              title: 'Hole: unresolved reference',
              instructions:
                'UNRESOLVED REFERENCE — reference 23 is not available in the supplied PDF. Source wording: The PCR cycling program was performed as described in reference 23.',
              sourceStatus: 'hole',
              evidenceBlockIds: ['p1-b6'],
            },
          ],
        },
      },
    ]),
    createToolCallSSE([
      {
        name: 'open_protocol_review',
        input: {
          pdfPath: PAPER_PROTOCOL_PDF_FILE_NAME,
          protocolPath: PROTOCOL_META_PATH,
          pdfLabel: 'Source paper',
          protocolLabel: 'Paper-derived cloning protocol',
        },
      },
    ]),
    createTextSSE('Opened the literal paper beside its native protocol.'),
    createToolCallSSE([
      {
        name: 'revise_protocol_step',
        input: {
          path: PROTOCOL_META_PATH,
          stepId: 'paper-step-1',
          contentText: agentEditedText,
        },
      },
    ]),
    createTextSSE('Revised the first protocol step and invalidated its old evidence link.'),
    createToolCallSSE([
      {
        name: 'select_protocol_candidate',
        input: {
          path: PROTOCOL_META_PATH,
          expectedCandidateId: candidateId,
          expectedRevision: 3,
        },
      },
    ]),
    createToolCallSSE([{ name: 'observe_app_state', input: {} }]),
    createToolCallSSE([
      {
        name: 'preview_finalize_paper_protocol',
        input: { path: PROTOCOL_META_PATH, expectedRevision: 4 },
      },
    ]),
    createTextSSE('Finalized the exact reviewed protocol revision.'),
  ]);
  const dynamicFinalizeSse = createToolCallSSE([
    {
      name: 'finalize_paper_protocol',
      input: {
        path: PROTOCOL_META_PATH,
        expectedRevision: 4,
        previewFingerprint: '__PREVIEW_FINGERPRINT__',
        idempotencyKey: 'accept-paper-protocol-revision-4',
      },
    },
  ]);
  await page.evaluate((template) => {
    const queuedFetch = window.fetch;
    let served = false;
    window.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (!served && url.includes('api.anthropic.com/v1/messages')) {
        const body = typeof init?.body === 'string' ? init.body : '';
        const normalized = body.replaceAll('\\', '');
        const fingerprint = normalized.match(/previewFingerprint":"(sha256:[a-f0-9]{64})/)?.[1];
        if (fingerprint) {
          served = true;
          const capture = window as unknown as { __capturedToolRequests?: string[] };
          capture.__capturedToolRequests?.push(body);
          return new Response(template.replace('__PREVIEW_FINGERPRINT__', fingerprint), {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream' },
          });
        }
      }
      return queuedFetch(input, init);
    };
  }, dynamicFinalizeSse);
  await sendWhenReady(page, 'Extract a protocol from this paper and open it beside our chat.');
  await approveExpectedToolMutations(page, ['create_protocol_from_pdf']);

  await expect(page.getByText('Opened the literal paper beside its native protocol.')).toBeVisible({
    timeout: 30_000,
  });
  const extractionTrace = (await getCapturedToolRequests(page)).join('\n');
  const extractionFailureAt = extractionTrace.search(/DNAFORGE_TOOL_FAILURE|"is_error"\s*:\s*true/);
  expect(
    extractionFailureAt,
    extractionFailureAt >= 0
      ? extractionTrace.slice(extractionFailureAt, extractionFailureAt + 2_000)
      : 'Agent extraction tools should complete without a dispatch failure.'
  ).toBe(-1);
  expect(extractionTrace).toContain('opendataloader-pdf');
  expect(extractionTrace).toContain('deterministic-local');
  expect(extractionTrace).toContain('\\"kind\\":\\"heading\\"');
  await expect(page.getByTestId('ai-input')).toBeVisible();
  await expect(page.getByTestId('pdf-tab')).toBeVisible();
  await expect(page.getByTestId('scientific-document-tab')).toBeVisible();
  await expect(page.locator('.pdf-text-layer')).toContainText('Protein Purification', {
    timeout: 15_000,
  });
  await expect(page.locator('[data-pdf-evidence-step="paper-step-1"]')).toHaveCount(1);
  await expect(
    page.getByRole('button', { name: 'Step 3: Hole: unresolved reference' })
  ).toBeVisible();
  const extractionRequests = (await getCapturedToolRequests(page)).join('\n');
  expect(extractionRequests).toContain('read_pdf');
  expect(extractionRequests).toContain('create_protocol_from_pdf');
  expect(extractionRequests).toContain('open_protocol_review');

  const secondStep = page.locator('[data-protocol-step-id="paper-step-2"]');
  await secondStep.getByRole('button', { name: 'Page 2' }).click();
  await expect(page.getByLabel('Current PDF page')).toHaveValue('2');
  await expect(
    page.locator('[data-testid="pdf-page"][data-pdf-page="2"] .pdf-text-layer')
  ).toContainText('Supplementary Table S3', { timeout: 15_000 });
  await expect(
    page.getByRole('button', { name: 'Step 2: Resolved reference: Table S3' })
  ).toBeVisible();

  await page.getByRole('button', { name: 'Previous page' }).click();
  await page.getByRole('button', { name: 'Step 3: Hole: unresolved reference' }).click();
  await expect(page.locator('[data-protocol-step-id="paper-step-3"]')).toHaveAttribute(
    'data-review-selected',
    'true'
  );

  await sendWhenReady(page, 'Revise the first step now.');
  await approveExpectedToolMutations(page, ['revise_protocol_step']);
  await expect(
    page.getByText('Revised the first protocol step and invalidated its old evidence link.')
  ).toBeVisible({ timeout: 30_000 });
  await expect
    .poll(
      async () => {
        const requests = (await getCapturedToolRequests(page)).join('\n');
        if (requests.includes('protocol-revision-')) return 'success';
        const failureAt = requests.indexOf('DNAFORGE_TOOL_FAILURE');
        return failureAt >= 0 ? requests.slice(failureAt, failureAt + 1_500) : 'waiting';
      },
      { timeout: 15_000 }
    )
    .toBe('success');
  await expect(page.getByTestId('protocol-review-workspace')).toHaveCount(0);
  await expect(page.getByTestId('paper-evidence-pane')).toHaveCount(0);
  await expect(page.getByLabel('Document title')).toHaveValue('Paper-derived cloning protocol');
  await expect(page.getByLabel('Step 1 content')).toHaveValue(agentEditedText);
  await expect(page.getByLabel('Step 2 content')).toHaveValue(
    'Primer pExample_F was used at 10 uM.'
  );
  await expect(page.getByLabel('Step 3 content')).toHaveValue(/UNRESOLVED REFERENCE/);

  await expect(page.locator('[data-source-evidence-segment]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Step 1: Protein Purification' })).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Step 3: Hole: unresolved reference' })
  ).toBeVisible();

  const filePath = join(workspace.dir, PROTOCOL_META_PATH);
  await expect
    .poll(
      () => JSON.parse(readFileSync(filePath, 'utf-8')).steps[0].content.content[0].content[0].text,
      { timeout: 5_000 }
    )
    .toBe(agentEditedText);
  const agentPersisted = JSON.parse(readFileSync(filePath, 'utf-8'));
  expect(agentPersisted.paperProtocol).toMatchObject({
    candidate: { status: 'proposed', ordinal: 1 },
    draft: { revision: 2, state: 'draft' },
    sources: [
      expect.objectContaining({
        extraction: {
          name: 'opendataloader-pdf',
          version: '2.5.1',
          mode: 'deterministic-local',
          configuration: 'xycut-cluster-safety-on-images-off',
        },
      }),
    ],
  });
  expect(agentPersisted.paperProtocol.evidence).not.toContainEqual(
    expect.objectContaining({ stepId: 'paper-step-1' })
  );

  const editedText = 'Cells were lysed, then the locally reviewed sample was retained.';
  await page.getByLabel('Step 1 content').fill(editedText);
  await expect(page.getByText('Unsaved', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();

  await expect
    .poll(
      () => JSON.parse(readFileSync(filePath, 'utf-8')).steps[0].content.content[0].content[0].text,
      { timeout: 5_000 }
    )
    .toBe(editedText);
  const persisted = JSON.parse(readFileSync(filePath, 'utf-8'));
  expect(persisted.steps[0].content.content[0].content[0]).toEqual({
    type: 'text',
    text: editedText,
  });
  expect(persisted.steps[2].content.content[0].content[0].text).toContain('UNRESOLVED REFERENCE');
  expect(persisted.version.sourceVersionId).toBe(
    'sha256:ee66d2239b4b8134dc6d71873dbfae6c39c859353a361bdba59c977fa39eeb03'
  );
  expect(persisted.provenance.provider).toBe('local-pdf');
  expect(persisted.paperProtocol).toMatchObject({
    candidate: { status: 'proposed' },
    draft: { revision: 3, state: 'draft' },
  });
  expect(persisted.paperProtocol.gaps).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ stepId: 'paper-step-3' }),
      expect.objectContaining({ stepId: 'paper-step-1' }),
    ])
  );

  await sendWhenReady(
    page,
    'I have reviewed this exact draft. Finalize it now, including the visible unresolved gap.'
  );
  await approveExpectedToolMutations(page, [
    'select_protocol_candidate',
    'finalize_paper_protocol',
  ]);
  await expect(page.getByText('Finalized the exact reviewed protocol revision.')).toBeVisible({
    timeout: 30_000,
  });
  await expect
    .poll(() => JSON.parse(readFileSync(filePath, 'utf-8')).paperProtocol, { timeout: 10_000 })
    .toMatchObject({
      candidate: { candidateId, status: 'selected' },
      draft: { revision: 4, state: 'finalized' },
      acceptedVersions: [
        expect.objectContaining({
          draftRevision: 4,
          finalizedBy: 'user',
          previewFingerprint: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
          idempotencyKeyHash: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
        }),
      ],
    });
  const accepted = JSON.parse(readFileSync(filePath, 'utf-8'));
  const acceptedVersion = accepted.paperProtocol.acceptedVersions[0];
  expect(acceptedVersion.payload.paperProtocol.acceptedVersions).toBeUndefined();
  expect(acceptedVersion.sourceHashes).toEqual([
    `sha256:ee66d2239b4b8134dc6d71873dbfae6c39c859353a361bdba59c977fa39eeb03`,
  ]);

  const retrySse = createToolCallSSE([
    {
      name: 'finalize_paper_protocol',
      input: {
        path: PROTOCOL_META_PATH,
        expectedRevision: 4,
        previewFingerprint: acceptedVersion.previewFingerprint,
        idempotencyKey: 'accept-paper-protocol-revision-4',
      },
    },
  ]);
  await page.evaluate(
    ([toolResponse, textResponse]) => {
      const state = window as unknown as { __toolMockQueue?: string[] };
      state.__toolMockQueue?.push(toolResponse, textResponse);
    },
    [retrySse, createTextSSE('Confirmed the same accepted version without duplicating it.')]
  );
  await sendWhenReady(page, 'Repeat that exact finalization request safely.');
  await approveExpectedToolMutations(page, ['finalize_paper_protocol']);
  await expect(
    page.getByText('Confirmed the same accepted version without duplicating it.')
  ).toBeVisible({ timeout: 30_000 });
  expect(JSON.parse(readFileSync(filePath, 'utf-8')).paperProtocol.acceptedVersions).toHaveLength(
    1
  );

  const finalizationTrace = (await getCapturedToolRequests(page)).join('\n');
  expect(finalizationTrace).toContain('observe_app_state');
  expect(finalizationTrace).toContain('select_protocol_candidate');
  expect(finalizationTrace).toContain('preview_finalize_paper_protocol');
  expect(finalizationTrace).toContain('finalize_paper_protocol');
  expect(finalizationTrace).not.toContain('DNAFORGE_TOOL_FAILURE');

  const scientificTab = page.locator('[role="tab"][data-tab-type="scientific-document"]');
  await scientificTab.locator('button[title="Close tab"]').click();
  await expect(page.getByTestId('scientific-document-tab')).toHaveCount(0);
  const file = page
    .locator('[data-testid="file-tree-item"]')
    .filter({ hasText: PROTOCOL_PACKAGE_LABEL });
  await file.dblclick();
  await expect(page.getByText(editedText, { exact: true })).toBeVisible();
  await expect(page.getByText(/UNRESOLVED REFERENCE/)).toBeVisible();
  await expect(page.getByLabel('Document title')).toBeDisabled();
  await expect(page.getByLabel('Step 1 content')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toHaveCount(0);
  const reopenedFromDisk = JSON.parse(readFileSync(filePath, 'utf-8'));
  expect(reopenedFromDisk.paperProtocol.acceptedVersions[0]).toEqual(acceptedVersion);
  await expect(
    page.getByTestId('scientific-document-tab').getByText(/failed|invalid/i)
  ).toHaveCount(0);
  await expect(page.getByTestId('toast-error')).toHaveCount(0);
});
