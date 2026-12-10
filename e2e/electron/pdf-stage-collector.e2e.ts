// @electron-lane linux
import { readFileSync, statSync } from 'node:fs';
import type { Page, TestInfo } from '@playwright/test';
import { fileTreeItemByName } from './electron-fixtures';
import {
  expect,
  nativeWorkflowPrivacy,
  test as nativeTest,
  workflowConsent,
  type WorkflowCollector,
  type WorkflowEvent,
} from './helpers/native-workflow-telemetry';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';
import { sanitizeClosedBetaProperties } from '../../apps/desktop/src/shared/analytics-allowlist';
import { CLOSED_BETA_EVENT_PROPERTIES } from '../../apps/desktop/src/shared/analytics-registry.generated';
import type { PdfStage } from '../../apps/desktop/src/features/pdf/telemetry';
import type { PdfTestPhase } from '../../apps/desktop/src/features/pdf/pdf-test-controls';

const FILE = 'paper-protocol-synthetic.pdf';
const SOURCE_SHA = 'ee66d2239b4b8134dc6d71873dbfae6c39c859353a361bdba59c977fa39eeb03';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PDF_KEYS = new Set<string>(CLOSED_BETA_EVENT_PROPERTIES.pdf_stage);
const PRIVATE_VALUES = [
  FILE,
  SOURCE_SHA,
  `sha256:${SOURCE_SHA}`,
  `pdf:${SOURCE_SHA.slice(0, 24)}`,
  'DNAForge Paper-to-Protocol Fixture',
  'Paper-derived cloning protocol',
  'Cells were lysed in 20 mM Tris at 4 C and centrifuged for 30 min.',
  'Cells were lysed in 20 mM Tris at 4 °C and centrifuged for 30 min.',
  'Primer pExample_F was used at 10 uM.',
  'Primer pExample_F was used at 10 µM.',
  'paper-anchor-protein-purification',
  'paper-anchor-table-s3',
  'https://doi.org/10.1000/example',
];

