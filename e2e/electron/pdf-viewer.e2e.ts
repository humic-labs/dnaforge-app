// @electron-lane linux
import { basename } from 'node:path';
import type { Page, Worker } from '@playwright/test';
import type { ProtocolReviewRegistration } from '../../apps/desktop/src/features/paper-protocol-review/public/store';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';
import { expect, fileTreeItemByName, test as electronTest } from './electron-fixtures';
import { createTestWorkspace } from './fixtures/git-workspace';

const test = electronTest.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({
      name: 'pdf-viewer',
      fixture: 'paperProtocolPdf',
    });
    await use(workspace);
    workspace.cleanup();
  },
});

async function openPaper(page: Page, pdfPath: string) {
  const file = fileTreeItemByName(page, basename(pdfPath));
  await expect(file).toBeVisible({ timeout: 15_000 });
  await file.dblclick();
  await expect(page.locator('[role="tab"][data-tab-type="pdf"]')).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.getByTestId('pdf-tab')).toBeVisible({ timeout: 15_000 });
}

async function soleOwnedPdfWorker(live: () => Worker[]): Promise<Worker> {
  await expect.poll(() => live().length).toBe(1);
  const [worker] = live();
  if (!worker) throw new Error('Owned PDF worker missing');
  return worker;
}

function pdfPage(page: Page, pageNumber: number) {
  return page.locator(`[data-testid="pdf-page"][data-pdf-page="${pageNumber}"]`);
}

function assertPdfPageHasContent(
  page: Page,
  pageNumber: number,
  options: { minNonBackground: number }
) {
  return assertCanvasHasContentEventually(page, 'pdf-tab', {
    ...options,
    canvasSelector: `[data-pdf-page="${pageNumber}"] canvas`,
  });
}

test('opens and paints literal PDF pages with navigation and selectable text', async ({
  page,
  workspace,
}) => {
  const pdfPath = workspace.files[0];
  if (!pdfPath) throw new Error('PDF workspace fixture was not materialized.');
  await openPaper(page, pdfPath);

  await expect(page.getByLabel('Current PDF page')).toHaveValue('1');
  await expect(pdfPage(page, 1).locator('.pdf-text-layer')).toContainText('Protein Purification', {
    timeout: 15_000,
  });
  await assertPdfPageHasContent(page, 1, { minNonBackground: 200 });

  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(page.getByLabel('Current PDF page')).toHaveValue('2');
  await expect(pdfPage(page, 2).locator('.pdf-text-layer')).toContainText(
    'Supplementary Table S3',
    {
      timeout: 15_000,
    }
  );
  await assertPdfPageHasContent(page, 2, { minNonBackground: 100 });

  const beforeWidth = await pdfPage(page, 2).getByTestId('pdf-page-canvas').getAttribute('width');
  await page.getByTestId('pdf-tab').getByRole('button', { name: 'Zoom in', exact: true }).click();
  await expect(page.getByText('120%')).toBeVisible();
  await expect
    .poll(async () => pdfPage(page, 2).getByTestId('pdf-page-canvas').getAttribute('width'))
    .not.toBe(beforeWidth);
  await expect(page.getByTestId('pdf-tab-error')).toHaveCount(0);
});

