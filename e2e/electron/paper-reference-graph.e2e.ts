// @electron-lane linux
import { basename } from 'node:path';
import type { Page } from '@playwright/test';

import { expect, test as base } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import {
  approveExpectedToolMutations,
  createTextSSE,
  createToolCallSSE,
  getCapturedToolRequests,
  sendWhenReady,
  setupCapturingToolLLM,
} from './helpers/ai-tool-call-mock';

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({
      name: 'paper-reference-graph',
      fixture: 'paperReferenceGraphPdf',
    });
    await use(workspace);
    workspace.cleanup();
  },
});

test('records exact PDF reference evidence and reads it back through chat', async ({
  page,
  workspace,
}) => {
  test.setTimeout(120_000);
  await waitForSidecar(page);
  const pdfPath = basename(workspace.gbFile);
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
        input: { path: pdfPath, pageStart: 1, pageEnd: 1, maxCharacters: 50_000 },
      },
    ]),
    createToolCallSSE([
      {
        name: 'record_paper_reference_trace',
        input: {
          source: { kind: 'pdf', path: pdfPath, title: 'Synthetic reference paper' },
          traces: [
            {
              relationship: 'identifies_as',
              target: { scheme: 'pmcid', value: 'PMC999999999999' },
              evidenceBlockIds: ['p1-b4'],
            },
            {
              relationship: 'uses_method_from',
              target: { scheme: 'doi', value: '10.5555/dnaforge.reference.fixture' },
              evidenceBlockIds: ['p1-b6'],
            },
          ],
        },
      },
    ]),
    createToolCallSSE([
      {
        name: 'get_paper_reference_graph',
        input: { pdfPath, depth: 1, maxNodes: 25 },
      },
    ]),
    createTextSSE('Recorded two exact local reference traces and read the graph back.'),
  ]);

  await sendWhenReady(
    page,
    'Read this paper, record the publication identity and method reference supported by its exact evidence, then inspect the local graph.'
  );
  await approveExpectedToolMutations(page, ['record_paper_reference_trace']);

  await expect(
    page.getByText('Recorded two exact local reference traces and read the graph back.')
  ).toBeVisible({ timeout: 45_000 });
  const trace = (await getCapturedToolRequests(page)).join('\n');
  const failureAt = trace.indexOf('DNAFORGE_TOOL_FAILURE');
  expect(
    failureAt,
    failureAt >= 0
      ? trace.slice(failureAt, failureAt + 2_000)
      : 'Paper reference graph tools should complete without a dispatch failure.'
  ).toBe(-1);
  expect(trace).toContain('publication:pmc:PMC999999999999');
  expect(trace).toContain('publication:doi:10.5555/dnaforge.reference.fixture');
  expect(trace).toContain('This paper is identified as PMCID PMC999999999999.');
  expect(trace).toContain(
    'The upstream method was adapted from doi:10.5555/dnaforge.reference.fixture.'
  );
  expect(trace).toContain('paper://sha256/');
  expect(trace).toContain('opendataloader-pdf');
  expect(trace).toContain('deterministic-local');
  expect(trace).toContain('identifies_as');
  expect(trace).toContain('uses_method_from');
  expect(trace).toContain('\\"truncated\\":false');
});

async function waitForSidecar(page: Page): Promise<void> {
  await expect
    .poll(
      () =>
        page
          .evaluate(() => window.electronAPI.config.getSidecarStatus())
          .catch(() => 'unavailable'),
      {
        timeout: 60_000,
        intervals: [250, 500, 1_000],
        message: 'sidecar never reached authenticated ready state',
      }
    )
    .toBe('ready');
}