if (process.env.DNAFORGE_E2E_LIVE_EXTERNAL === '1' || process.env.COMPUTE_LIVE_EXECUTE === '1') {
  throw new Error('Contained PDF capture refuses inherited live external execution');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function uuid(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw new Error('Missing opaque PDF UUID');
  return value;
}

function properties(event: WorkflowEvent): Record<string, unknown> {
  if (event.event !== 'pdf_stage' || !event.properties) throw new Error('Missing PDF receipt');
  const raw = event.properties;
  const safe = sanitizeClosedBetaProperties(raw);
  for (const key of PDF_KEYS) {
    if (key in raw) expect(raw[key]).toEqual(safe[key]);
  }
  for (const key of Object.keys(raw)) {
    if (key.startsWith('pdf_')) expect(PDF_KEYS.has(key)).toBe(true);
  }
  for (const key of ['source_path', 'sha256', 'quote', 'page', 'page_number', 'rect', 'rects']) {
    expect(raw).not.toHaveProperty(key);
  }
  uuid(raw.operation_id);
  uuid(raw.pdf_generation_id);
  expect(raw.feature_area).toBe('file');
  expect(typeof raw.pdf_started_at_ms).toBe('number');
  expect(typeof raw.occurred_at_ms).toBe('number');
  expect(Number(raw.occurred_at_ms)).toBeGreaterThanOrEqual(Number(raw.pdf_started_at_ms));
  return raw;
}

async function stage(
  collector: WorkflowCollector,
  after: number,
  expected: PdfStage,
  operationId?: string,
  generationId?: string
) {
  return properties(
    await collector.waitForAcceptedEvent(
      (event) =>
        event.event === 'pdf_stage' &&
        event.properties?.pdf_stage === expected &&
        (operationId === undefined || event.properties.operation_id === operationId) &&
        (generationId === undefined || event.properties.pdf_generation_id === generationId),
      { after, timeoutMs: 15_000 }
    )
  );
}

async function control(
  page: Page,
  action: 'hold' | 'release' | 'fail' | 'entered' | 'reset',
  phase: PdfTestPhase = 'bytes'
) {
  return page.evaluate(
    async ({ action, phase }) => {
      const bridge = '__test' in window ? window.__test : null;
      if (
        !bridge ||
        typeof bridge !== 'object' ||
        !('pdfTestControl' in bridge) ||
        typeof bridge.pdfTestControl !== 'function'
      ) {
        throw new Error('Maintained PDF phase control unavailable');
      }
      const result: unknown = await bridge.pdfTestControl(action, phase);
      if (typeof result !== 'number') throw new Error('Invalid PDF phase observation');
      return result;
    },
    { action, phase }
  );
}

async function readiness(page: Page) {
  return page.evaluate(() => {
    const bridge = '__test' in window ? window.__test : null;
    if (
      !bridge ||
      typeof bridge !== 'object' ||
      !('analyticsPreidentity' in bridge) ||
      typeof bridge.analyticsPreidentity !== 'function'
    ) {
      throw new Error('Passive analytics readiness probe unavailable');
    }
    const reader: unknown = bridge.analyticsPreidentity();
    if (
      !reader ||
      typeof reader !== 'object' ||
      !('read' in reader) ||
      typeof reader.read !== 'function'
    ) {
      throw new Error('Passive analytics readiness reader unavailable');
    }
    const value: unknown = reader.read();
    if (
      !value ||
      typeof value !== 'object' ||
      !('ready' in value) ||
      typeof value.ready !== 'boolean' ||
      !('consentClass' in value) ||
      typeof value.consentClass !== 'string'
    ) {
      throw new Error('Invalid passive analytics readiness observation');
    }
    return { ready: value.ready, consentClass: value.consentClass };
  });
}

async function generation(page: Page, previous?: string, panel: 'chat' | 'paper' = 'chat') {
  const current = page.locator(`#panel-${panel}`).getByTestId('pdf-page');
  if (previous !== undefined) {
    await expect(current).not.toHaveAttribute('data-render-generation', previous);
  }
  await expect(current).toHaveAttribute('data-render-phase', 'ready');
  return uuid(await current.getAttribute('data-render-generation'));
}

async function open(page: Page) {
  const item = fileTreeItemByName(page, FILE);
  await expect(item).toBeVisible({ timeout: 15_000 });
  await item.dblclick();
  await expect(
    page.locator('#panel-chat').locator('[role="tab"][data-tab-type="pdf"]')
  ).toBeVisible();
  await expect(page.locator('[role="tab"][data-tab-type="pdf"]')).toHaveCount(1);
}

async function close(page: Page, panel: 'chat' | 'paper' = 'chat') {
  const tabs = page.locator(`#panel-${panel}`).locator('[role="tab"][data-tab-type="pdf"]');
  const id = await tabs.getAttribute('data-tab-id');
  if (!id) throw new Error('Actual PDF tab identity missing');
  await page.getByTestId(`tab-close-${id}`).click();
  await expect(tabs).toHaveCount(0);
}

async function currentRegistration(page: Page) {
  return page.evaluate(async (name) => {
    const bridge = '__test' in window ? window.__test : null;
    if (
      !bridge ||
      typeof bridge !== 'object' ||
      !('pdfReviewStateForTest' in bridge) ||
      typeof bridge.pdfReviewStateForTest !== 'function'
    ) {
      throw new Error('Native PDF registration observation unavailable');
    }
    const rows: unknown = await bridge.pdfReviewStateForTest();
    if (!rows || typeof rows !== 'object') throw new Error('Invalid PDF registration table');
    for (const [path, row] of Object.entries(rows)) {
      if (
        path.endsWith(`/${name}`) &&
        row &&
        typeof row === 'object' &&
        'generationId' in row &&
        typeof row.generationId === 'string' &&
        'sha256' in row &&
        typeof row.sha256 === 'string'
      ) {
        return { path, sha256: row.sha256, generationId: row.generationId };
      }
    }
    return null;
  }, FILE);
}

function hasMaskedMutation(value: unknown, expected: string): boolean {
  if (Array.isArray(value)) {
    const pairedNodes = value.some((addition: unknown) => {
      if (!isRecord(addition) || !isRecord(addition.node)) return false;
      const node = addition.node;
      if (
        node.type !== 2 ||
        node.tagName !== 'output' ||
        !isRecord(node.attributes) ||
        node.attributes.class !== 'pdf-sdk-replay-witness' ||
        typeof node.id !== 'number'
      )
        return false;
      return (
        value.some(
          (child: unknown) =>
            isRecord(child) &&
            child.parentId === node.id &&
            isRecord(child.node) &&
            child.node.type === 3 &&
            child.node.textContent === expected
        ) ||
        (Array.isArray(node.childNodes) &&
          node.childNodes.some(
            (child: unknown) =>
              isRecord(child) && child.type === 3 && child.textContent === expected
          ))
      );
    });
    return pairedNodes || value.some((entry) => hasMaskedMutation(entry, expected));
  }
  if (!isRecord(value)) return false;
  return Object.values(value).some((entry) => hasMaskedMutation(entry, expected));
}

function ledgerRows(path: string): Record<string, unknown>[] {
  return readFileSync(path, 'utf8')
    .trim()
    .split('\n')
    .map((line) => {
      const row: unknown = JSON.parse(line);
      if (!isRecord(row)) throw new Error('Invalid maintained wire ledger row');
      return row;
    });
}

async function report(page: Page, collector: WorkflowCollector, info: TestInfo) {
  await collector.waitForAcceptedEvent(
    (event) =>
      event.event === '$snapshot' &&
      Array.isArray(event.properties?.$snapshot_data) &&
      event.properties.$snapshot_data.length > 0,
    { timeoutMs: 15_000 }
  );
  const barrier = `PDF688_PRIVATE_REPLAY_${crypto.randomUUID()}`;
  await nativeWorkflowPrivacy(collector, [barrier]);
  const ledgerPath = info.outputPath('workflow-wire.jsonl');
  const after = ledgerRows(ledgerPath).length;
  await page.evaluate((text) => {
    const output = document.createElement('output');
    output.className = 'pdf-sdk-replay-witness';
    output.textContent = text;
    document.body.append(output);
  }, barrier);
  await expect
    .poll(() =>
      ledgerRows(ledgerPath)
        .slice(after)
        .some(
          (row) =>
            row.responseStatus === 200 &&
            row.decodeError === '' &&
            hasMaskedMutation([row.parsed, row.nestedReplay], barrier.replace(/\S/g, '*'))
        )
    )
    .toBe(true);
  await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });
  expect(collector.findLeaks([...PRIVATE_VALUES, barrier], { ignoreReplay: false })).toEqual([]);
  expect(statSync(ledgerPath).mode & 0o777).toBe(0o600);
  const wire = ledgerRows(ledgerPath);
  for (const row of wire) {
    expect(row.decodeError).toBe('');
    expect(Number(row.responseStatus)).toBeGreaterThanOrEqual(200);
    expect(Number(row.responseStatus)).toBeLessThan(300);
  }
  const rows = collector
    .eventsSince()
    .filter((event) => event.event === 'pdf_stage')
    .map(properties);
  await info.attach('pdf-sdk-stage-correlation', {
    body: Buffer.from(
      JSON.stringify({
        source: process.env.GITHUB_SHA ?? null,
        receivedPdfEvents: rows,
        postPdfReplayObserved: true,
        ignoreReplay: false,
        localOrHosted: process.env.CI ? 'hosted' : 'local',
        requestCount: wire.length,
      })
    ),
    contentType: 'application/json',
  });
  await page
    .locator('output.pdf-sdk-replay-witness')
    .evaluateAll((elements) => elements.forEach((element) => element.remove()));
}