function controlledPdf(revision: 'A' | 'B', { firstPageHasText = true } = {}): Buffer {
  const streams = [1, 2].map((page) =>
    page === 1 && !firstPageHasText
      ? '0 0 0 rg 40 650 180 60 re f'
      : `BT /F1 18 Tf 40 700 Td (Controlled revision ${revision} page ${page}) Tj ET`
  );
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 5 0 R] /Count 2 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${Buffer.byteLength(streams[0])} >>\nstream\n${streams[0]}\nendstream`,
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 7 0 R >> >> /Contents 6 0 R >>',
    `<< /Length ${Buffer.byteLength(streams[1])} >>\nstream\n${streams[1]}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let result = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(result));
    result += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(result);
  result += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  result += offsets
    .slice(1)
    .map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`)
    .join('');
  result += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(result);
}
async function control(
  page: Page,
  action: 'hold' | 'release' | 'fail' | 'entered' | 'reset',
  phase: 'bytes' | 'document' | 'page' | 'canvas' | 'text' = 'text'
): Promise<number> {
  return page.evaluate(
    async ({ action, phase }) => {
      const bridge = (
        window as Window & { __test: { pdfTestControl: (a: string, p: string) => Promise<number> } }
      ).__test;
      return bridge.pdfTestControl(action, phase);
    },
    { action, phase }
  );
}

test('a painted PDF page without selectable text remains readable and navigation restores text', async ({
  page,
  workspace,
}) => {
  const { writeFileSync } = await import('node:fs');
  const path = workspace.files[0];
  if (!path) throw new Error('Controlled PDF path missing');
  writeFileSync(path, controlledPdf('A', { firstPageHasText: false }));
  await openPaper(page, path);

  const artwork = pdfPage(page, 1);
  await expect(artwork).toHaveAttribute('data-render-phase', 'ready');
  await expect(artwork.getByRole('status')).toHaveText('This page has no selectable text.');
  await expect(artwork.locator('.pdf-text-layer')).toHaveText('');
  await expect(artwork.getByTestId('pdf-page-error')).toHaveCount(0);
  await assertPdfPageHasContent(page, 1, { minNonBackground: 200 });

  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(page.getByLabel('Current PDF page')).toHaveValue('2');
  const textPage = pdfPage(page, 2);
  await expect(textPage).toHaveAttribute('data-render-phase', 'ready');
  await expect(textPage.getByText('This page has no selectable text.')).toHaveCount(0);
  await expect(textPage.locator('.pdf-text-layer')).toContainText('Controlled revision A page 2');
  await assertPdfPageHasContent(page, 2, { minNonBackground: 100 });
  await expect(page.getByTestId('pdf-tab-error')).toHaveCount(0);
});

test('late text from a superseded page cannot enter the current native page generation', async ({
  page,
  workspace,
}) => {
  const { writeFileSync } = await import('node:fs');
  const path = workspace.files[0];
  if (!path) throw new Error('Controlled PDF path missing');
  writeFileSync(path, controlledPdf('A'));
  await control(page, 'hold', 'text');
  await openPaper(page, path);
  await expect.poll(() => control(page, 'entered', 'text')).toBe(1);
  const older = await pdfPage(page, 1).getAttribute('data-render-generation');
  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(pdfPage(page, 2)).toHaveAttribute('data-render-phase', 'ready');
  await expect(pdfPage(page, 2).locator('.pdf-text-layer')).toContainText(
    'Controlled revision A page 2'
  );
  expect(await pdfPage(page, 2).getAttribute('data-render-generation')).not.toBe(older);
  await control(page, 'release', 'text');
  await expect(pdfPage(page, 2).locator('.pdf-text-layer')).not.toContainText('page 1');
  await expect(pdfPage(page, 2).locator('.pdf-owned-text-generation')).toHaveCount(1);
  await assertPdfPageHasContent(page, 2, { minNonBackground: 100 });
});

test('a late canvas completion leaves the current PDF zoom generation intact', async ({
  page,
  workspace,
}) => {
  const { writeFileSync } = await import('node:fs');
  const path = workspace.files[0];
  if (!path) throw new Error('Controlled PDF path missing');
  writeFileSync(path, controlledPdf('A'));
  await control(page, 'hold', 'canvas');
  try {
    await openPaper(page, path);
    await expect.poll(() => control(page, 'entered', 'canvas')).toBe(1);
    const currentPage = pdfPage(page, 1);
    const canvas = currentPage.getByTestId('pdf-page-canvas');
    const oldGeneration = await currentPage.getAttribute('data-render-generation');
    const oldWidth = Number(await canvas.getAttribute('width'));
    expect(oldGeneration).toBeTruthy();
    expect(oldWidth).toBeGreaterThan(0);
    await expect(currentPage).toHaveAttribute('data-render-phase', 'rendering');

    const pdf = page.getByTestId('pdf-tab');
    await pdf.getByRole('button', { name: 'Zoom in', exact: true }).click();
    await expect(pdf.getByText('120%', { exact: true })).toBeVisible();
    await expect(currentPage).toHaveAttribute('data-render-phase', 'ready');
    const currentGeneration = await currentPage.getAttribute('data-render-generation');
    const currentWidth = await canvas.getAttribute('width');
    expect(currentGeneration).toBeTruthy();
    expect(currentGeneration).not.toBe(oldGeneration);
    expect(Number(currentWidth)).toBeGreaterThan(oldWidth);

    await control(page, 'release', 'canvas');
    await expect(page.getByLabel('Current PDF page')).toHaveValue('1');
    await expect(currentPage).toHaveAttribute('data-render-generation', currentGeneration ?? '');
    await expect(currentPage).toHaveAttribute('data-render-phase', 'ready');
    await expect(canvas).toHaveAttribute('width', currentWidth ?? '');
    await expect(currentPage.locator('.pdf-owned-text-generation')).toHaveCount(1);
    await expect(currentPage.locator('.pdf-text-layer')).toContainText(
      'Controlled revision A page 1'
    );
    await assertPdfPageHasContent(page, 1, { minNonBackground: 100 });
    await expect(page.getByTestId('pdf-tab-error')).toHaveCount(0);
  } finally {
    await control(page, 'reset');
  }
});

test('native current source identity follows atomic and in-place replacements without losing reading context', async ({
  page,
  workspace,
}) => {
  const { writeFileSync, renameSync } = await import('node:fs');
  const { createHash } = await import('node:crypto');
  const path = workspace.files[0];
  if (!path) throw new Error('Controlled PDF path missing');
  const a = controlledPdf('A');
  const b = controlledPdf('B');
  writeFileSync(path, a);
  await openPaper(page, path);
  await expect(pdfPage(page, 1)).toHaveAttribute('data-render-phase', 'ready');
  await page.getByRole('button', { name: 'Next page' }).click();
  await page.getByTestId('pdf-tab').getByRole('button', { name: 'Zoom in', exact: true }).click();
  const registered = () =>
    page.evaluate(async (path) => {
      const bridge = (
        window as Window & {
          __test: { pdfReviewStateForTest: () => Promise<Record<string, { sha256: string }>> };
        }
      ).__test;
      return (await bridge.pdfReviewStateForTest())[path]?.sha256;
    }, path);
  await expect.poll(registered).toBe(createHash('sha256').update(a).digest('hex'));
  writeFileSync(`${path}.controlled-next`, b);
  renameSync(`${path}.controlled-next`, path);
  await expect(pdfPage(page, 2).locator('.pdf-text-layer')).toContainText(
    'Controlled revision B page 2'
  );
  await expect.poll(registered).toBe(createHash('sha256').update(b).digest('hex'));
  await expect(page.getByLabel('Current PDF page')).toHaveValue('2');
  await expect(page.getByText('120%')).toBeVisible();
  writeFileSync(path, a);
  await expect(pdfPage(page, 2).locator('.pdf-text-layer')).toContainText(
    'Controlled revision A page 2'
  );
  await expect.poll(registered).toBe(createHash('sha256').update(a).digest('hex'));
});

test('native page and text failures offer retry while retaining intended page and zoom', async ({
  page,
  workspace,
}) => {
  const { writeFileSync } = await import('node:fs');
  const { createHash } = await import('node:crypto');
  const path = workspace.files[0];
  if (!path) throw new Error('Controlled PDF path missing');
  const bytes = controlledPdf('A');
  writeFileSync(path, bytes);
  await openPaper(page, path);
  await expect(pdfPage(page, 1)).toHaveAttribute('data-render-phase', 'ready');
  const registration: ProtocolReviewRegistration = {
    protocolPath: `${workspace.dir}/controlled.dnaforge-protocol.json`,
    title: 'Controlled protocol',
    candidate: {
      candidateSetId: 'controlled-set',
      candidateId: 'controlled-candidate',
      ordinal: 1,
      label: 'Controlled candidate',
      status: 'proposed',
    },
    draftRevision: 0,
    draftState: 'draft',
    gapCount: 0,
    sourceKinds: ['pdf'],
    sources: [
      {
        sourceId: 'controlled-source',
        title: 'Controlled paper',
        workspacePath: basename(path),
        absolutePath: path,
        sha256: createHash('sha256').update(bytes).digest('hex'),
        pageCount: 2,
      },
    ],
    steps: [
      {
        id: 'controlled-step',
        ordinal: 1,
        title: 'Controlled step',
        anchors: [
          {
            anchorId: 'controlled-anchor',
            sourceId: 'controlled-source',
            page: 1,
            quote: 'Harmless synthetic passage.',
            rects: [{ x: 0.05, y: 0.08, width: 0.6, height: 0.06 }],
          },
        ],
      },
    ],
  };
  await page.evaluate(async (registration) => {
    const bridge = (
      window as Window & {
        __test: {
          pdfReviewStateForTest: (registration: ProtocolReviewRegistration) => Promise<unknown>;
        };
      }
    ).__test;
    await bridge.pdfReviewStateForTest(registration);
  }, registration);
  const evidence = page.getByRole('button', { name: 'Step 1: Controlled step', exact: true });
  await expect(evidence).toHaveCount(1);
  await evidence.click();
  await expect(evidence).toHaveAttribute('aria-pressed', 'true');
  await expect(evidence).toBeInViewport({ ratio: 1 });
  await expect(evidence).toHaveAttribute('data-pdf-evidence-anchor', 'controlled-anchor');
  await assertPdfPageHasContent(page, 1, { minNonBackground: 100 });
  for (const [index, phase] of (['page', 'canvas', 'text'] as const).entries()) {
    await expect(evidence).toBeVisible();
    await expect(evidence).toHaveAttribute('aria-pressed', 'true');
    await expect(evidence).toBeInViewport({ ratio: 1 });
    await control(page, 'fail', phase);
    await page.getByTestId('pdf-tab').getByRole('button', { name: 'Zoom in', exact: true }).click();
    await expect(page.getByTestId('pdf-page-error')).toBeVisible();
    await expect(evidence).toHaveCount(0);
    await expect(page.locator('[data-pdf-evidence-step]')).toHaveCount(0);
    await expect(page.getByLabel('Current PDF page')).toHaveValue('1');
    await expect(page.getByText(`${120 + index * 20}%`, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Retry page' }).click();
    await expect(pdfPage(page, 1)).toHaveAttribute('data-render-phase', 'ready');
    await expect(pdfPage(page, 1).locator('.pdf-text-layer')).toContainText(
      'Controlled revision A page 1'
    );
    await expect(page.getByLabel('Current PDF page')).toHaveValue('1');
    await expect(page.getByText(`${120 + index * 20}%`, { exact: true })).toBeVisible();
    await expect(evidence).toBeVisible();
    await expect(evidence).toHaveAttribute('aria-pressed', 'true');
    await expect(evidence).toHaveAttribute('data-pdf-evidence-step', 'controlled-step');
    await expect(evidence).toHaveAttribute('data-pdf-evidence-anchor', 'controlled-anchor');
    await expect(evidence).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId('pdf-evidence-mismatch')).toHaveCount(0);
    await assertPdfPageHasContent(page, 1, { minNonBackground: 100 });
  }
  await expect(page.getByText('160%')).toBeVisible();
});

test('genuine malformed PDF bytes refuse loading and watched recovery retains reading context and evidence', async ({
  page,
  workspace,
}) => {
  const { writeFileSync, readFileSync, renameSync } = await import('node:fs');
  const { createHash } = await import('node:crypto');
  const path = workspace.files[0];
  if (!path) throw new Error('Controlled PDF path missing');
  const valid = controlledPdf('A');
  const malformed = Buffer.from(
    '%PDF-1.7\nControlled malformed source with no PDF objects.\n%%EOF\n'
  );
  const digest = createHash('sha256').update(valid).digest('hex');
  writeFileSync(path, valid);
  await openPaper(page, path);
  await page.getByRole('button', { name: 'Next page' }).click();
  await page.getByTestId('pdf-tab').getByRole('button', { name: 'Zoom in', exact: true }).click();
  await expect(pdfPage(page, 2)).toHaveAttribute('data-render-phase', 'ready');
  await expect(pdfPage(page, 2).locator('.pdf-text-layer')).toContainText(
    'Controlled revision A page 2'
  );
  await expect(page.getByLabel('Current PDF page')).toHaveValue('2');
  await expect(page.getByText('120%', { exact: true })).toBeVisible();

  const registration: ProtocolReviewRegistration = {
    protocolPath: `${workspace.dir}/malformed-recovery.dnaforge-protocol.json`,
    title: 'Controlled recovery protocol',
    candidate: {
      candidateSetId: 'recovery-set',
      candidateId: 'recovery-candidate',
      ordinal: 1,
      label: 'Controlled recovery',
      status: 'proposed',
    },
    draftRevision: 0,
    draftState: 'draft',
    gapCount: 0,
    sourceKinds: ['pdf'],
    sources: [
      {
        sourceId: 'recovery-source',
        title: 'Controlled paper',
        workspacePath: basename(path),
        absolutePath: path,
        sha256: digest,
        pageCount: 2,
      },
    ],
    steps: [
      {
        id: 'recovery-step',
        ordinal: 1,
        title: 'Controlled recovery step',
        anchors: [
          {
            anchorId: 'recovery-anchor',
            sourceId: 'recovery-source',
            page: 2,
            quote: 'Harmless synthetic passage.',
            rects: [{ x: 0.05, y: 0.08, width: 0.6, height: 0.06 }],
          },
        ],
      },
    ],
  };
  await page.evaluate(async (registration) => {
    const bridge = (
      window as Window & {
        __test: {
          pdfReviewStateForTest: (registration: ProtocolReviewRegistration) => Promise<unknown>;
        };
      }
    ).__test;
    await bridge.pdfReviewStateForTest(registration);
  }, registration);
  const evidence = page.getByRole('button', {
    name: 'Step 1: Controlled recovery step',
    exact: true,
  });
  await expect(evidence).toHaveCount(1);
  await evidence.click();
  await expect(evidence).toHaveAttribute('aria-pressed', 'true');
  await expect(evidence).toHaveAttribute('data-pdf-evidence-anchor', 'recovery-anchor');
  await expect(evidence).toBeInViewport({ ratio: 1 });
  await assertPdfPageHasContent(page, 2, { minNonBackground: 100 });
  const originalWidth = await pdfPage(page, 2).getByTestId('pdf-page-canvas').getAttribute('width');
  const originalPageGeneration = await pdfPage(page, 2).getAttribute('data-render-generation');
  if (!originalWidth || !originalPageGeneration)
    throw new Error('Expected the valid PDF canvas and current generation');
  const registered = () =>
    page.evaluate(async (path) => {
      const bridge = (
        window as Window & {
          __test: {
            pdfReviewStateForTest: () => Promise<
              Record<string, { sha256: string; pageCount: number; generationId?: string }>
            >;
          };
        }
      ).__test;
      return (await bridge.pdfReviewStateForTest())[path] ?? null;
    }, path);
  await expect.poll(registered).toMatchObject({ sha256: digest, pageCount: 2 });
  const originalRegistration = await registered();
  expect(originalRegistration?.generationId).toBeTruthy();

  writeFileSync(`${path}.malformed-next`, malformed);
  renameSync(`${path}.malformed-next`, path);
  expect(readFileSync(path)).toEqual(malformed);
  const loadError = page.getByTestId('pdf-tab-error');
  await expect(loadError).toBeVisible();
  await expect(loadError).toContainText('This PDF could not be loaded.');
  await expect(page.getByTestId('pdf-page')).toHaveCount(0);
  await expect(page.getByTestId('pdf-page-error')).toHaveCount(0);
  await expect(page.getByTestId('pdf-page-canvas')).toHaveCount(0);
  await expect(page.locator('.pdf-text-layer, .pdf-owned-text-generation')).toHaveCount(0);
  await expect(page.locator('[data-pdf-evidence-step]')).toHaveCount(0);
  await expect.poll(registered).toBeNull();

  const retry = loadError.getByRole('button', { name: 'Retry PDF', exact: true });
  const previousRetry = await page.evaluateHandle(() => {
    const clicked: { element: HTMLButtonElement | null; connectedAtClick: boolean } = {
      element: null,
      connectedAtClick: false,
    };
    const observe = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return;
      const button = event.target.closest('button');
      if (
        !(button instanceof HTMLButtonElement) ||
        button.textContent?.trim() !== 'Retry PDF' ||
        !button.closest('[data-testid="pdf-tab-error"]')
      )
        return;
      clicked.element = button;
      clicked.connectedAtClick = button.isConnected;
      document.removeEventListener('click', observe, true);
    };
    document.addEventListener('click', observe, true);
    return { clicked, stop: () => document.removeEventListener('click', observe, true) };
  });
  try {
    await retry.click();
    expect(await previousRetry.evaluate(({ clicked }) => clicked.connectedAtClick)).toBe(true);
    await expect
      .poll(() => previousRetry.evaluate(({ clicked }) => clicked.element?.isConnected))
      .toBe(false);
    await expect(loadError).toBeVisible();
    await expect(loadError).toContainText('This PDF could not be loaded.');
    expect(readFileSync(path)).toEqual(malformed);
    await expect(page.getByTestId('pdf-page')).toHaveCount(0);
    await expect(page.getByTestId('pdf-page-canvas')).toHaveCount(0);
    await expect(page.locator('.pdf-text-layer, [data-pdf-evidence-step]')).toHaveCount(0);
    await expect.poll(registered).toBeNull();
  } finally {
    try {
      await previousRetry.evaluate(({ stop }) => stop());
    } finally {
      await previousRetry.dispose();
    }
  }

  writeFileSync(`${path}.valid-next`, valid);
  renameSync(`${path}.valid-next`, path);
  await expect(pdfPage(page, 2)).toHaveAttribute('data-render-phase', 'ready');
  await expect(loadError).toHaveCount(0);
  await expect(page.getByTestId('pdf-page-error')).toHaveCount(0);
  await expect(pdfPage(page, 2).locator('.pdf-text-layer')).toContainText(
    'Controlled revision A page 2'
  );
  await expect(pdfPage(page, 2).locator('.pdf-owned-text-generation')).toHaveCount(1);
  await expect(page.getByLabel('Current PDF page')).toHaveValue('2');
  await expect(page.getByText('120%', { exact: true })).toBeVisible();
  await expect(pdfPage(page, 2).getByTestId('pdf-page-canvas')).toHaveAttribute(
    'width',
    originalWidth
  );
  expect(await pdfPage(page, 2).getAttribute('data-render-generation')).not.toBe(
    originalPageGeneration
  );
  await expect(evidence).toHaveCount(1);
  await expect(evidence).toHaveAttribute('aria-pressed', 'true');
  await expect(evidence).toHaveAttribute('data-pdf-evidence-step', 'recovery-step');
  await expect(evidence).toHaveAttribute('data-pdf-evidence-anchor', 'recovery-anchor');
  await expect(evidence).toBeInViewport({ ratio: 1 });
  await expect(page.getByTestId('pdf-evidence-mismatch')).toHaveCount(0);
  await expect.poll(registered).toMatchObject({ sha256: digest, pageCount: 2 });
  const recoveredRegistration = await registered();
  expect(recoveredRegistration?.generationId).toBeTruthy();
  expect(recoveredRegistration?.generationId).not.toBe(originalRegistration?.generationId);
  expect(readFileSync(path)).toEqual(valid);
  await assertPdfPageHasContent(page, 2, { minNonBackground: 100 });
});

test('closing a delayed PDF retires its actual raw worker and late content cannot enter a fresh reopen', async ({
  page,
  workspace,
}) => {
  test.skip(
    true,
    'known issue: race — E2E-6188. The test-only text-layer hold catches whichever render pass arrives first, not page 1.'
  );
  const { writeFileSync } = await import('node:fs');
  const { createHash } = await import('node:crypto');
  const path = workspace.files[0];
  if (!path) throw new Error('Controlled PDF path missing');
  const a = controlledPdf('A');
  const b = controlledPdf('B');
  const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
  const tabs = page.locator('[role="tab"][data-tab-type="pdf"]');
  await expect(tabs).toHaveCount(0);
  const baseline = page.workers();
  await test.info().attach('pdf-worker-baseline', {
    body: JSON.stringify({ workerURLs: baseline.map((worker) => worker.url()) }),
    contentType: 'application/json',
  });
  type WorkerTarget = ReturnType<Page['workers']>[number];
  let cancelledWorker: WorkerTarget | undefined;
  let reopenedWorker: WorkerTarget | undefined;
  let cancelledClosed = false;
  let reopenedClosed = false;
  const onCancelledClose = () => {
    cancelledClosed = true;
  };
  const onReopenedClose = () => {
    reopenedClosed = true;
  };
  let activeOwnedTabId: string | null = null;
  let oldPage: import('@playwright/test').ElementHandle<HTMLElement | SVGElement> | null = null;
  const additionalWorkers = () => page.workers().filter((worker) => !baseline.includes(worker));
  const registered = () =>
    page.evaluate(async (path) => {
      const bridge = (
        window as Window & {
          __test: {
            pdfReviewStateForTest: () => Promise<
              Record<string, { sha256: string; pageCount: number; generationId?: string }>
            >;
          };
        }
      ).__test;
      return (await bridge.pdfReviewStateForTest())[path] ?? null;
    }, path);
  const pinEvidence = async (bytes: Buffer, revision: 'A' | 'B') => {
    const registration: ProtocolReviewRegistration = {
      protocolPath: `${workspace.dir}/worker-cancellation.dnaforge-protocol.json`,
      title: 'Controlled worker protocol',
      candidate: {
        candidateSetId: 'worker-set',
        candidateId: 'worker-candidate',
        ordinal: 1,
        label: 'Controlled worker',
        status: 'proposed',
      },
      draftRevision: 0,
      draftState: 'draft',
      gapCount: 0,
      sourceKinds: ['pdf'],
      sources: [
        {
          sourceId: 'worker-source',
          title: 'Controlled paper',
          workspacePath: basename(path),
          absolutePath: path,
          sha256: digest(bytes),
          pageCount: 2,
        },
      ],
      steps: [
        {
          id: 'worker-step',
          ordinal: 1,
          title: `Controlled worker step ${revision}`,
          anchors: [
            {
              anchorId: `worker-anchor-${revision}`,
              sourceId: 'worker-source',
              page: 1,
              quote: 'Harmless synthetic passage.',
              rects: [{ x: 0.05, y: 0.08, width: 0.6, height: 0.06 }],
            },
          ],
        },
      ],
    };
    await page.evaluate(async (registration) => {
      const bridge = (
        window as Window & {
          __test: {
            pdfReviewStateForTest: (registration: ProtocolReviewRegistration) => Promise<unknown>;
          };
        }
      ).__test;
      await bridge.pdfReviewStateForTest(registration);
    }, registration);
  };
  const isPdfWorker = (worker: WorkerTarget) =>
    worker.evaluate(
      () =>
        typeof (
          globalThis as typeof globalThis & {
            pdfjsWorker?: {
              WorkerMessageHandler?: { initializeFromPort?: unknown };
            };
          }
        ).pdfjsWorker?.WorkerMessageHandler?.initializeFromPort === 'function'
    );
  try {
    writeFileSync(path, a);
    await pinEvidence(a, 'A');
    await control(page, 'hold', 'text');
    await openPaper(page, path);
    activeOwnedTabId = await tabs.getAttribute('data-tab-id');
    if (!activeOwnedTabId) throw new Error('Controlled PDF tab identity missing');
    await expect.poll(() => control(page, 'entered', 'text')).toBe(1);
    await expect.poll(registered).toMatchObject({ sha256: digest(a), pageCount: 2 });
    const firstRegistration = await registered();
    expect(firstRegistration?.generationId).toBeTruthy();
    cancelledWorker = await soleOwnedPdfWorker(additionalWorkers);
    cancelledWorker.on('close', onCancelledClose);
    expect(await isPdfWorker(cancelledWorker)).toBe(true);
    await test.info().attach('pdf-worker-cancel-target', {
      body: JSON.stringify({
        url: cancelledWorker.url(),
        generation: firstRegistration?.generationId,
      }),
      contentType: 'application/json',
    });
    await assertPdfPageHasContent(page, 1, { minNonBackground: 100 });
    await expect(page.locator('.pdf-owned-text-generation')).toHaveCount(0);
    await expect(page.locator('[data-pdf-evidence-step]')).toHaveCount(0);
    oldPage = await pdfPage(page, 1).elementHandle();
    if (!oldPage) throw new Error('Delayed PDF page missing');
    const firstPageGeneration = await oldPage.getAttribute('data-render-generation');
    expect(firstPageGeneration).toBeTruthy();
    await page.getByTestId(`tab-close-${activeOwnedTabId}`).click();
    await expect(tabs).toHaveCount(0);
    activeOwnedTabId = null;
    await expect.poll(() => cancelledClosed).toBe(true);
    await expect.poll(() => page.workers().includes(cancelledWorker!)).toBe(false);
    await expect.poll(() => additionalWorkers().length).toBe(0);
    await expect.poll(registered).toBeNull();
    await expect(page.getByTestId('pdf-page-canvas')).toHaveCount(0);
    await expect(page.locator('.pdf-text-layer, [data-pdf-evidence-step]')).toHaveCount(0);
    expect(await oldPage.evaluate((element) => element.isConnected)).toBe(false);

    writeFileSync(path, b);
    await pinEvidence(b, 'B');
    await openPaper(page, path);
    activeOwnedTabId = await tabs.getAttribute('data-tab-id');
    if (!activeOwnedTabId) throw new Error('Reopened controlled PDF tab identity missing');
    await expect.poll(registered).toMatchObject({ sha256: digest(b), pageCount: 2 });
    reopenedWorker = await soleOwnedPdfWorker(additionalWorkers);
    reopenedWorker.on('close', onReopenedClose);
    expect(reopenedWorker).not.toBe(cancelledWorker);
    expect(await isPdfWorker(reopenedWorker)).toBe(true);
    await expect(pdfPage(page, 1)).toHaveAttribute('data-render-phase', 'ready');
    await expect(pdfPage(page, 1).locator('.pdf-text-layer')).toContainText(
      'Controlled revision B page 1'
    );
    await expect.poll(registered).toMatchObject({ sha256: digest(b), pageCount: 2 });
    const reopenedRegistration = await registered();
    expect(reopenedRegistration?.generationId).toBeTruthy();
    expect(reopenedRegistration?.generationId).not.toBe(firstRegistration?.generationId);
    const currentPageGeneration = await pdfPage(page, 1).getAttribute('data-render-generation');
    expect(currentPageGeneration).toBeTruthy();
    expect(currentPageGeneration).not.toBe(firstPageGeneration);
    const evidence = page.getByRole('button', {
      name: 'Step 1: Controlled worker step B',
      exact: true,
    });
    await evidence.click();
    await expect(evidence).toHaveAttribute('aria-pressed', 'true');
    await expect(evidence).toBeInViewport({ ratio: 1 });
    await assertPdfPageHasContent(page, 1, { minNonBackground: 100 });
    await control(page, 'release', 'text');
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
    expect(await oldPage.evaluate((element) => element.isConnected)).toBe(false);
    expect(
      await oldPage.evaluate(
        (element) => element.querySelectorAll('.pdf-owned-text-generation').length
      )
    ).toBe(0);
    await expect(pdfPage(page, 1)).toHaveAttribute(
      'data-render-generation',
      currentPageGeneration!
    );
    await expect(pdfPage(page, 1).locator('.pdf-owned-text-generation')).toHaveCount(1);
    await expect(pdfPage(page, 1).locator('.pdf-text-layer')).toContainText(
      'Controlled revision B page 1'
    );
    await expect(pdfPage(page, 1).locator('.pdf-text-layer')).not.toContainText(
      'Controlled revision A'
    );
    await expect(
      page.getByRole('button', { name: 'Step 1: Controlled worker step A', exact: true })
    ).toHaveCount(0);
    await expect(evidence).toHaveCount(1);
    await expect(evidence).toHaveAttribute('aria-pressed', 'true');
    await expect(evidence).toHaveAttribute('data-pdf-evidence-anchor', 'worker-anchor-B');
    await expect(page.getByTestId('pdf-tab-error')).toHaveCount(0);
    await expect(page.getByTestId('pdf-page-error')).toHaveCount(0);
    await expect(page.getByTestId('pdf-evidence-mismatch')).toHaveCount(0);
    expect(await registered()).toEqual(reopenedRegistration);
    expect(reopenedClosed).toBe(false);
    expect(additionalWorkers()).toHaveLength(1);
    expect(additionalWorkers()).toContain(reopenedWorker);
    await assertPdfPageHasContent(page, 1, { minNonBackground: 100 });
    await test.info().attach('pdf-worker-reopen-target', {
      body: JSON.stringify({
        url: reopenedWorker.url(),
        generation: reopenedRegistration?.generationId,
        cancelledClosed,
      }),
      contentType: 'application/json',
    });
    await page.getByTestId(`tab-close-${activeOwnedTabId}`).click();
    await expect(tabs).toHaveCount(0);
    activeOwnedTabId = null;
    await expect.poll(() => reopenedClosed).toBe(true);
    await expect.poll(() => page.workers().includes(reopenedWorker!)).toBe(false);
    await expect.poll(() => additionalWorkers().length).toBe(0);
    await expect.poll(registered).toBeNull();
  } finally {
    try {
      await control(page, 'release', 'text');
      if (activeOwnedTabId) await page.getByTestId(`tab-close-${activeOwnedTabId}`).click();
    } finally {
      cancelledWorker?.removeListener('close', onCancelledClose);
      reopenedWorker?.removeListener('close', onReopenedClose);
      await oldPage?.dispose();
    }
  }
});

test('an actual owned worker runtime error offers same-context Retry with a distinct healthy worker', async ({
  page,
  workspace,
}) => {
  const { writeFileSync } = await import('node:fs');
  const { createHash } = await import('node:crypto');
  const path = workspace.files[0];
  if (!path) throw new Error('Controlled PDF path missing');
  const bytes = controlledPdf('A');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const tabs = page.locator('[role="tab"][data-tab-type="pdf"]');
  await expect(tabs).toHaveCount(0);
  const baseline = page.workers();
  type WorkerTarget = ReturnType<Page['workers']>[number];
  let failedWorker: WorkerTarget | undefined;
  let recoveredWorker: WorkerTarget | undefined;
  let failedClosed = false;
  let recoveredClosed = false;
  let ownedTabId: string | null = null;
  const onFailedClose = () => {
    failedClosed = true;
  };
  const onRecoveredClose = () => {
    recoveredClosed = true;
  };
  const additional = () => page.workers().filter((worker) => !baseline.includes(worker));
  const isPdfWorker = (worker: WorkerTarget) =>
    worker.evaluate(
      () =>
        typeof (
          globalThis as typeof globalThis & {
            pdfjsWorker?: {
              WorkerMessageHandler?: { initializeFromPort?: unknown };
            };
          }
        ).pdfjsWorker?.WorkerMessageHandler?.initializeFromPort === 'function'
    );
  const registered = () =>
    page.evaluate(async (path) => {
      const bridge = (
        window as Window & {
          __test: {
            pdfReviewStateForTest: () => Promise<
              Record<string, { sha256: string; pageCount: number; generationId?: string }>
            >;
          };
        }
      ).__test;
      return (await bridge.pdfReviewStateForTest())[path] ?? null;
    }, path);
  await test.info().attach('pdf-error-worker-baseline', {
    body: JSON.stringify({ workerURLs: baseline.map((worker) => worker.url()) }),
    contentType: 'application/json',
  });
  try {
    writeFileSync(path, bytes);
    await openPaper(page, path);
    ownedTabId = await tabs.getAttribute('data-tab-id');
    if (!ownedTabId) throw new Error('Controlled PDF tab missing');
    await expect(pdfPage(page, 1)).toHaveAttribute('data-render-phase', 'ready');
    failedWorker = await soleOwnedPdfWorker(additional);
    failedWorker.on('close', onFailedClose);
    expect(await isPdfWorker(failedWorker)).toBe(true);
    await page.getByRole('button', { name: 'Next page' }).click();
    await page.getByTestId('pdf-tab').getByRole('button', { name: 'Zoom in', exact: true }).click();
    await expect(pdfPage(page, 2)).toHaveAttribute('data-render-phase', 'ready');
    await expect(pdfPage(page, 2).locator('.pdf-text-layer')).toContainText(
      'Controlled revision A page 2'
    );
    const registration: ProtocolReviewRegistration = {
      protocolPath: `${workspace.dir}/worker-error.dnaforge-protocol.json`,
      title: 'Controlled error protocol',
      candidate: {
        candidateSetId: 'error-set',
        candidateId: 'error-candidate',
        ordinal: 1,
        label: 'Controlled error',
        status: 'proposed',
      },
      draftRevision: 0,
      draftState: 'draft',
      gapCount: 0,
      sourceKinds: ['pdf'],
      sources: [
        {
          sourceId: 'error-source',
          title: 'Controlled paper',
          workspacePath: basename(path),
          absolutePath: path,
          sha256,
          pageCount: 2,
        },
      ],
      steps: [
        {
          id: 'error-step',
          ordinal: 1,
          title: 'Controlled error step',
          anchors: [
            {
              anchorId: 'error-anchor',
              sourceId: 'error-source',
              page: 2,
              quote: 'Harmless synthetic passage.',
              rects: [{ x: 0.05, y: 0.08, width: 0.6, height: 0.06 }],
            },
          ],
        },
      ],
    };
    await page.evaluate(async (registration) => {
      const bridge = (
        window as Window & {
          __test: {
            pdfReviewStateForTest: (registration: ProtocolReviewRegistration) => Promise<unknown>;
          };
        }
      ).__test;
      await bridge.pdfReviewStateForTest(registration);
    }, registration);
    const evidence = page.getByRole('button', {
      name: 'Step 1: Controlled error step',
      exact: true,
    });
    await evidence.click();
    await expect(evidence).toHaveAttribute('aria-pressed', 'true');
    await expect(evidence).toBeInViewport({ ratio: 1 });
    await expect(page.getByLabel('Current PDF page')).toHaveValue('2');
    await expect(page.getByText('120%', { exact: true })).toBeVisible();
    await expect.poll(registered).toMatchObject({ sha256, pageCount: 2 });
    const before = await registered();
    expect(before?.generationId).toBeTruthy();
    await assertPdfPageHasContent(page, 2, { minNonBackground: 100 });
    await failedWorker.evaluate(() => {
      setTimeout(() => {
        throw new Error('Controlled asynchronous PDF worker fault');
      }, 0);
    });
    const error = page.getByTestId('pdf-tab-error');
    await expect(error).toBeVisible();
    await expect(error).toContainText('This PDF could not be loaded.');
    await expect(error).not.toContainText('Controlled asynchronous PDF worker fault');
    await expect(page.getByRole('button', { name: 'Retry PDF', exact: true })).toBeEnabled();
    await expect(page.getByTestId('pdf-page-canvas')).toHaveCount(0);
    await expect(page.locator('.pdf-text-layer, [data-pdf-evidence-step]')).toHaveCount(0);
    await expect.poll(registered).toBeNull();
    await expect.poll(() => failedClosed).toBe(true);
    await expect.poll(() => page.workers().includes(failedWorker!)).toBe(false);
    await expect.poll(() => additional().length).toBe(0);
    const next = page.waitForEvent('worker', {
      predicate: (worker) => !baseline.includes(worker) && worker !== failedWorker,
      timeout: 15_000,
    });
    [recoveredWorker] = await Promise.all([
      next,
      page.getByRole('button', { name: 'Retry PDF', exact: true }).click(),
    ]);
    recoveredWorker.on('close', onRecoveredClose);
    expect(recoveredWorker).not.toBe(failedWorker);
    expect(additional()).toHaveLength(1);
    expect(additional()).toContain(recoveredWorker);
    expect(await isPdfWorker(recoveredWorker)).toBe(true);
    await expect(pdfPage(page, 2)).toHaveAttribute('data-render-phase', 'ready');
    await expect(error).toHaveCount(0);
    await expect(page.getByTestId('pdf-page-error')).toHaveCount(0);
    await expect(page.getByLabel('Current PDF page')).toHaveValue('2');
    await expect(page.getByText('120%', { exact: true })).toBeVisible();
    await expect(pdfPage(page, 2).locator('.pdf-text-layer')).toContainText(
      'Controlled revision A page 2'
    );
    await expect(pdfPage(page, 2).locator('.pdf-owned-text-generation')).toHaveCount(1);
    await expect(evidence).toHaveCount(1);
    await expect(evidence).toHaveAttribute('aria-pressed', 'true');
    await expect(evidence).toHaveAttribute('data-pdf-evidence-anchor', 'error-anchor');
    await expect(evidence).toBeInViewport({ ratio: 1 });
    await expect(page.getByTestId('pdf-evidence-mismatch')).toHaveCount(0);
    await expect.poll(registered).toMatchObject({ sha256, pageCount: 2 });
    const after = await registered();
    expect(after?.generationId).toBeTruthy();
    expect(after?.generationId).not.toBe(before?.generationId);
    expect(recoveredClosed).toBe(false);
    await assertPdfPageHasContent(page, 2, { minNonBackground: 100 });
    await test.info().attach('pdf-worker-error-retry-targets', {
      body: JSON.stringify({
        failedURL: failedWorker.url(),
        recoveredURL: recoveredWorker.url(),
        failedClosed,
        oldGeneration: before?.generationId,
        currentGeneration: after?.generationId,
      }),
      contentType: 'application/json',
    });
    await page.getByTestId(`tab-close-${ownedTabId}`).click();
    await expect(tabs).toHaveCount(0);
    ownedTabId = null;
    await expect.poll(() => recoveredClosed).toBe(true);
    await expect.poll(() => page.workers().includes(recoveredWorker!)).toBe(false);
    await expect.poll(registered).toBeNull();
  } finally {
    try {
      if (ownedTabId) await page.getByTestId(`tab-close-${ownedTabId}`).click();
    } finally {
      failedWorker?.removeListener('close', onFailedClose);
      recoveredWorker?.removeListener('close', onRecoveredClose);
    }
  }
});