const test = nativeTest.extend<{ presetPdfGeneration: string }>({
  presetPdfGeneration: [
    async ({ page, workflowCollector: collector, electronApp }, use, info) => {
      expect(new URL(collector.url).hostname).toBe('127.0.0.1');
      const runtime = await electronApp.evaluate(({ app }) => ({
        versions: process.versions,
        appVersion: app.getVersion(),
        appPath: app.getAppPath(),
      }));
      await info.attach('pdf-sdk-native-runtime', {
        body: Buffer.from(JSON.stringify(runtime)),
        contentType: 'application/json',
      });
      await page.waitForFunction(() => {
        const scenarios = '__scenarios' in window ? window.__scenarios : null;
        return (
          scenarios !== null &&
          typeof scenarios === 'object' &&
          'applyDevScenarioPreset' in scenarios &&
          typeof scenarios.applyDevScenarioPreset === 'function'
        );
      });
      await page.evaluate(async () => {
        const scenarios = '__scenarios' in window ? window.__scenarios : null;
        if (
          !scenarios ||
          typeof scenarios !== 'object' ||
          !('applyDevScenarioPreset' in scenarios) ||
          typeof scenarios.applyDevScenarioPreset !== 'function'
        )
          throw new Error('Native scenario materializer unavailable');
        await scenarios.applyDevScenarioPreset('paper-derived-protocol');
      });
      await workflowConsent(page);
      await expect.poll(() => readiness(page)).toEqual({ ready: true, consentClass: 'on' });
      const presetPdfGeneration = await generation(page, undefined, 'paper');
      await expect.poll(() => currentRegistration(page)).toMatchObject({ sha256: SOURCE_SHA });
      const registration = await currentRegistration(page);
      if (!registration) throw new Error('Native PDF registration missing');
      await nativeWorkflowPrivacy(collector, [
        ...PRIVATE_VALUES,
        registration.path,
        registration.path.slice(0, -FILE.length),
      ]);
      await close(page, 'paper');
      await expect(page.locator('[role="tab"][data-tab-type="pdf"]')).toHaveCount(0);
      await expect(page.getByTestId('pdf-page')).toHaveCount(0);
      const explicitPanel = page.locator('#panel-chat');
      await explicitPanel.locator('[role="tab"][data-tab-type="chat"]').click();
      await expect(explicitPanel.locator('[data-panel-focused]')).toHaveAttribute(
        'data-panel-focused',
        'true'
      );
      await use(presetPdfGeneration);
    },
    { auto: true },
  ],
});

test.afterEach(async ({ page }) => {
  await control(page, 'reset');
});

test('real PDF SDK receipts correlate current page generations and citation arrivals without source content', async ({
  page,
  presetPdfGeneration,
  workflowCollector: collector,
}, info) => {
  const previous = presetPdfGeneration;
  const after = collector.cursor();
  await open(page);
  const accepted = await stage(collector, after, 'accepted');
  expect(accepted.pdf_origin).toBe('explicit');
  const op = uuid(accepted.operation_id);
  const parsed = await stage(collector, after, 'parsed', op);
  await expect
    .poll(() => currentRegistration(page))
    .toMatchObject({ generationId: parsed.pdf_generation_id });
  const registered = await currentRegistration(page);
  expect(parsed.pdf_generation_id).toBe(registered?.generationId);
  const firstGeneration = await generation(page, previous);
  await stage(collector, after, 'canvas_complete', op, firstGeneration);
  await stage(collector, after, 'text_ready', op, firstGeneration);
  await stage(collector, after, 'page_presented', op, firstGeneration);
  await stage(collector, after, 'first_page_presented', op, firstGeneration);
  await assertCanvasHasContentEventually(page, 'pdf-page', { minNonBackground: 200 });
  await expect(page.locator('#panel-chat').locator('.pdf-text-layer')).toContainText(
    'Protein Purification'
  );
  await page
    .getByTestId('panel-chat')
    .getByTestId('pdf-tab')
    .getByRole('button', { name: 'Next page', exact: true })
    .click();
  await expect(page.locator('#panel-chat').getByLabel('Current PDF page')).toHaveValue('2');
  const secondGeneration = await generation(page, firstGeneration);
  expect(secondGeneration).not.toBe(firstGeneration);
  await stage(collector, after, 'page_presented', op, secondGeneration);
  await expect(page.locator('#panel-chat').locator('.pdf-text-layer')).toContainText(
    'Supplementary Table S3'
  );
  const citationAfter = collector.cursor();
  const target = page
    .getByTestId('panel-chat')
    .locator('[data-pdf-evidence-step="paper-protocol-step-supplement"]');
  await expect(target).toBeVisible();
  await target.click();
  const arrival = await stage(collector, citationAfter, 'citation_arrived', op, secondGeneration);
  const citationId = uuid(arrival.pdf_citation_id);
  const request = properties(
    await collector.waitForAcceptedEvent(
      (event) =>
        event.event === 'pdf_stage' &&
        event.properties?.pdf_stage === 'citation_requested' &&
        event.properties.operation_id === op &&
        event.properties.pdf_citation_id === citationId,
      { after: citationAfter, timeoutMs: 15_000 }
    )
  );
  expect(request.pdf_generation_id).toBe(registered?.generationId);
  await expect(target).toHaveAttribute('aria-pressed', 'true');
  await expect(target).toBeInViewport({ ratio: 1 });
  await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });
  await report(page, collector, info);
  const firstPresentations = collector
    .eventsSince(after)
    .filter(
      (event) =>
        event.event === 'pdf_stage' &&
        event.properties?.operation_id === op &&
        event.properties.pdf_stage === 'first_page_presented'
    );
  const insertIds = firstPresentations.map((event) => {
    const id = event.properties?.$insert_id;
    if (typeof id !== 'string' || id.length === 0) throw new Error('Missing SDK insert identity');
    return id;
  });
  expect(new Set(insertIds).size).toBe(1);
});

test('real PDF SDK cancellation retires a mounted read before parse and gives a reopen a new operation', async ({
  page,
  workflowCollector: collector,
}, info) => {
  await control(page, 'hold');
  const after = collector.cursor();
  await open(page);
  await expect.poll(() => control(page, 'entered')).toBe(1);
  const accepted = await stage(collector, after, 'accepted');
  const op = uuid(accepted.operation_id);
  await close(page);
  const cancelled = await stage(collector, after, 'cancelled', op);
  expect(cancelled.pdf_reason).toBe('closed');
  await control(page, 'release');
  await collector.expectNoEvent(
    (event) =>
      event.event === 'pdf_stage' &&
      event.properties?.operation_id === op &&
      ['parsed', 'page_presented', 'citation_arrived'].includes(String(event.properties.pdf_stage)),
    { after, quietMs: 1_000 }
  );
  const reopenedAfter = collector.cursor();
  await open(page);
  const reopened = await stage(collector, reopenedAfter, 'accepted');
  expect(uuid(reopened.operation_id)).not.toBe(op);
  await stage(
    collector,
    reopenedAfter,
    'first_page_presented',
    uuid(reopened.operation_id),
    await generation(page)
  );
  await report(page, collector, info);
  expect(
    collector
      .eventsSince(after)
      .filter(
        (event) =>
          event.event === 'pdf_stage' &&
          event.properties?.operation_id === op &&
          ['parsed', 'page_presented', 'citation_arrived'].includes(
            String(event.properties.pdf_stage)
          )
      )
  ).toEqual([]);
});

test('real PDF SDK failure and retry retain intended context and separate failed and presented generations', async ({
  page,
  presetPdfGeneration,
  workflowCollector: collector,
}, info) => {
  const previous = presetPdfGeneration;
  const after = collector.cursor();
  await open(page);
  const accepted = await stage(collector, after, 'accepted');
  const op = uuid(accepted.operation_id);
  const first = await generation(page, previous);
  await stage(collector, after, 'first_page_presented', op, first);
  await page
    .getByTestId('panel-chat')
    .getByTestId('pdf-tab')
    .getByRole('button', { name: 'Next page', exact: true })
    .click();
  await generation(page, first);
  await control(page, 'fail', 'text');
  const failedAfter = collector.cursor();
  await page
    .getByTestId('panel-chat')
    .getByTestId('pdf-tab')
    .getByRole('button', { name: 'Zoom in', exact: true })
    .click();
  await expect(page.locator('#panel-chat').getByTestId('pdf-page-error')).toBeVisible();
  const failed = await stage(collector, failedAfter, 'failed', op);
  expect(failed.pdf_reason).toBe('text');
  await page
    .getByTestId('panel-chat')
    .getByTestId('pdf-page-error')
    .getByRole('button', { name: 'Retry page', exact: true })
    .click();
  const current = await generation(page, uuid(failed.pdf_generation_id));
  expect(current).not.toBe(failed.pdf_generation_id);
  await stage(collector, failedAfter, 'retry', op, uuid(failed.pdf_generation_id));
  await stage(collector, failedAfter, 'page_presented', op, current);
  await expect(page.locator('#panel-chat').getByLabel('Current PDF page')).toHaveValue('2');
  await expect(
    page.locator('#panel-chat').getByTestId('pdf-tab').getByText('120%', { exact: true })
  ).toBeVisible();
  await report(page, collector, info);
  expect(
    collector
      .eventsSince(failedAfter)
      .filter(
        (event) =>
          event.event === 'pdf_stage' &&
          event.properties?.operation_id === op &&
          event.properties.pdf_generation_id === failed.pdf_generation_id &&
          ['page_presented', 'first_page_presented', 'citation_arrived'].includes(
            String(event.properties.pdf_stage)
          )
      )
  ).toEqual([]);
});

test('real consent revocation suppresses old and opted-out PDF origins without revival on opt-in', async ({
  page,
  presetPdfGeneration,
  workflowCollector: collector,
}, info) => {
  const previous = presetPdfGeneration;
  await control(page, 'hold');
  const after = collector.cursor();
  await open(page);
  await expect.poll(() => control(page, 'entered')).toBe(1);
  const old = await stage(collector, after, 'accepted');
  await workflowConsent(page, false);
  await expect.poll(() => readiness(page)).toEqual({ ready: false, consentClass: 'off' });
  await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });
  const disabledAfter = collector.cursor();
  await control(page, 'release');
  const oldGeneration = await generation(page, previous);
  await open(page);
  const optedOutGeneration = await generation(page, oldGeneration);
  await collector.expectNoEvent((event) => event.event === 'pdf_stage', {
    after: disabledAfter,
    quietMs: 1_000,
  });
  await workflowConsent(page, true);
  await expect.poll(() => readiness(page)).toEqual({ ready: true, consentClass: 'on' });
  const resumedAfter = collector.cursor();
  await page
    .getByTestId('panel-chat')
    .getByTestId('pdf-tab')
    .getByRole('button', { name: 'Zoom in', exact: true })
    .click();
  const resumedGeneration = await generation(page, optedOutGeneration);
  await collector.expectNoEvent((event) => event.event === 'pdf_stage', {
    after: resumedAfter,
    quietMs: 1_000,
  });
  const freshAfter = collector.cursor();
  await open(page);
  const fresh = await stage(collector, freshAfter, 'accepted');
  expect(uuid(fresh.operation_id)).not.toBe(old.operation_id);
  await stage(
    collector,
    freshAfter,
    'first_page_presented',
    uuid(fresh.operation_id),
    await generation(page, resumedGeneration)
  );
  await report(page, collector, info);
  expect(
    collector
      .eventsSince(disabledAfter)
      .filter(
        (event) =>
          event.event === 'pdf_stage' && event.properties?.operation_id !== fresh.operation_id
      )
  ).toEqual([]);
});
