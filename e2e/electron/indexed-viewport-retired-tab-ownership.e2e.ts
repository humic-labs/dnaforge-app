// @electron-lane linux
import type { RendererTestWindow } from '../../apps/desktop/src/test/renderer-test-bridge';
import { randomUUID, createHash } from 'node:crypto';
import { readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { unzipSync } from 'fflate';
import type { Page } from '@playwright/test';
import type { useCanvasStore } from '../../apps/desktop/src/features/canvas/public/store';
import type {
  ActivePixiLinearRendererOperationSnapshot,
  WebGLSnapshot,
} from '../../packages/core/genome-renderer/src/webgl-registry';
import { expect, mergeTests } from '@playwright/test';
import { test as base, fileTreeItemByName } from './electron-fixtures';
import { createNcbiDatasetsReferenceFixture } from './custom-reference-import/fixtures';
import {
  installIndexedViewportRetirementCapture,
  type IndexedViewportRetirementCapture,
} from './helpers/indexed-viewport-retirement';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';
import {
  nativeWorkflowPrivacy,
  test as telemetryTest,
  workflowConsent,
} from './helpers/native-workflow-telemetry';

const SAVED = { start0: 100_000, end0: 110_000 };
const RETIRED = { start0: 200_000, end0: 210_000 };
const SOURCE_NAME = 'owned-source.gff3';
const SOURCE_LENGTH = 320_000;
const LARGE_SOURCE_LENGTH = 5_120_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

const test = base.extend<{ largeSource: boolean }>({
  largeSource: [false, { option: true }],
  workspace: async ({ workspace, largeSource }, use, info) => {
    const reference = createNcbiDatasetsReferenceFixture(workspace.dir);
    const entries = unzipSync(readFileSync(reference.zipPath));
    const fasta =
      entries[
        `ncbi_dataset/data/${reference.accession}/${reference.accession}_fixture_genomic.fna`
      ];
    const gff = entries[`ncbi_dataset/data/${reference.accession}/genomic.gff`];
    if (!fasta || !gff) throw new Error('The maintained synthetic fixture members are missing');
    const sourceSeqId = reference.contigs[0].sourceSeqId;
    const fastaRecords = Buffer.from(fasta)
      .toString('utf8')
      .split(/(?=^>)/mu)
      .filter((record) => record.slice(1).split(/\s/u)[0] === sourceSeqId);
    if (fastaRecords.length !== 1)
      throw new Error('The selected synthetic FASTA source is not unique');
    let sourceFasta = fastaRecords[0];
    if (largeSource) {
      const [header, ...fastaLines] = sourceFasta.trimEnd().split('\n');
      const bases = `${fastaLines.join('\n')}\n`;
      sourceFasta = `${header}\n${bases.repeat(LARGE_SOURCE_LENGTH / SOURCE_LENGTH)}`;
    }
    const sourceGff = Buffer.from(gff)
      .toString('utf8')
      .split('\n')
      .filter((line) => {
        if (line.startsWith('##sequence-region ')) return line.split(/\s/u)[1] === sourceSeqId;
        return line === '' || line.startsWith('#') || line.split('\t')[0] === sourceSeqId;
      })
      .map((line) => {
        if (!largeSource) return line;
        if (line.startsWith('##sequence-region '))
          return `##sequence-region ${sourceSeqId} 1 ${LARGE_SOURCE_LENGTH}`;
        const fields = line.split('\t');
        if (fields[2] !== 'region') return line;
        fields[4] = String(LARGE_SOURCE_LENGTH);
        fields[8] = fields[8].replace(`:1..${SOURCE_LENGTH};`, `:1..${LARGE_SOURCE_LENGTH};`);
        return fields.join('\t');
      })
      .join('\n');
    writeFileSync(join(workspace.dir, SOURCE_NAME), sourceGff);
    writeFileSync(join(workspace.dir, 'owned-source.fna'), sourceFasta);
    await info.attach('indexed-source-gff3', {
      body: Buffer.from(sourceGff),
      contentType: 'application/octet-stream',
    });
    if (!largeSource) {
      await info.attach('indexed-source-fasta', {
        body: Buffer.from(sourceFasta),
        contentType: 'application/octet-stream',
      });
    }
    workspace.git('add owned-source.gff3 owned-source.fna');
    workspace.git('commit -m "Add owned indexed viewport source"');
    await use(workspace);
  },
});

test.use({ sidecarOwnership: 'electron' });

const viewportTelemetry = { test: mergeTests(telemetryTest, test) };

async function readCapture(page: Page, key: string) {
  return page.evaluate((key) => {
    const capture = Reflect.get(window, key) as IndexedViewportRetirementCapture | undefined;
    if (!capture) throw new Error('The owned viewport capture is absent');
    return capture.read();
  }, key);
}

test('retired indexed tab persistence cannot overwrite the reopened source viewport', async ({
  page,
  workspace,
  electronApp,
}, info) => {
  test.setTimeout(180_000);
  const sourcePath = join(workspace.dir, SOURCE_NAME);
  const captureKey = `indexed-viewport-retirement-${randomUUID()}`;
  const failures: string[] = [];
  page.on('pageerror', (error) => failures.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && /indexed|genome|renderer|webgl/iu.test(message.text())) {
      failures.push(message.text());
    }
  });
  await page.evaluate(() => {
    Reflect.set(window, '__webglExposeForTests', true);
  });
  await expect
    .poll(
      () =>
        electronApp.evaluate(() => {
          const probe = globalThis as typeof globalThis & {
            __waypointTest?: { getSidecarSessionState(): { state: string } };
          };
          return probe.__waypointTest?.getSidecarSessionState().state ?? 'unavailable';
        }),
      { timeout: 45_000 }
    )
    .toBe('ready');
  if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true') {
    await page.getByTestId('files-button').click();
  }
  await info.attach('native-source-open-entry', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await fileTreeItemByName(page, SOURCE_NAME)
    .and(page.locator('[data-entry-path$="/owned-source.gff3"]'))
    .dblclick();
  const viewer = page.getByTestId('indexed-genome-tab');
  await expect(viewer).toBeVisible({ timeout: 120_000 });
  await expect
    .poll(
      async () => {
        if ((await viewer.getAttribute('data-sequence-track-state')) === 'error') {
          const sessionId = await viewer.getAttribute('data-session-id');
          const native = sessionId
            ? await page.evaluate((id) => window.electronAPI.genome.getSession(id), sessionId)
            : null;
          const text = await viewer.innerText();
          const operations = await electronApp.evaluate(async () => {
            const bridge = (
              globalThis as typeof globalThis & {
                __waypointTest?: {
                  sidecarRequest(path: string): Promise<{ status: number; body: string }>;
                };
              }
            ).__waypointTest;
            if (!bridge) throw new Error('The owned sidecar request bridge is unavailable');
            const listed = await bridge.sidecarRequest('/operations?limit=50');
            if (listed.status !== 200) return { status: listed.status, body: listed.body };
            const payload: { operations: Array<{ id: string; kind: string }>; total: number } =
              JSON.parse(listed.body);
            const indexed = payload.operations.filter(
              (operation) => operation.kind === 'genome-indexing'
            );
            const details = [];
            for (const operation of indexed) {
              const path = `/operations/${encodeURIComponent(operation.id)}`;
              const snapshot = await bridge.sidecarRequest(path);
              const actions = await bridge.sidecarRequest(`${path}/actions`);
              details.push({ id: operation.id, snapshot, actions });
            }
            return { status: listed.status, total: payload.total, details };
          });
          await info.attach('native-source-admission-error', {
            body: Buffer.from(JSON.stringify({ sessionId, native, text, operations }, null, 2)),
            contentType: 'application/json',
          });
          await info.attach('native-source-admission-error-ui', {
            body: await page.screenshot(),
            contentType: 'image/png',
          });
          throw new Error(`Native indexed source admission failed: ${text}`);
        }
        return viewer.getAttribute('data-coordinate-ready');
      },
      { timeout: 60_000 }
    )
    .toBe('true');
  await expect(page.getByTestId('indexed-genome-webgl-map').locator('canvas')).toBeVisible({
    timeout: 60_000,
  });
  await assertCanvasHasContentEventually(page, 'indexed-genome-webgl-map', {
    minNonBackground: 50,
  });
  const owner = await page.evaluate((sourcePath) => {
    type Store = {
      panels: Record<
        string,
        {
          tabs: Array<{
            id: string;
            entityId: string;
            isDirty?: boolean;
            indexedGenome?: { sourcePath: string };
          }>;
        }
      >;
    };
    const probe = window as unknown as RendererTestWindow;
    const tabs = Object.values(probe.__test?.getCanvasStore?.().panels ?? {}).flatMap(
      (panel) => panel.tabs
    );
    const owners = tabs.filter((tab) => tab.indexedGenome?.sourcePath === sourcePath);
    if (owners.length !== 1 || owners[0].isDirty)
      throw new Error('The native source has no unique clean tab');
    return { tabId: owners[0].id, entityId: owners[0].entityId };
  }, sourcePath);
  await page.evaluate(installIndexedViewportRetirementCapture, {
    key: captureKey,
    entityId: owner.entityId,
    sourcePath,
  });
  let retirement: unknown;
  try {
    const initial = await readCapture(page, captureKey);
    expect(initial.active?.verdict).toBe('exactly-one');
    expect(initial.domSessionId).toBeTruthy();
    expect(initial.domSessionId).toBe(initial.viewer?.sessionId);
    const nativeBefore = await page.evaluate(
      (sessionId) => window.electronAPI.genome.getSession(sessionId),
      initial.domSessionId ?? ''
    );
    expect(nativeBefore).toMatchObject({
      sourcePath,
      openReady: true,
      coordinateReady: true,
      length: SOURCE_LENGTH,
    });
    expect(nativeBefore.sourceFingerprint).toBeTruthy();
    await page.getByLabel('Window size').selectOption('10000');
    const coordinate = page.getByLabel('Go to coordinate');
    await test.step('present both coordinate edges and clamp a safe out-of-range input', async () => {
      const last = { start0: SOURCE_LENGTH - 10_000, end0: SOURCE_LENGTH };
      const edges = [
        { input: SOURCE_LENGTH, range: last },
        { input: 1, range: { start0: 0, end0: 10_000 } },
        { input: Number.MAX_SAFE_INTEGER, range: last },
      ];
      for (const { input, range } of edges) {
        const before = await readCapture(page, captureKey);
        await coordinate.fill(String(input));
        await coordinate.press('Enter');
        await expect
          .poll(
            async () => {
              const current = await readCapture(page, captureKey);
              const frame = current.instance?.operation;
              return {
                camera: current.camera,
                viewport: current.tab?.viewport,
                sameOwner: current.viewer?.instanceId === initial.viewer?.instanceId,
                physicalOwnerBound: current.physicalOwnerBound,
                committed:
                  current.commit?.detail?.id !== before.commit?.detail?.id &&
                  current.commit?.detail?.start === range.start0 &&
                  current.commit?.detail?.end === range.end0,
                presented: Boolean(
                  frame &&
                  frame.presentedFrameEpoch === frame.completedFrameEpoch &&
                  frame.presentedFrameEpoch > (before.instance?.operation?.presentedFrameEpoch ?? 0)
                ),
              };
            },
            { timeout: 15_000 }
          )
          .toEqual({
            camera: range,
            viewport: range,
            sameOwner: true,
            physicalOwnerBound: true,
            committed: true,
            presented: true,
          });
      }
      await expect(coordinate).toHaveValue('320,000');
      await info.attach('indexed-coordinate-clamped-end', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
    });
    await test.step('reject invalid and unsafe coordinates without moving the view', async () => {
      const refusal = page.getByTestId('toast-error').filter({
        hasText: 'Enter one assembly coordinate using numbers only.',
      });
      const before = await readCapture(page, captureKey);
      for (const input of ['invalid', '9007199254740992']) {
        await coordinate.fill(input);
        await coordinate.press('Enter');
        await expect(refusal).toBeVisible();
        const current = await readCapture(page, captureKey);
        expect(current.commit).toEqual(before.commit);
        expect(current.camera).toEqual(before.camera);
        expect(current.tab?.viewport).toEqual(before.tab?.viewport);
        await refusal.getByRole('button', { name: 'Dismiss notification', exact: true }).click();
        await expect(refusal).toHaveCount(0);
      }
    });
    await coordinate.fill(String(SAVED.start0 + 1));
    await coordinate.press('Enter');
    await expect
      .poll(
        () =>
          readCapture(page, captureKey).then((value) => ({
            camera: value.camera,
            viewport: value.tab?.viewport,
            physicalOwnerBound: value.physicalOwnerBound,
            framePresented: Boolean(
              value.instance?.operation &&
              value.instance.operation.completedFrameEpoch ===
                value.instance.operation.presentedFrameEpoch &&
              value.instance.operation.presentedFrameEpoch > 0
            ),
          })),
        { timeout: 15_000 }
      )
      .toEqual({ camera: SAVED, viewport: SAVED, physicalOwnerBound: true, framePresented: true });
    const saved = await readCapture(page, captureKey);
    expect(saved.physicalOwnerBound, 'the saved viewer run must own the physical renderer').toBe(
      true
    );
    expect(saved.commit).toMatchObject({
      instanceId: saved.viewer?.instanceId,
      detail: { start: SAVED.start0, end: SAVED.end0 },
    });
    const positive = await page.evaluate(
      ({ key, tabId, range }) => {
        const capture = Reflect.get(window, key) as IndexedViewportRetirementCapture;
        return capture
          .publications()
          .some((record) =>
            record.tabs?.some(
              (tab) =>
                tab.id === tabId &&
                tab.sourceMatches &&
                tab.viewport?.start0 === range.start0 &&
                tab.viewport.end0 === range.end0
            )
          );
      },
      { key: captureKey, tabId: owner.tabId, range: SAVED }
    );
    expect(positive, 'the live owner must publish a real saved viewport').toBe(true);
    await info.attach('live-saved-viewport', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await info.attach('live-source-and-persistence-positive', {
      body: Buffer.from(JSON.stringify({ nativeBefore, saved, positive }, null, 2)),
      contentType: 'application/json',
    });
    const retiring = page.evaluate(
      ({ key, saved, retired }) => {
        const capture = Reflect.get(window, key) as IndexedViewportRetirementCapture;
        return capture.retireAfterAcknowledgedFrame(saved, retired, 15_000);
      },
      { key: captureKey, saved: SAVED, retired: RETIRED }
    );
    await coordinate.fill(String(RETIRED.start0 + 1));
    await coordinate.press('Enter');
    retirement = await retiring;
    const newTabId = await page.evaluate((key) => {
      const capture = Reflect.get(window, key) as IndexedViewportRetirementCapture;
      return capture.read().tab?.id;
    }, captureKey);
    expect(newTabId).toBeTruthy();
    expect(newTabId).not.toBe(owner.tabId);
    await expect
      .poll(
        () =>
          readCapture(page, captureKey).then((value) => ({
            camera: value.camera,
            viewport: value.tab?.viewport,
            physicalOwnerBound: value.physicalOwnerBound,
            framePresented: Boolean(
              value.instance?.operation &&
              value.instance.operation.completedFrameEpoch ===
                value.instance.operation.presentedFrameEpoch &&
              value.instance.operation.presentedFrameEpoch > 0
            ),
          })),
        { timeout: 15_000 }
      )
      .toEqual({ camera: SAVED, viewport: SAVED, physicalOwnerBound: true, framePresented: true });
    const reopened = await readCapture(page, captureKey);
    expect(reopened.viewer?.instanceId).not.toBe(saved.viewer?.instanceId);
    expect(reopened.active?.verdict).toBe('exactly-one');
    expect(
      reopened.physicalOwnerBound,
      'the reopened viewer run must own the physical renderer'
    ).toBe(true);
    expect(reopened.domSessionId).toBe(reopened.viewer?.sessionId);
    expect(reopened.instance?.operation?.presentedFrameEpoch).toBeGreaterThan(0);
    const nativeAfter = await page.evaluate(
      (sessionId) => window.electronAPI.genome.getSession(sessionId),
      reopened.domSessionId ?? ''
    );
    expect(nativeAfter).toMatchObject({
      sourcePath,
      sourceFingerprint: nativeBefore.sourceFingerprint,
      coordinateReady: true,
      length: SOURCE_LENGTH,
    });
    const publications = await page.evaluate(
      (key) => (Reflect.get(window, key) as IndexedViewportRetirementCapture).publications(),
      captureKey
    );
    const commits = await page.evaluate(
      (key) => (Reflect.get(window, key) as IndexedViewportRetirementCapture).commitWitnesses(),
      captureKey
    );
    expect(commits.errors).toEqual([]);
    expect(publications.filter((record) => record.error)).toEqual([]);
    const newOwnerWrites = publications
      .flatMap((record) => record.tabs ?? [])
      .filter((tab) => tab.id === newTabId);
    expect(
      newOwnerWrites.some(
        (tab) =>
          tab.sourceMatches &&
          tab.viewport?.start0 === SAVED.start0 &&
          tab.viewport.end0 === SAVED.end0
      )
    ).toBe(true);
    expect(
      newOwnerWrites.filter(
        (tab) => tab.viewport?.start0 === RETIRED.start0 && tab.viewport.end0 === RETIRED.end0
      ),
      'even transient retired-owner writes must be rejected'
    ).toEqual([]);
    await assertCanvasHasContentEventually(page, 'indexed-genome-webgl-map', {
      minNonBackground: 50,
    });
    await info.attach('reopened-saved-viewport', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await info.attach('indexed-viewport-owner-witnesses', {
      body: Buffer.from(
        JSON.stringify(
          {
            sourceSHA256: createHash('sha256').update(readFileSync(sourcePath)).digest('hex'),
            owner,
            nativeBefore,
            saved,
            retirement,
            reopened,
            nativeAfter,
            publications,
          },
          null,
          2
        )
      ),
      contentType: 'application/json',
    });
    expect(failures).toEqual([]);
  } finally {
    await info.attach('indexed-viewport-retirement-final-observation', {
      body: Buffer.from(
        JSON.stringify(
          {
            retirement,
            observations: await page.evaluate((key) => {
              const capture = Reflect.get(window, key) as
                | IndexedViewportRetirementCapture
                | undefined;
              return capture
                ? {
                    state: capture.read(),
                    retirementOrigin: capture.retirementOrigin(),
                    retirementEdge: capture.retirementEdge(),
                    commits: capture.commitWitnesses(),
                    publications: capture.publications(),
                  }
                : null;
            }, captureKey),
          },
          null,
          2
        )
      ),
      contentType: 'application/json',
    });
    await page.evaluate(
      (key) =>
        (Reflect.get(window, key) as IndexedViewportRetirementCapture | undefined)?.dispose(),
      captureKey
    );
  }
});

test('reopening a repaired indexed source replaces the failed operation with one usable view', async ({
  page,
  workspace,
  electronApp,
}, info) => {
  test.setTimeout(180_000);
  const sourcePath = join(workspace.dir, SOURCE_NAME);
  const companionPath = join(workspace.dir, 'owned-source.fna');
  const sourceBytes = readFileSync(sourcePath);
  const validCompanion = readFileSync(companionPath);
  const invalidCompanion = Buffer.concat([
    validCompanion,
    Buffer.from('\n>unrelated-fixture-record\nA\n'),
  ]);
  writeFileSync(companionPath, invalidCompanion);

  await expect
    .poll(
      () =>
        electronApp.evaluate(() => {
          const runtime = globalThis as typeof globalThis & {
            __waypointTest?: { getSidecarSessionState(): { state: string } };
          };
          return runtime.__waypointTest?.getSidecarSessionState().state ?? 'unavailable';
        }),
      { timeout: 45_000 }
    )
    .toBe('ready');
  const source = fileTreeItemByName(page, SOURCE_NAME).and(
    page.locator('[data-entry-path$="/owned-source.gff3"]')
  );
  const viewer = page.getByTestId('indexed-genome-tab');
  const jobs = page.getByTestId('jobs-sidebar');
  const indexRows = jobs.locator('[data-testid^="job-row-"]').filter({ hasText: 'Index genome' });

  if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true') {
    await page.getByTestId('files-button').click();
  }
  await source.dblclick();
  await expect(viewer.getByTestId('indexed-genome-loading')).toHaveAttribute(
    'data-load-phase',
    'error',
    { timeout: 60_000 }
  );
  await expect(viewer).toHaveAttribute('data-coordinate-ready', 'false');
  await expect(viewer.locator('canvas')).toHaveCount(0);
  await page.getByTestId('jobs-button').click();
  await expect(indexRows).toHaveCount(1);
  await expect(indexRows.first()).toContainText('Failed');
  const failedJob = await indexRows.first().getAttribute('data-testid');
  if (!failedJob) throw new Error('The failed index operation has no Jobs identity');
  expect(readFileSync(companionPath)).toEqual(invalidCompanion);
  await info.attach('indexed-source-refusal', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await expect(viewer.getByText('Preparing index', { exact: true })).toHaveCount(0);

  const tab = page.getByRole('tab').filter({ hasText: 'owned-source' });
  const failedTabId = await tab.getAttribute('data-tab-id');
  if (!failedTabId) throw new Error('The failed source view has no tab identity');
  await tab.hover();
  await page.getByTestId(`tab-close-${failedTabId}`).click();
  await expect(viewer).toHaveCount(0);
  writeFileSync(companionPath, validCompanion);
  await page.getByTestId('files-button').click();
  await source.dblclick();

  await expect(viewer).toHaveCount(1);
  await expect(viewer).toHaveAttribute('data-coordinate-ready', 'true', { timeout: 60_000 });
  await assertCanvasHasContentEventually(page, 'indexed-genome-webgl-map', {
    minNonBackground: 50,
  });
  const sessionId = await viewer.getAttribute('data-session-id');
  if (!sessionId) throw new Error('The recovered source view has no native session');
  const session = await page.evaluate((id) => window.electronAPI.genome.getSession(id), sessionId);
  expect(session).toMatchObject({ sourcePath, coordinateReady: true, length: SOURCE_LENGTH });
  const recoveredTabId = await tab.getAttribute('data-tab-id');
  expect(recoveredTabId).toBeTruthy();
  expect(recoveredTabId).not.toBe(failedTabId);

  await page.getByTestId('jobs-button').click();
  await expect(indexRows).toHaveCount(2);
  await expect(jobs.getByTestId(failedJob)).toContainText('Failed');
  const completedRow = indexRows.filter({ hasText: 'Completed' });
  await expect(completedRow).toHaveCount(1);
  const completedJob = await completedRow.getAttribute('data-testid');
  expect(completedJob).toBeTruthy();
  expect(completedJob).not.toBe(failedJob);
  expect(readFileSync(sourcePath)).toEqual(sourceBytes);
  expect(readFileSync(companionPath)).toEqual(validCompanion);
  await info.attach('indexed-source-recovered', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
});

const SUPERSESSION_CASE =
  'a newer indexed jump prevents the prior renderer acknowledgement from saving';

viewportTelemetry.test(
  SUPERSESSION_CASE,
  async ({ page, workspace, electronApp, workflowCollector }, info) => {
    viewportTelemetry.test.setTimeout(180_000);
    const sourcePath = join(workspace.dir, SOURCE_NAME);
    const toDark = page.getByRole('button', { name: 'Switch to dark mode', exact: true });
    const toLight = page.getByRole('button', { name: 'Switch to light mode', exact: true });
    if (await toLight.isVisible()) await toLight.click();
    await expect(toDark).toBeVisible();
    const key = `indexed-viewport-ack-${randomUUID()}`;
    await page.evaluate(() => Reflect.set(window, '__webglExposeForTests', true));
    await workflowConsent(page);
    await expect
      .poll(
        () =>
          electronApp.evaluate(() => {
            const runtime = globalThis as typeof globalThis & {
              __waypointTest?: { getSidecarSessionState(): { state: string } };
            };
            return runtime.__waypointTest?.getSidecarSessionState().state ?? 'unavailable';
          }),
        { timeout: 45_000 }
      )
      .toBe('ready');
    if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true') {
      await page.getByTestId('files-button').click();
    }
    const openCursor = workflowCollector.cursor();
    await fileTreeItemByName(page, SOURCE_NAME)
      .and(page.locator('[data-entry-path$="/owned-source.gff3"]'))
      .dblclick();
    const viewer = page.getByTestId('indexed-genome-tab');
    await expect(viewer).toHaveAttribute('data-coordinate-ready', 'true', {
      timeout: 60_000,
    });
    await assertCanvasHasContentEventually(page, 'indexed-genome-webgl-map', {
      minNonBackground: 50,
    });

    const sessionId = await viewer.getAttribute('data-session-id');
    if (!sessionId) throw new Error('The indexed viewer has no native session');
    const indexedStage = (stage: string, after: number) =>
      workflowCollector.waitForAcceptedEvent(
        (event) =>
          event.event === 'indexed_genome_stage' && event.properties?.genome_stage === stage,
        { after, timeoutMs: 15_000 }
      );
    const open = await indexedStage('open_accepted', openCursor);
    expect(open.properties?.operation_id).toMatch(UUID);
    expect(open.properties?.genome_generation_id).toMatch(UUID);
    expect(open.properties?.genome_started_at_ms).toEqual(expect.any(Number));
    await indexedStage('first_viewport_presented', openCursor);
    const coordinate = page.getByLabel('Go to coordinate');
    const size = page.getByLabel('Window size');
    const savedCursor = workflowCollector.cursor();
    await size.selectOption('10000');
    await coordinate.fill(String(SAVED.start0 + 1));
    await coordinate.press('Enter');

    await page.evaluate(
      ({ key, sourcePath, superseded }) => {
        type Range = { start0: number; end0: number };
        type Commit = { event: string; detail?: { id: number; start: number; end: number } };
        const probe = window as Window & {
          __webglRenderer?: { setViewCenterBp: (bp: number, state: unknown) => void };
          __indexedGenomeViewerEvents?: Commit[];
          __webglStateSnapshot?: () => WebGLSnapshot;
          __webglRendererOperationSnapshot?: () => ActivePixiLinearRendererOperationSnapshot;
          __test?: {
            getCanvasStore?: () => {
              panels: Record<
                string,
                {
                  tabs: Array<{
                    indexedGenome?: { sourcePath?: string };
                    viewState?: { indexedViewport?: Range };
                  }>;
                }
              >;
            };
          };
        };
        const renderer = probe.__webglRenderer;
        const events = probe.__indexedGenomeViewerEvents;
        const readCanvas = probe.__test?.getCanvasStore;
        const select = document.querySelector<HTMLSelectElement>(
          'select[aria-label="Window size"]'
        );
        const theme = document.querySelector<HTMLButtonElement>(
          'button[aria-label="Switch to dark mode"]'
        );
        if (!renderer || !events || !readCanvas || !select || !theme)
          throw new Error('The owned viewport boundary is unavailable');
        const readSaved = () => {
          const tabs = Object.values(readCanvas().panels).flatMap((panel) => panel.tabs);
          return (
            tabs.find((tab) => tab.indexedGenome?.sourcePath === sourcePath)?.viewState
              ?.indexedViewport ?? null
          );
        };
        const readCommit = () =>
          events.filter((event) => event.event === 'external-viewport-commit').at(-1)?.detail ??
          null;
        const readRenderer = () => {
          const active = probe.__webglRendererOperationSnapshot?.();
          if (active?.verdict !== 'exactly-one') return null;
          const instance = probe
            .__webglStateSnapshot?.()
            .instances.find(
              (entry) =>
                entry.instanceId === active.instanceId &&
                entry.createdAt === active.instanceCreatedAt
            );
          const frame = instance?.renderer.operationOracle;
          const debug = instance?.renderer.rendererDebug;
          const camera =
            debug && typeof debug === 'object' && 'camera' in debug ? debug.camera : null;
          const range =
            camera &&
            typeof camera === 'object' &&
            'viewStartBp' in camera &&
            typeof camera.viewStartBp === 'number' &&
            'viewEndBp' in camera &&
            typeof camera.viewEndBp === 'number'
              ? { start0: camera.viewStartBp, end0: camera.viewEndBp }
              : null;
          return instance && frame
            ? {
                id: instance.instanceId,
                createdAt: instance.createdAt,
                theme: instance.state.themeMode,
                presented: frame.presentedFrameEpoch,
                completed: frame.completedFrameEpoch,
                range,
              }
            : null;
        };
        const originalSet = renderer.setViewCenterBp;
        const originalPush = events.push;
        let armed = false;
        let replacementIssued = false;
        let boundary: { id: number; persisted: Range | null } | null = null;
        renderer.setViewCenterBp = function (bp, state) {
          Reflect.apply(originalSet, this, [bp, state]);
          if (
            !armed ||
            replacementIssued ||
            Math.abs(bp - (superseded.start0 + superseded.end0) / 2) > 0.5
          )
            return;
          replacementIssued = true;
          theme.click();
          select.value = '2000';
          select.dispatchEvent(new Event('change', { bubbles: true }));
        };
        events.push = function (...entries) {
          const length = Reflect.apply(originalPush, this, entries);
          const commit = entries.find(
            (entry) => entry.event === 'external-viewport-commit'
          )?.detail;
          if (
            replacementIssued &&
            !boundary &&
            commit?.start === superseded.start0 &&
            commit.end === superseded.end0
          ) {
            window.dispatchEvent(new Event('pagehide'));
            boundary = { id: commit.id, persisted: readSaved() };
          }
          return length;
        };
        Reflect.set(window, key, {
          read: () => ({
            saved: readSaved(),
            lastCommit: readCommit(),
            boundary,
            renderer: readRenderer(),
          }),
          arm: () => {
            armed = true;
          },
          dispose: () => {
            renderer.setViewCenterBp = originalSet;
            events.push = originalPush;
            Reflect.deleteProperty(window, key);
          },
        });
      },
      { key, sourcePath, superseded: RETIRED }
    );

    type Observation = {
      saved: { start0: number; end0: number } | null;
      lastCommit: { id: number; start: number; end: number } | null;
      boundary: { id: number; persisted: { start0: number; end0: number } | null } | null;
      renderer: {
        id: string;
        createdAt: number;
        theme: 'light' | 'dark' | undefined;
        presented: number;
        completed: number;
        range: { start0: number; end0: number } | null;
      } | null;
    };
    const read = () =>
      page.evaluate((key) => {
        const control = Reflect.get(window, key) as { read: () => Observation };
        return control.read();
      }, key);
    try {
      await expect.poll(async () => (await read()).saved).toEqual(SAVED);
      await expect.poll(async () => (await read()).renderer?.theme).toBe('light');
      const savedTelemetry = await indexedStage('viewport_presented', savedCursor);
      expect(savedTelemetry.properties?.operation_id).toBe(open.properties?.operation_id);
      const before = (await read()).renderer;
      if (!before || before.presented <= 0) throw new Error('No presented light-theme frame');
      await workflowCollector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });
      const jumpCursor = workflowCollector.cursor();
      await page.evaluate((key) => Reflect.get(window, key).arm(), key);
      await coordinate.fill(String(RETIRED.start0 + 1));
      await coordinate.press('Enter');
      await expect.poll(async () => (await read()).boundary).not.toBeNull();
      const atAcknowledgement = await read();
      await info.attach('superseded-native-viewport-acknowledgement', {
        body: Buffer.from(JSON.stringify(atAcknowledgement)),
        contentType: 'application/json',
      });
      expect(atAcknowledgement.boundary?.persisted).toEqual(SAVED);
      await expect(size).toHaveValue('2000');
      await expect(toLight).toBeVisible();
      await expect(viewer).toHaveAttribute('data-session-id', sessionId);
      await expect
        .poll(async () => {
          const observation = await read();
          const commit = observation.lastCommit;
          return (
            commit && {
              nextCommand: commit.id !== observation.boundary?.id,
              sameRenderer:
                observation.renderer?.id === before.id &&
                observation.renderer.createdAt === before.createdAt,
              darkFramePresented:
                observation.renderer?.theme === 'dark' &&
                observation.renderer.presented === observation.renderer.completed &&
                observation.renderer.presented > before.presented,
              cameraMatches:
                observation.renderer?.range?.start0 === commit.start &&
                observation.renderer.range.end0 === commit.end,
              span: Math.round(commit.end - commit.start),
              persisted:
                observation.saved?.start0 === Math.round(commit.start) &&
                observation.saved?.end0 === Math.round(commit.end),
            }
          );
        })
        .toEqual({
          nextCommand: true,
          sameRenderer: true,
          darkFramePresented: true,
          cameraMatches: true,
          span: 2000,
          persisted: true,
        });
      const presented = await indexedStage('viewport_presented', jumpCursor);
      await workflowCollector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });
      const rows = workflowCollector
        .eventsSince(jumpCursor)
        .filter((event) => event.event === 'indexed_genome_stage')
        .map((event) => event.properties);
      expect(rows.map((row) => row?.genome_stage)).toEqual([
        'viewport_accepted',
        'viewport_superseded',
        'viewport_accepted',
        'viewport_presented',
      ]);
      const [retired, superseded, replacement, arrival] = rows;
      for (const row of rows) {
        expect(row).toMatchObject({
          operation_id: open.properties?.operation_id,
          genome_generation_id: open.properties?.genome_generation_id,
          genome_started_at_ms: open.properties?.genome_started_at_ms,
        });
      }
      expect(retired?.viewport_operation_id).toMatch(UUID);
      expect(replacement?.viewport_operation_id).toMatch(UUID);
      expect(retired?.viewport_started_at_ms).toEqual(expect.any(Number));
      expect(replacement?.viewport_started_at_ms).toEqual(expect.any(Number));
      expect(replacement?.viewport_operation_id).not.toBe(retired?.viewport_operation_id);
      expect(superseded).toMatchObject({
        genome_reason: 'superseded',
        viewport_operation_id: retired?.viewport_operation_id,
        viewport_started_at_ms: retired?.viewport_started_at_ms,
      });
      expect(arrival).toEqual(presented.properties);
      expect(arrival).toMatchObject({
        viewport_operation_id: replacement?.viewport_operation_id,
        viewport_started_at_ms: replacement?.viewport_started_at_ms,
      });
      expect(Number(superseded?.occurred_at_ms)).toBeGreaterThanOrEqual(
        Number(retired?.viewport_started_at_ms)
      );
      expect(Number(arrival?.occurred_at_ms)).toBeGreaterThanOrEqual(
        Number(replacement?.viewport_started_at_ms)
      );
      const companionPath = join(workspace.dir, 'owned-source.fna');
      const contig = /^>(\S+)/u.exec(readFileSync(companionPath, 'utf8'))?.[1];
      if (!contig) throw new Error('The synthetic FASTA has no contig identifier');
      await nativeWorkflowPrivacy(workflowCollector, [
        SOURCE_NAME,
        sourcePath,
        companionPath,
        contig,
      ]);
      await info.attach('indexed-theme-jump-presented-frame', {
        body: Buffer.from(JSON.stringify(await read())),
        contentType: 'application/json',
      });
    } finally {
      await page.evaluate((key) => Reflect.get(window, key).dispose(), key);
    }
  }
);

type NativeIndexReady = {
  sessionId: string;
  coordinateReady: boolean;
  reusedExistingIndex: boolean | undefined;
};

test.describe(() => {
  test.use({ largeSource: true });

  test('reopening an unchanged indexed source reuses its native index', async ({
    page,
    workspace,
    electronApp,
  }, info) => {
    test.setTimeout(180_000);
    const sourcePath = join(workspace.dir, SOURCE_NAME);
    const captureKey = 'indexed-cache-viewport';
    const readyKey = 'indexed-cache-ready-events';
    await expect
      .poll(
        () =>
          electronApp.evaluate(() => {
            const bridge = Reflect.get(globalThis, '__waypointTest');
            return bridge?.getSidecarSessionState().state ?? 'unavailable';
          }),
        { timeout: 45_000 }
      )
      .toBe('ready');
    await page.evaluate(
      ({ key, path }) => {
        Reflect.set(window, '__webglExposeForTests', true);
        const events: NativeIndexReady[] = [];
        const dispose = window.electronAPI.on('genome:sessionUpdated', (update) => {
          if (update.shell.sourcePath === path && update.prepareStatus === 'ready') {
            events.push({
              sessionId: update.sessionId,
              coordinateReady: update.shell.coordinateReady,
              reusedExistingIndex: update.reusedExistingIndex,
            });
          }
        });
        Reflect.set(window, key, { events, dispose });
      },
      { key: readyKey, path: sourcePath }
    );
    const readReady = (sessionId: string) =>
      page.evaluate(
        ({ key, id }): NativeIndexReady[] =>
          Reflect.get(window, key).events.filter(
            (event: NativeIndexReady) => event.sessionId === id
          ),
        { key: readyKey, id: sessionId }
      );
    const readNative = (id: string) =>
      page.evaluate((sessionId) => window.electronAPI.genome.getSession(sessionId), id);
    const source = fileTreeItemByName(page, SOURCE_NAME).and(
      page.locator(`[data-entry-path$="/${SOURCE_NAME}"]`)
    );
    const tab = page.getByRole('tab').filter({ hasText: 'owned-source' });
    const viewer = page.getByTestId('indexed-genome-tab').filter({ visible: true });
    const sourceBytes = readFileSync(sourcePath);
    const companionBytes = readFileSync(join(workspace.dir, 'owned-source.fna'));
    const fastaBases = companionBytes.toString('ascii').split('\n').slice(1).join('');
    expect(fastaBases.length).toBe(LARGE_SOURCE_LENGTH);

    try {
      if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true') {
        await page.getByTestId('files-button').click();
      }
      const openAndClose = async (phase: 'cold' | 'cached') => {
        await source.dblclick();
        await expect(viewer).toHaveAttribute('data-coordinate-ready', 'true', { timeout: 60_000 });
        const sessionId = await viewer.getAttribute('data-session-id');
        const tabId = await tab.getAttribute('data-tab-id');
        if (!sessionId || !tabId) throw new Error('The indexed tab has no native owner');
        await expect
          .poll(async () => (await readReady(sessionId)).length, { timeout: 30_000 })
          .toBeGreaterThan(0);
        const ready = await readReady(sessionId);
        expect(ready.every((event) => event.coordinateReady)).toBe(true);
        expect(ready.map((event) => event.reusedExistingIndex)).toEqual(
          ready.map(() => phase === 'cached')
        );
        const session = await readNative(sessionId);
        expect(session).toMatchObject({
          sourcePath,
          coordinateReady: true,
          length: LARGE_SOURCE_LENGTH,
        });
        const manifest = session.manifest;
        if (!manifest || !session.sourceFingerprint) throw new Error('The native index is absent');
        const indexFiles = [
          manifest.fastaPath,
          manifest.faiPath,
          manifest.gffPath,
          manifest.tbiPath,
        ]
          .filter((path): path is string => Boolean(path))
          .map((path) => {
            const stat = statSync(path, { bigint: true });
            return {
              path,
              inode: stat.ino.toString(),
              modified: stat.mtimeNs.toString(),
              hash: createHash('sha256').update(readFileSync(path)).digest('hex'),
            };
          });
        expect(indexFiles.length).toBeGreaterThanOrEqual(2);

        await assertCanvasHasContentEventually(page, 'indexed-genome-webgl-map', {
          minNonBackground: 50,
        });
        const entityId = await page.evaluate((id) => {
          type Tab = { id: string; entityId: string };
          type Store = { panels: Record<string, { tabs: Tab[] }> };
          const bridge: { getCanvasStore?: () => Store } | undefined = Reflect.get(
            window,
            '__test'
          );
          const tabs = Object.values(bridge?.getCanvasStore?.().panels ?? {}).flatMap(
            (panel) => panel.tabs
          );
          const owner = tabs.find((entry) => entry.id === id);
          if (!owner) throw new Error('The indexed tab has no source owner');
          return owner.entityId;
        }, tabId);
        await page.evaluate(installIndexedViewportRetirementCapture, {
          key: captureKey,
          entityId,
          sourcePath,
        });
        await page.getByLabel('Window size').selectOption('10000');
        const coordinate = page.getByLabel('Go to coordinate');
        const windowBp = 10_000;
        for (const { input, range } of [
          { input: SAVED.start0 + 1, range: SAVED },
          {
            input: LARGE_SOURCE_LENGTH,
            range: { start0: LARGE_SOURCE_LENGTH - windowBp, end0: LARGE_SOURCE_LENGTH },
          },
          { input: 1, range: { start0: 0, end0: windowBp } },
          {
            input: LARGE_SOURCE_LENGTH / 2 + 1,
            range: { start0: LARGE_SOURCE_LENGTH / 2, end0: LARGE_SOURCE_LENGTH / 2 + windowBp },
          },
          {
            input: Number.MAX_SAFE_INTEGER,
            range: { start0: LARGE_SOURCE_LENGTH - windowBp, end0: LARGE_SOURCE_LENGTH },
          },
        ]) {
          const previous = await readCapture(page, captureKey);
          await coordinate.fill(String(input));
          await coordinate.press('Enter');
          await expect
            .poll(
              async () => {
                const current = await readCapture(page, captureKey);
                const frame = current.instance?.operation;
                return {
                  camera: current.camera,
                  domSessionId: current.domSessionId,
                  physicalOwnerBound: current.physicalOwnerBound,
                  tab: current.tab,
                  committed:
                    current.commit?.detail?.id !== previous.commit?.detail?.id &&
                    current.commit?.detail?.start === range.start0 &&
                    current.commit?.detail?.end === range.end0,
                  presented: Boolean(
                    frame &&
                    frame.presentedFrameEpoch === frame.completedFrameEpoch &&
                    frame.presentedFrameEpoch >
                      (previous.instance?.operation?.presentedFrameEpoch ?? 0)
                  ),
                };
              },
              { timeout: 15_000 }
            )
            .toMatchObject({
              camera: range,
              domSessionId: sessionId,
              physicalOwnerBound: true,
              tab: { id: tabId, viewport: range },
              committed: true,
              presented: true,
            });
        }
        await expect(coordinate).toHaveValue('5,120,000');
        await info.attach(`indexed-${phase}-viewport`, {
          body: await page.screenshot(),
          contentType: 'image/png',
        });
        const refusal = page.getByTestId('toast-error').filter({
          hasText: 'Enter one assembly coordinate using numbers only.',
        });
        const beforeRefusal = await readCapture(page, captureKey);
        for (const input of ['invalid', String(Number.MAX_SAFE_INTEGER + 1)]) {
          await coordinate.fill(input);
          await coordinate.press('Enter');
          await expect(refusal).toBeVisible();
          const current = await readCapture(page, captureKey);
          expect(current.domSessionId).toBe(sessionId);
          expect(current.physicalOwnerBound).toBe(true);
          expect(current.commit).toEqual(beforeRefusal.commit);
          expect(current.camera).toEqual(beforeRefusal.camera);
          expect(current.tab?.viewport).toEqual(beforeRefusal.tab?.viewport);
          await refusal.getByRole('button', { name: 'Dismiss notification', exact: true }).click();
          await expect(refusal).toHaveCount(0);
        }
        const waitForPresentedViewport = async (
          before: Awaited<ReturnType<typeof readCapture>>,
          moved: (camera: NonNullable<typeof before.camera>) => boolean
        ) => {
          let current = before;
          await expect
            .poll(
              async () => {
                current = await readCapture(page, captureKey);
                const { camera, instance, tab } = current;
                const frame = instance?.operation;
                const viewport = tab?.viewport;
                return Boolean(
                  camera &&
                  viewport &&
                  moved(camera) &&
                  current.physicalOwnerBound &&
                  current.domSessionId === sessionId &&
                  tab?.id === tabId &&
                  instance?.id === before.instance?.id &&
                  frame &&
                  frame.presentedFrameEpoch === frame.completedFrameEpoch &&
                  frame.presentedFrameEpoch >
                    (before.instance?.operation?.presentedFrameEpoch ?? 0) &&
                  Math.abs(viewport.start0 - camera.start0) <= 1 &&
                  Math.abs(viewport.end0 - camera.end0) <= 1
                );
              },
              { timeout: 15_000 }
            )
            .toBe(true);
          return current;
        };

        await coordinate.fill(String(LARGE_SOURCE_LENGTH - 2 * windowBp + 1));
        await coordinate.press('Enter');
        const panned = await waitForPresentedViewport(
          beforeRefusal,
          ({ start0, end0 }) =>
            end0 < LARGE_SOURCE_LENGTH - 1 && Math.abs(end0 - start0 - windowBp) <= 1
        );
        await page.getByLabel('Window size').selectOption('2000');
        const zoomed = await waitForPresentedViewport(
          panned,
          ({ start0, end0 }) =>
            start0 >= 0 &&
            end0 <= LARGE_SOURCE_LENGTH &&
            end0 > start0 &&
            end0 - start0 < windowBp - 1
        );
        await info.attach(`indexed-${phase}-navigated-viewport`, {
          body: JSON.stringify({ panned: panned.tab?.viewport, zoomed: zoomed.tab?.viewport }),
          contentType: 'application/json',
        });
        await page.evaluate((key) => Reflect.get(window, key).dispose(), captureKey);
        await tab.hover();
        await page.getByTestId(`tab-close-${tabId}`).click();
        await expect(viewer).toHaveCount(0);
        await expect
          .poll(() =>
            readNative(sessionId).then(
              () => false,
              (error: unknown) =>
                error instanceof Error && error.message.includes('Unknown session')
            )
          )
          .toBe(true);
        return { sessionId, tabId, fingerprint: session.sourceFingerprint, indexFiles };
      };

      const cold = await openAndClose('cold');
      const cached = await openAndClose('cached');
      expect(cached.tabId).not.toBe(cold.tabId);
      expect(cached.sessionId).not.toBe(cold.sessionId);
      expect(cached.fingerprint).toBe(cold.fingerprint);
      expect(cached.indexFiles).toEqual(cold.indexFiles);
      expect(readFileSync(sourcePath)).toEqual(sourceBytes);
      expect(readFileSync(join(workspace.dir, 'owned-source.fna'))).toEqual(companionBytes);
      await info.attach('indexed-native-cache-reuse', {
        body: JSON.stringify({
          sourceLengthBp: LARGE_SOURCE_LENGTH,
          sourceFastaSha256: createHash('sha256').update(companionBytes).digest('hex'),
          coldReused: false,
          cachedReused: true,
          matchingCoreIndexFiles: cold.indexFiles.length,
          distinctSessions: true,
          sameSourceFingerprint: true,
          bothSessionsReleased: true,
        }),
        contentType: 'application/json',
      });
    } finally {
      try {
        await page.evaluate(
          ({ capture, ready }) => {
            Reflect.get(window, capture)?.dispose();
            Reflect.get(window, ready)?.dispose();
            Reflect.deleteProperty(window, ready);
          },
          { capture: captureKey, ready: readyKey }
        );
      } finally {
        await electronApp.evaluate(async () => {
          const bridge = Reflect.get(globalThis, '__waypointTest');
          if (typeof bridge?.stopSidecarBeforeCrashTest !== 'function') {
            throw new Error('The Electron-owned sidecar shutdown bridge is unavailable');
          }
          await bridge.stopSidecarBeforeCrashTest();
        });
      }
    }
  });
});

test('an indexed open shows the real session failure when its event is missed', async ({
  page,
  workspace,
  electronApp,
}, info) => {
  test.setTimeout(120_000);
  const sourcePath = join(workspace.dir, SOURCE_NAME);
  const companionPath = join(workspace.dir, 'owned-source.fna');
  const validCompanion = readFileSync(companionPath);
  const invalidCompanion = Buffer.concat([
    validCompanion,
    Buffer.from('\n>unrelated-fixture-record\nA\n'),
  ]);
  const key = `indexed-open-delivery-${randomUUID()}`;
  await expect
    .poll(
      () =>
        electronApp.evaluate(() => {
          const runtime = globalThis as typeof globalThis & {
            __waypointTest?: { getSidecarSessionState(): { state: string } };
          };
          return runtime.__waypointTest?.getSidecarSessionState().state ?? 'unavailable';
        }),
      { timeout: 45_000 }
    )
    .toBe('ready');
  await electronApp.evaluate(
    ({ BrowserWindow }, { key, sourcePath }) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      const send = contents.send;
      const missed: string[] = [];
      contents.send = (channel, ...args) => {
        const update: unknown = args[0];
        if (
          channel === 'genome:sessionUpdated' &&
          update !== null &&
          typeof update === 'object' &&
          'prepareStatus' in update &&
          update.prepareStatus === 'error' &&
          'sessionId' in update &&
          typeof update.sessionId === 'string' &&
          'shell' in update &&
          update.shell !== null &&
          typeof update.shell === 'object' &&
          'sourcePath' in update.shell &&
          update.shell.sourcePath === sourcePath
        ) {
          missed.push(update.sessionId);
          return;
        }
        Reflect.apply(send, contents, [channel, ...args]);
      };
      Reflect.set(globalThis, key, {
        missed,
        dispose: () => {
          contents.send = send;
          Reflect.deleteProperty(globalThis, key);
        },
      });
    },
    { key, sourcePath }
  );

  try {
    writeFileSync(companionPath, invalidCompanion);
    if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true') {
      await page.getByTestId('files-button').click();
    }
    await fileTreeItemByName(page, SOURCE_NAME)
      .and(page.locator('[data-entry-path$="/owned-source.gff3"]'))
      .dblclick();

    const viewer = page.getByTestId('indexed-genome-tab');
    const readMissed = () =>
      electronApp.evaluate((_electron, key): string[] => Reflect.get(globalThis, key).missed, key);
    await expect.poll(readMissed, { timeout: 60_000 }).toHaveLength(1);
    const [sessionId] = await readMissed();
    const shell = await page.evaluate((id) => window.electronAPI.genome.getSession(id), sessionId);
    expect(shell).toMatchObject({ sessionId, coordinateReady: false });
    expect(shell.tracks).toContainEqual(
      expect.objectContaining({ kind: 'sequence', state: 'error' })
    );
    await info.attach('suppressed-indexed-session-failure', {
      body: Buffer.from(JSON.stringify({ sessionId, terminalFailures: 1, coordinateReady: false })),
      contentType: 'application/json',
    });
    await expect(viewer.getByTestId('indexed-genome-loading')).toHaveAttribute(
      'data-load-phase',
      'error'
    );
    await expect(viewer).toHaveAttribute('data-coordinate-ready', 'false');
    await expect(viewer.locator('canvas')).toHaveCount(0);
    expect(readFileSync(companionPath)).toEqual(invalidCompanion);

    const tab = page.getByRole('tab').filter({ hasText: 'owned-source' });
    const tabId = await tab.getAttribute('data-tab-id');
    if (!tabId) throw new Error('The failed source view has no tab identity');
    await tab.hover();
    await page.getByTestId(`tab-close-${tabId}`).click();
    await expect(viewer).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(async (id) => {
          try {
            await window.electronAPI.genome.getSession(id);
            return 'present';
          } catch (error) {
            return error instanceof Error ? error.message : String(error);
          }
        }, sessionId)
      )
      .toContain(`[genome] Unknown session: ${sessionId}`);
    expect(await readMissed()).toEqual([sessionId]);
  } finally {
    writeFileSync(companionPath, validCompanion);
    await electronApp.evaluate((_electron, key) => Reflect.get(globalThis, key).dispose(), key);
  }
});

test('an indexed view restores the same source and saved viewport after a cold restart', async ({
  page,
  workspace,
  electronApp,
  relaunchElectron,
}, info) => {
  test.setTimeout(180_000);
  const sourcePath = join(workspace.dir, SOURCE_NAME);
  const companionPath = join(workspace.dir, 'owned-source.fna');
  const sourceBytes = readFileSync(sourcePath);
  const companionBytes = readFileSync(companionPath);
  const readViewport = (target: Page) =>
    target.evaluate((path) => {
      type CanvasState = ReturnType<typeof useCanvasStore.getState>;
      const runtime = globalThis as typeof globalThis & {
        __test?: {
          workspaceViewer?: {
            getLastViewportRange(): { start: number; end: number } | null;
          };
        };
      };
      const persisted = localStorage.getItem('waypoint-desktop-canvas');
      const envelope: { state?: Pick<CanvasState, 'panels'> } = persisted
        ? JSON.parse(persisted)
        : {};
      const tabs = Object.values(envelope.state?.panels ?? {}).flatMap((panel) => panel.tabs);
      const camera = runtime.__test?.workspaceViewer?.getLastViewportRange() ?? null;
      return {
        camera: camera && { start0: camera.start, end0: camera.end },
        persisted: tabs
          .filter((tab) => tab.indexedGenome?.sourcePath === path)
          .map((tab) => tab.viewState?.indexedViewport ?? null),
      };
    }, sourcePath);
  const readSession = async (target: Page) => {
    const viewer = target.getByTestId('indexed-genome-tab');
    await expect(viewer).toHaveCount(1, { timeout: 60_000 });
    await expect(viewer).toHaveAttribute('data-coordinate-ready', 'true', { timeout: 60_000 });
    await assertCanvasHasContentEventually(target, 'indexed-genome-webgl-map', {
      minNonBackground: 50,
    });
    const id = await viewer.getAttribute('data-session-id');
    if (!id) throw new Error('The active indexed view has no native session');
    const read = () => target.evaluate((id) => window.electronAPI.genome.getSession(id), id);
    await expect.poll(read).toMatchObject({
      sessionId: id,
      sourcePath,
      openReady: true,
      coordinateReady: true,
      length: SOURCE_LENGTH,
    });
    const session = await read();
    expect(session.sourceFingerprint).toBeTruthy();
    return session;
  };

  await expect
    .poll(
      () =>
        electronApp.evaluate(() => {
          const runtime = globalThis as typeof globalThis & {
            __waypointTest?: { getSidecarSessionState(): { state: string } };
          };
          return runtime.__waypointTest?.getSidecarSessionState().state ?? 'unavailable';
        }),
      { timeout: 45_000 }
    )
    .toBe('ready');
  if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true') {
    await page.getByTestId('files-button').click();
  }
  await fileTreeItemByName(page, SOURCE_NAME)
    .and(page.locator('[data-entry-path$="/owned-source.gff3"]'))
    .dblclick();
  const before = await readSession(page);
  const priorPid = electronApp.process().pid;
  expect(priorPid).toBeGreaterThan(0);

  await page.getByLabel('Window size').selectOption('10000');
  const coordinate = page.getByLabel('Go to coordinate');
  await coordinate.fill(String(SAVED.start0 + 1));
  await coordinate.press('Enter');
  const expectedViewport = { camera: SAVED, persisted: [SAVED] };
  await expect.poll(() => readViewport(page)).toEqual(expectedViewport);
  await info.attach('indexed-viewport-before-cold-restart', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });

  const restarted = await relaunchElectron(undefined, 'window');
  const restartedPid = restarted.app.process().pid;
  expect(restartedPid).toBeGreaterThan(0);
  expect(restartedPid).not.toBe(priorPid);
  const after = await readSession(restarted.page);
  expect(after.sessionId).not.toBe(before.sessionId);
  expect(after.sourceFingerprint).toBe(before.sourceFingerprint);
  await expect
    .poll(() => readViewport(restarted.page), { timeout: 15_000 })
    .toEqual(expectedViewport);
  expect(readFileSync(sourcePath)).toEqual(sourceBytes);
  expect(readFileSync(companionPath)).toEqual(companionBytes);
  await info.attach('indexed-viewport-after-cold-restart', {
    body: await restarted.page.screenshot(),
    contentType: 'image/png',
  });
  await info.attach('indexed-viewport-cold-restart-readback', {
    body: Buffer.from(
      JSON.stringify({
        priorPid,
        restartedPid,
        beforeSessionId: before.sessionId,
        afterSessionId: after.sessionId,
        sameSource: after.sourceFingerprint === before.sourceFingerprint,
        viewport: await readViewport(restarted.page),
      })
    ),
    contentType: 'application/json',
  });
});

const BACKGROUND_RESTORE_CASE =
  'restored background indexed tabs wait for selection before opening a native session';

viewportTelemetry.test.describe(() => {
  viewportTelemetry.test.use({ largeSource: true });

  const { test } = viewportTelemetry;
  test(
    BACKGROUND_RESTORE_CASE,
    async ({ page, workspace, electronApp, workflowCollector }, info) => {
      viewportTelemetry.test.setTimeout(180_000);
      const sourcePath = join(workspace.dir, SOURCE_NAME);
      const observerKey = 'restored-indexed-session-opens';
      await expect
        .poll(
          () =>
            electronApp.evaluate(() => {
              const bridge = Reflect.get(globalThis, '__waypointTest');
              return bridge?.getSidecarSessionState().state ?? 'unavailable';
            }),
          { timeout: 45_000 }
        )
        .toBe('ready');

      if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true') {
        await page.getByTestId('files-button').click();
      }
      const source = fileTreeItemByName(page, SOURCE_NAME).and(
        page.locator(`[data-entry-path$="/${SOURCE_NAME}"]`)
      );
      const indexedTab = page.getByRole('tab').filter({ hasText: 'owned-source' });
      const ordinaryTab = page.getByRole('tab').filter({ hasText: 'pUC19' });
      const viewer = page.getByTestId('indexed-genome-tab').filter({ visible: true });
      await workflowConsent(page);
      const openCursor = workflowCollector.cursor();
      await source.dblclick();
      await expect(viewer).toHaveAttribute('data-coordinate-ready', 'true', { timeout: 60_000 });
      const originalSessionId = await viewer.getAttribute('data-session-id');
      const indexedTabId = await indexedTab.getAttribute('data-tab-id');
      if (!originalSessionId || !indexedTabId)
        throw new Error('The initial indexed owner is absent');
      const originalSource = await page.evaluate(
        (id) => window.electronAPI.genome.getSession(id),
        originalSessionId
      );
      expect(originalSource).toMatchObject({
        sourcePath,
        length: LARGE_SOURCE_LENGTH,
        coordinateReady: true,
      });
      expect(originalSource.sourceFingerprint).toBeTruthy();
      const initialPresentation = await workflowCollector.waitForAcceptedEvent(
        (event) =>
          event.event === 'indexed_genome_stage' &&
          event.properties?.genome_stage === 'first_viewport_presented',
        { after: openCursor, timeoutMs: 15_000 }
      );
      await fileTreeItemByName(page, 'pUC19.gb').dblclick();
      await expect(ordinaryTab).toHaveAttribute('aria-selected', 'true');
      await expect(indexedTab).toHaveAttribute('aria-selected', 'false');
      await expect(page.getByTestId('toolbar-metadata')).toBeVisible();
      await expect
        .poll(() =>
          page.evaluate((id) => {
            const raw = localStorage.getItem('waypoint-desktop-canvas');
            if (!raw) return false;
            const saved: {
              state?: {
                panels?: Record<string, { activeTabId?: string; tabs?: Array<{ id: string }> }>;
              };
            } = JSON.parse(raw);
            return Object.values(saved.state?.panels ?? {}).some(
              (panel) => panel.activeTabId !== id && panel.tabs?.some((tab) => tab.id === id)
            );
          }, indexedTabId)
        )
        .toBe(true);

      await electronApp.evaluate(
        ({ ipcMain }, { key, path }) => {
          const channel = 'genome:open';
          const handlers = Reflect.get(ipcMain, '_invokeHandlers');
          if (!(handlers instanceof Map)) throw new Error('Genome IPC registry is unavailable');
          type Handler = Parameters<typeof ipcMain.handle>[1];
          const open: Handler = handlers.get(channel);
          if (typeof open !== 'function') throw new Error('The genome open handler is unavailable');
          const counts: { attempted: number; admitted: string[] } = { attempted: 0, admitted: [] };
          ipcMain.removeHandler(channel);
          ipcMain.handle(channel, async (event, source: unknown) => {
            if (
              typeof source !== 'object' ||
              source === null ||
              !('sourcePath' in source) ||
              source.sourcePath !== path
            ) {
              return open(event, source);
            }
            counts.attempted += 1;
            const session = await open(event, source);
            if (typeof session?.sessionId !== 'string') {
              throw new Error('The observed native open has no session identity');
            }
            counts.admitted.push(session.sessionId);
            return session;
          });
          Reflect.set(globalThis, key, {
            counts,
            dispose: () => {
              ipcMain.removeHandler(channel);
              ipcMain.handle(channel, open);
              Reflect.deleteProperty(globalThis, key);
            },
          });
        },
        { key: observerKey, path: sourcePath }
      );
      const readOpens = () =>
        electronApp.evaluate(
          (_electron, key): { attempted: number; admitted: string[] } =>
            Reflect.get(globalThis, key).counts,
          observerKey
        );
      const readNative = (id: string) =>
        page.evaluate((sessionId) => window.electronAPI.genome.getSession(sessionId), id);
      const waitForRelease = (id: string) =>
        expect
          .poll(() =>
            readNative(id).then(
              () => false,
              (error: unknown) =>
                error instanceof Error && error.message.includes('Unknown session')
            )
          )
          .toBe(true);

      try {
        const reloadCursor = workflowCollector.cursor();
        const restoredRows = () =>
          workflowCollector
            .eventsSince(reloadCursor)
            .filter(
              (event) =>
                event.event === 'indexed_genome_stage' &&
                event.properties?.genome_origin === 'restored'
            )
            .map((event) => event.properties);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await expect(ordinaryTab).toHaveAttribute('aria-selected', 'true');
        await expect(indexedTab).toHaveAttribute('aria-selected', 'false');
        await expect(page.getByTestId('toolbar-metadata')).toBeVisible();
        await page.getByTestId('toolbar-metadata').click();
        const drawer = page.getByTestId('sequence-metadata-drawer');
        await expect(drawer).toBeVisible();
        await drawer.getByRole('button', { name: 'Close metadata', exact: true }).click();
        await waitForRelease(originalSessionId);
        const background = await readOpens();
        await info.attach('indexed-background-before-selection', {
          body: await page.screenshot(),
          contentType: 'image/png',
        });
        await info.attach('indexed-background-native-open-count', {
          body: JSON.stringify(background),
          contentType: 'application/json',
        });
        expect(background).toEqual({ attempted: 0, admitted: [] });
        await workflowConsent(page);
        await workflowCollector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });
        expect(restoredRows()).toEqual([]);

        await indexedTab.click();
        await expect(viewer).toHaveAttribute('data-coordinate-ready', 'true', { timeout: 60_000 });
        await assertCanvasHasContentEventually(page, 'indexed-genome-webgl-map', {
          minNonBackground: 50,
        });
        const recoveredSessionId = await viewer.getAttribute('data-session-id');
        if (!recoveredSessionId) throw new Error('The selected tab has no native session');
        expect(recoveredSessionId).not.toBe(originalSessionId);
        expect(await readOpens()).toEqual({ attempted: 1, admitted: [recoveredSessionId] });
        await workflowCollector.waitForAcceptedEvent(
          (event) =>
            event.event === 'indexed_genome_stage' &&
            event.properties?.genome_origin === 'restored' &&
            event.properties?.genome_stage === 'first_viewport_presented',
          { after: reloadCursor, timeoutMs: 15_000 }
        );
        await ordinaryTab.click();
        await expect(indexedTab).toHaveAttribute('aria-selected', 'false');
        expect(await readNative(recoveredSessionId)).toMatchObject({
          sourcePath,
          length: LARGE_SOURCE_LENGTH,
          sourceFingerprint: originalSource.sourceFingerprint,
          coordinateReady: true,
        });
        await indexedTab.click();
        await expect(viewer).toHaveAttribute('data-session-id', recoveredSessionId);
        await info.attach('indexed-background-after-selection', {
          body: await page.screenshot(),
          contentType: 'image/png',
        });
        await indexedTab.hover();
        await page.getByTestId(`tab-close-${indexedTabId}`).click();
        await expect(viewer).toHaveCount(0);
        await waitForRelease(recoveredSessionId);
        const selected = await readOpens();
        expect(selected).toEqual({ attempted: 1, admitted: [recoveredSessionId] });
        const companionPath = join(workspace.dir, 'owned-source.fna');
        await nativeWorkflowPrivacy(workflowCollector, [
          SOURCE_NAME,
          sourcePath,
          companionPath,
          originalSource.sourceFingerprint!,
          recoveredSessionId,
        ]);
        const rows = restoredRows();
        expect(rows.map((row) => row?.genome_stage)).toEqual([
          'open_accepted',
          'coordinate_ready',
          'first_viewport_presented',
        ]);
        const accepted = rows[0];
        expect(accepted?.operation_id).toMatch(UUID);
        expect(accepted?.genome_generation_id).toMatch(UUID);
        expect(accepted?.operation_id).not.toBe(initialPresentation.properties?.operation_id);
        expect(accepted?.genome_generation_id).not.toBe(
          initialPresentation.properties?.genome_generation_id
        );
        expect(accepted?.genome_started_at_ms).toEqual(expect.any(Number));
        let previous = Number(accepted?.genome_started_at_ms);
        for (const row of rows) {
          expect(row).toMatchObject({
            operation_id: accepted?.operation_id,
            genome_generation_id: accepted?.genome_generation_id,
            genome_started_at_ms: accepted?.genome_started_at_ms,
          });
          const occurred = Number(row?.occurred_at_ms);
          expect(occurred).toBeGreaterThanOrEqual(previous);
          previous = occurred;
        }
        await info.attach('indexed-background-session-ownership', {
          body: JSON.stringify({
            background,
            selected,
            originalSessionId,
            recoveredSessionId,
            sourceLengthBp: LARGE_SOURCE_LENGTH,
            released: true,
          }),
          contentType: 'application/json',
        });
      } finally {
        await electronApp.evaluate(async (_electron, key) => {
          Reflect.get(globalThis, key).dispose();
          const bridge = Reflect.get(globalThis, '__waypointTest');
          if (typeof bridge?.stopSidecarBeforeCrashTest !== 'function') {
            throw new Error('The Electron-owned sidecar shutdown bridge is unavailable');
          }
          await bridge.stopSidecarBeforeCrashTest();
        }, observerKey);
      }
    }
  );
});

type IndexedSessionAdmissionObservation = {
  attempts: number;
  refusalCodes: string[];
  sessions: string[];
};

const MISSING_SOURCE_CASE =
  'reopens an indexed source after native admission refuses the missing file';

viewportTelemetry.test(
  MISSING_SOURCE_CASE,
  async ({ page, workspace, electronApp, workflowCollector }, info) => {
    viewportTelemetry.test.setTimeout(180_000);
    const sourcePath = join(workspace.dir, SOURCE_NAME);
    const parkedPath = join(workspace.dir, 'parked-indexed-source');
    const companionPath = join(workspace.dir, 'owned-source.fna');
    const sourceBytes = readFileSync(sourcePath);
    const companionBytes = readFileSync(companionPath);
    const openKey = 'indexed-session-admission-observer';
    const captureKey = 'indexed-session-admission-camera';

    await expect
      .poll(
        () =>
          electronApp.evaluate(() => {
            const bridge = Reflect.get(globalThis, '__waypointTest');
            return bridge?.getSidecarSessionState().state ?? 'unavailable';
          }),
        { timeout: 45_000 }
      )
      .toBe('ready');
    await page.evaluate(() => Reflect.set(window, '__webglExposeForTests', true));

    await electronApp.evaluate(
      ({ ipcMain }, { key, sourcePath }) => {
        const channel = 'genome:open';
        const handlers = Reflect.get(ipcMain, '_invokeHandlers');
        if (!(handlers instanceof Map)) throw new Error('Genome IPC registry is unavailable');
        type Handler = Parameters<typeof ipcMain.handle>[1];
        const open: Handler = handlers.get(channel);
        if (typeof open !== 'function') throw new Error('The genome open handler is unavailable');
        const gate = Promise.withResolvers<void>();
        const observation: IndexedSessionAdmissionObservation = {
          attempts: 0,
          refusalCodes: [],
          sessions: [],
        };
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, async (event, source: unknown) => {
          if (
            typeof source !== 'object' ||
            source === null ||
            !('sourcePath' in source) ||
            source.sourcePath !== sourcePath
          ) {
            return open(event, source);
          }
          observation.attempts += 1;
          if (observation.attempts === 1) await gate.promise;
          try {
            const session = await open(event, source);
            if (typeof session?.sessionId !== 'string') {
              throw new Error('The native open result has no session identity');
            }
            observation.sessions.push(session.sessionId);
            return session;
          } catch (error) {
            const code = error instanceof Error ? Reflect.get(error, 'code') : undefined;
            observation.refusalCodes.push(typeof code === 'string' ? code : 'unknown');
            throw error;
          }
        });
        Reflect.set(globalThis, key, {
          observation,
          release: gate.resolve,
          dispose: () => {
            gate.resolve();
            ipcMain.removeHandler(channel);
            ipcMain.handle(channel, open);
            Reflect.deleteProperty(globalThis, key);
          },
        });
      },
      { key: openKey, sourcePath }
    );

    const readOpen = () =>
      electronApp.evaluate(
        (_electron, key): IndexedSessionAdmissionObservation =>
          Reflect.get(globalThis, key).observation,
        openKey
      );
    const source = fileTreeItemByName(page, SOURCE_NAME).and(
      page.locator(`[data-entry-path$="/${SOURCE_NAME}"]`)
    );
    const viewer = page.getByTestId('indexed-genome-tab');
    const tab = page.getByRole('tab').filter({ hasText: 'owned-source' });
    let sourceParked = false;
    try {
      await workflowConsent(page);
      if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true') {
        await page.getByTestId('files-button').click();
      }
      const refusalCursor = workflowCollector.cursor();
      await source.dblclick();
      await expect.poll(readOpen).toEqual({ attempts: 1, refusalCodes: [], sessions: [] });
      renameSync(sourcePath, parkedPath);
      sourceParked = true;
      await electronApp.evaluate(
        (_electron, key) => Reflect.get(globalThis, key).release(),
        openKey
      );

      await expect(viewer.getByTestId('indexed-genome-loading')).toHaveAttribute(
        'data-load-phase',
        'error'
      );
      await expect(viewer).toHaveAttribute('data-session-id', '');
      await expect(viewer).toHaveAttribute('data-coordinate-ready', 'false');
      await expect(viewer.getByTestId('indexed-genome-webgl-map')).toHaveCount(0);
      const refused = await readOpen();
      expect(refused).toEqual({ attempts: 1, refusalCodes: ['ENOENT'], sessions: [] });
      await workflowCollector.waitForAcceptedEvent(
        (event) =>
          event.event === 'indexed_genome_stage' &&
          ['open_refused', 'open_failed'].includes(String(event.properties?.genome_stage)),
        { after: refusalCursor, timeoutMs: 15_000 }
      );
      await workflowCollector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });
      const refusalRows = workflowCollector
        .eventsSince(refusalCursor)
        .filter((event) => event.event === 'indexed_genome_stage')
        .map((event) => event.properties);
      expect(refusalRows.map((row) => row?.genome_stage)).toEqual([
        'open_accepted',
        'open_refused',
      ]);
      const [accepted, refusal] = refusalRows;
      expect(accepted?.operation_id).toMatch(UUID);
      expect(accepted?.genome_generation_id).toMatch(UUID);
      expect(refusal).toMatchObject({
        operation_id: accepted?.operation_id,
        genome_generation_id: accepted?.genome_generation_id,
        genome_started_at_ms: accepted?.genome_started_at_ms,
        genome_reason: 'source_unavailable',
      });
      const refusedTabId = await tab.getAttribute('data-tab-id');
      if (!refusedTabId) throw new Error('The refused source has no tab identity');
      await info.attach('indexed-session-admission-refused', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      await tab.hover();
      await page.getByTestId(`tab-close-${refusedTabId}`).click();
      await expect(viewer).toHaveCount(0);

      renameSync(parkedPath, sourcePath);
      sourceParked = false;
      if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true') {
        await page.getByTestId('files-button').click();
      }
      const reopenCursor = workflowCollector.cursor();
      await source.dblclick();
      await expect(viewer).toHaveCount(1);
      await expect(viewer).toHaveAttribute('data-coordinate-ready', 'true', { timeout: 60_000 });
      await assertCanvasHasContentEventually(page, 'indexed-genome-webgl-map', {
        minNonBackground: 50,
      });
      const sessionId = await viewer.getAttribute('data-session-id');
      const recoveredTabId = await tab.getAttribute('data-tab-id');
      if (!sessionId || !recoveredTabId) throw new Error('The reopened source has no native owner');
      expect(recoveredTabId).not.toBe(refusedTabId);
      const presented = await workflowCollector.waitForAcceptedEvent(
        (event) =>
          event.event === 'indexed_genome_stage' &&
          event.properties?.genome_stage === 'first_viewport_presented',
        { after: reopenCursor, timeoutMs: 15_000 }
      );
      expect(presented.properties?.genome_origin).toBe('reopen');
      expect(presented.properties?.operation_id).toMatch(UUID);
      expect(presented.properties?.operation_id).not.toBe(accepted?.operation_id);
      const readNative = () =>
        page.evaluate((id) => window.electronAPI.genome.getSession(id), sessionId);
      expect(await readNative()).toMatchObject({
        sourcePath,
        coordinateReady: true,
        length: SOURCE_LENGTH,
      });
      const entityId = await page.evaluate((id) => {
        type Tab = { id: string; entityId: string };
        type Store = { panels: Record<string, { tabs: Tab[] }> };
        const bridge: { getCanvasStore?: () => Store } | undefined = Reflect.get(window, '__test');
        const tabs = Object.values(bridge?.getCanvasStore?.().panels ?? {}).flatMap(
          (panel) => panel.tabs
        );
        const owner = tabs.find((entry) => entry.id === id);
        if (!owner) throw new Error('The recovered tab has no indexed source owner');
        return owner.entityId;
      }, recoveredTabId);
      await page.evaluate(installIndexedViewportRetirementCapture, {
        key: captureKey,
        entityId,
        sourcePath,
      });
      await page.getByLabel('Window size').selectOption('10000');
      const coordinate = page.getByLabel('Go to coordinate');
      await coordinate.fill(String(SAVED.start0 + 1));
      await coordinate.press('Enter');
      await expect
        .poll(() => readCapture(page, captureKey), { timeout: 15_000 })
        .toMatchObject({
          camera: SAVED,
          domSessionId: sessionId,
          physicalOwnerBound: true,
          tab: { id: recoveredTabId, viewport: SAVED },
        });
      const recovered = await readCapture(page, captureKey);
      expect(recovered.instance?.operation?.presentedFrameEpoch).toBeGreaterThan(0);
      expect(readFileSync(sourcePath)).toEqual(sourceBytes);
      expect(readFileSync(companionPath)).toEqual(companionBytes);
      await info.attach('indexed-session-admission-recovered', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      await tab.hover();
      await page.getByTestId(`tab-close-${recoveredTabId}`).click();
      await expect(viewer).toHaveCount(0);
      await expect
        .poll(() =>
          readNative().then(
            () => false,
            (error: unknown) => error instanceof Error && error.message.includes('Unknown session')
          )
        )
        .toBe(true);
      const attempts = await readOpen();
      expect(attempts).toEqual({ attempts: 2, refusalCodes: ['ENOENT'], sessions: [sessionId] });
      await nativeWorkflowPrivacy(workflowCollector, [
        SOURCE_NAME,
        sourcePath,
        companionPath,
        parkedPath,
        sessionId,
      ]);
      await info.attach('indexed-session-admission-ownership', {
        body: JSON.stringify({ refused, refusedTabId, attempts, recovered, released: true }),
        contentType: 'application/json',
      });
    } finally {
      try {
        if (sourceParked) renameSync(parkedPath, sourcePath);
        await page.evaluate((key) => Reflect.get(window, key)?.dispose(), captureKey);
      } finally {
        await electronApp.evaluate(async (_electron, key) => {
          Reflect.get(globalThis, key).dispose();
          const bridge = Reflect.get(globalThis, '__waypointTest');
          if (typeof bridge?.stopSidecarBeforeCrashTest !== 'function') {
            throw new Error('The Electron-owned sidecar shutdown bridge is unavailable');
          }
          await bridge.stopSidecarBeforeCrashTest();
        }, openKey);
      }
    }
  }
);

const frameCase = 'reopening after the first indexed frame fails restores a usable viewport';
const frame = viewportTelemetry;

frame.test(frameCase, async ({ page, workspace, electronApp, workflowCollector }, info) => {
  viewportTelemetry.test.setTimeout(180_000);
  const sourcePath = join(workspace.dir, SOURCE_NAME);
  const companionPath = join(workspace.dir, 'owned-source.fna');
  const sourceBytes = readFileSync(sourcePath);
  const companionBytes = readFileSync(companionPath);
  const faultKey = 'indexed-first-view-summary-fault';
  const captureKey = 'indexed-first-view-recovered-camera';

  await expect
    .poll(
      () =>
        electronApp.evaluate(() => {
          const bridge = Reflect.get(globalThis, '__waypointTest');
          return bridge?.getSidecarSessionState().state ?? 'unavailable';
        }),
      { timeout: 45_000 }
    )
    .toBe('ready');
  await page.evaluate(() => Reflect.set(window, '__webglExposeForTests', true));

  await electronApp.evaluate(
    ({ ipcMain }, { key, sourcePath }) => {
      const channel = 'genome:getAnnotationTile';
      const handlers = Reflect.get(ipcMain, '_invokeHandlers');
      if (!(handlers instanceof Map)) throw new Error('Genome IPC registry is unavailable');
      type Handler = Parameters<typeof ipcMain.handle>[1];
      const annotationTile: Handler = handlers.get(channel);
      const getSession: Handler = handlers.get('genome:getSession');
      if (typeof annotationTile !== 'function' || typeof getSession !== 'function') {
        throw new Error('Genome IPC handlers are unavailable');
      }
      const rejected = { sessionId: '', requests: 0 };
      const forwarded = new Set<string>();
      ipcMain.removeHandler(channel);
      ipcMain.handle(channel, async (event, id: string, request: unknown, requestId) => {
        if (
          typeof request !== 'object' ||
          request === null ||
          !('fidelity' in request) ||
          request.fidelity !== 'summary'
        ) {
          return annotationTile(event, id, request, requestId);
        }
        const session = await getSession(event, id);
        if (session?.sourcePath !== sourcePath) {
          return annotationTile(event, id, request, requestId);
        }
        if (rejected.sessionId === '' || rejected.sessionId === id) {
          rejected.sessionId = id;
          rejected.requests += 1;
          throw new Error('Controlled first indexed frame failure');
        }
        const tile = await annotationTile(event, id, request, requestId);
        forwarded.add(id);
        return tile;
      });
      Reflect.set(globalThis, key, {
        read: () => ({ rejected, forwarded: [...forwarded] }),
        dispose: () => {
          ipcMain.removeHandler(channel);
          ipcMain.handle(channel, annotationTile);
          Reflect.deleteProperty(globalThis, key);
        },
      });
    },
    { key: faultKey, sourcePath }
  );

  const readFault = () =>
    electronApp.evaluate(
      (
        _electron,
        key
      ): {
        rejected: { sessionId: string; requests: number };
        forwarded: string[];
      } => Reflect.get(globalThis, key).read(),
      faultKey
    );
  const readNative = (id: string) =>
    page.evaluate((sessionId) => window.electronAPI.genome.getSession(sessionId), id);
  const expectSessionReleased = (id: string) =>
    expect
      .poll(() =>
        readNative(id).then(
          () => false,
          (error: unknown) => error instanceof Error && error.message.includes('Unknown session')
        )
      )
      .toBe(true);
  const source = fileTreeItemByName(page, SOURCE_NAME).and(
    page.locator(`[data-entry-path$="/${SOURCE_NAME}"]`)
  );
  const viewer = page.getByTestId('indexed-genome-tab');
  const tab = page.getByRole('tab').filter({ hasText: 'owned-source' });
  const stagesSince = (cursor: number) =>
    workflowCollector
      .eventsSince(cursor)
      .filter((event) => event.event === 'indexed_genome_stage')
      .map((event) => event.properties);
  const waitForStage = (cursor: number, stage: string) =>
    workflowCollector.waitForAcceptedEvent(
      (event) => event.event === 'indexed_genome_stage' && event.properties?.genome_stage === stage,
      { after: cursor, timeoutMs: 15_000 }
    );

  try {
    await workflowConsent(page);
    if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true') {
      await page.getByTestId('files-button').click();
    }
    const failedCursor = workflowCollector.cursor();
    await source.dblclick();
    await expect(viewer.getByTestId('indexed-genome-loading')).toHaveAttribute(
      'data-load-phase',
      'error',
      { timeout: 60_000 }
    );
    await expect(viewer.getByTestId('indexed-genome-webgl-map')).toHaveCount(0);

    const failed = await readFault();
    const failedSessionId = failed.rejected.sessionId;
    expect(failedSessionId).not.toBe('');
    expect(failed.rejected.requests).toBeGreaterThan(0);
    expect(failed.forwarded).toEqual([]);
    await expect(viewer).toHaveAttribute('data-session-id', failedSessionId);
    const failedNative = await readNative(failedSessionId);
    expect(failedNative).toMatchObject({
      sourcePath,
      coordinateReady: true,
      length: SOURCE_LENGTH,
    });
    expect(failedNative.sourceFingerprint).toBeTruthy();
    const failedTabId = await tab.getAttribute('data-tab-id');
    if (!failedTabId) throw new Error('The failed first view has no tab identity');
    await info.attach('first-indexed-frame-failed', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });

    await tab.hover();
    await page.getByTestId(`tab-close-${failedTabId}`).click();
    await expect(viewer).toHaveCount(0);
    await expectSessionReleased(failedSessionId);
    await waitForStage(failedCursor, 'open_failed');
    await workflowCollector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });
    const failedStages = stagesSince(failedCursor);
    expect(failedStages.map((row) => row?.genome_stage)).toEqual([
      'open_accepted',
      'coordinate_ready',
      'open_failed',
    ]);
    const [accepted, coordinateReady, failure] = failedStages;
    expect(accepted?.operation_id).toMatch(UUID);
    expect(accepted?.genome_generation_id).toMatch(UUID);
    expect(accepted?.genome_origin).toBe('open');
    expect(accepted?.genome_started_at_ms).toEqual(expect.any(Number));
    const failedIdentity = {
      operation_id: accepted?.operation_id,
      genome_generation_id: accepted?.genome_generation_id,
      genome_started_at_ms: accepted?.genome_started_at_ms,
    };
    expect(coordinateReady).toMatchObject(failedIdentity);
    expect(failure).toMatchObject({ ...failedIdentity, genome_reason: 'renderer' });
    expect(Number(failure?.occurred_at_ms)).toBeGreaterThanOrEqual(
      Number(coordinateReady?.occurred_at_ms)
    );
    const settledFault = await readFault();
    expect(settledFault.rejected.sessionId).toBe(failedSessionId);
    expect(settledFault.rejected.requests).toBeGreaterThanOrEqual(failed.rejected.requests);
    expect(settledFault.forwarded).toEqual([]);
    if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true') {
      await page.getByTestId('files-button').click();
    }
    const reopenCursor = workflowCollector.cursor();
    await source.dblclick();

    await expect(viewer).toHaveCount(1);
    await expect(viewer).toHaveAttribute('data-coordinate-ready', 'true', { timeout: 60_000 });
    await assertCanvasHasContentEventually(page, 'indexed-genome-webgl-map', {
      minNonBackground: 50,
    });
    const sessionId = await viewer.getAttribute('data-session-id');
    if (!sessionId) throw new Error('The reopened source has no native session');
    expect(sessionId).not.toBe(failedSessionId);
    const recoveredTabId = await tab.getAttribute('data-tab-id');
    if (!recoveredTabId) throw new Error('The reopened source has no tab identity');
    expect(recoveredTabId).not.toBe(failedTabId);
    const reopened = await readNative(sessionId);
    expect(reopened).toMatchObject({
      sourcePath,
      sourceFingerprint: failedNative.sourceFingerprint,
      coordinateReady: true,
      length: SOURCE_LENGTH,
    });
    const fault = await readFault();
    expect(fault).toEqual({ rejected: settledFault.rejected, forwarded: [sessionId] });

    const entityId = await page.evaluate((id) => {
      type Tab = { id: string; entityId: string };
      type Store = { panels: Record<string, { tabs: Tab[] }> };
      const bridge: { getCanvasStore?: () => Store } | undefined = Reflect.get(window, '__test');
      const tabs = Object.values(bridge?.getCanvasStore?.().panels ?? {}).flatMap(
        (panel) => panel.tabs
      );
      const owner = tabs.find((entry) => entry.id === id);
      if (!owner) throw new Error('The reopened source has no viewer entity identity');
      return owner.entityId;
    }, recoveredTabId);
    await page.evaluate(installIndexedViewportRetirementCapture, {
      key: captureKey,
      entityId,
      sourcePath,
    });
    await waitForStage(reopenCursor, 'first_viewport_presented');
    const resizeCursor = workflowCollector.cursor();
    await page.getByLabel('Window size').selectOption('10000');
    await waitForStage(resizeCursor, 'viewport_presented');
    const jumpCursor = workflowCollector.cursor();
    const coordinate = page.getByLabel('Go to coordinate');
    await coordinate.fill(String(SAVED.start0 + 1));
    await coordinate.press('Enter');
    await expect
      .poll(() => readCapture(page, captureKey), { timeout: 15_000 })
      .toMatchObject({
        camera: SAVED,
        domSessionId: sessionId,
        physicalOwnerBound: true,
        tab: { id: recoveredTabId, viewport: SAVED },
      });
    const recovered = await readCapture(page, captureKey);
    expect(recovered.instance?.operation?.presentedFrameEpoch).toBeGreaterThan(0);
    expect(readFileSync(sourcePath)).toEqual(sourceBytes);
    expect(readFileSync(companionPath)).toEqual(companionBytes);
    await info.attach('first-indexed-frame-recovered', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await tab.hover();
    await page.getByTestId(`tab-close-${recoveredTabId}`).click();
    await expect(viewer).toHaveCount(0);
    await expectSessionReleased(sessionId);
    await waitForStage(jumpCursor, 'viewport_presented');
    await workflowCollector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });
    const recoveredStages = stagesSince(reopenCursor);
    expect(recoveredStages.map((row) => row?.genome_stage)).toEqual([
      'open_accepted',
      'coordinate_ready',
      'first_viewport_presented',
      'viewport_accepted',
      'viewport_presented',
      'viewport_accepted',
      'viewport_presented',
    ]);
    const [reopenAccepted, , , resize, resizePresented, jump, jumpPresented] = recoveredStages;
    expect(reopenAccepted?.operation_id).toMatch(UUID);
    expect(reopenAccepted?.operation_id).not.toBe(accepted?.operation_id);
    expect(reopenAccepted?.genome_generation_id).toMatch(UUID);
    expect(reopenAccepted?.genome_generation_id).not.toBe(accepted?.genome_generation_id);
    expect(reopenAccepted?.genome_started_at_ms).toEqual(expect.any(Number));
    for (const stage of recoveredStages) {
      expect(stage).toMatchObject({
        operation_id: reopenAccepted?.operation_id,
        genome_generation_id: reopenAccepted?.genome_generation_id,
        genome_started_at_ms: reopenAccepted?.genome_started_at_ms,
        genome_origin: 'reopen',
      });
    }
    expect(stagesSince(jumpCursor)).toEqual([jump, jumpPresented]);
    expect(resize?.viewport_operation_id).not.toBe(jump?.viewport_operation_id);
    for (const [request, presentation] of [
      [resize, resizePresented],
      [jump, jumpPresented],
    ]) {
      expect(request?.viewport_operation_id).toMatch(UUID);
      expect(request?.viewport_started_at_ms).toEqual(expect.any(Number));
      expect(presentation).toMatchObject({
        viewport_operation_id: request?.viewport_operation_id,
        viewport_started_at_ms: request?.viewport_started_at_ms,
      });
      expect(Number(presentation?.occurred_at_ms)).toBeGreaterThanOrEqual(
        Number(request?.viewport_started_at_ms)
      );
    }
    await nativeWorkflowPrivacy(workflowCollector, [
      SOURCE_NAME,
      sourcePath,
      companionPath,
      failedSessionId,
      sessionId,
    ]);
    await info.attach('first-indexed-frame-recovery-ownership', {
      body: JSON.stringify({
        fault,
        failedTabId,
        recoveredTabId,
        recovered,
        sessionsReleased: true,
      }),
      contentType: 'application/json',
    });
  } finally {
    try {
      await page.evaluate((key) => Reflect.get(window, key)?.dispose(), captureKey);
    } finally {
      await electronApp.evaluate(async (_electron, key) => {
        Reflect.get(globalThis, key).dispose();
        const bridge = Reflect.get(globalThis, '__waypointTest');
        if (typeof bridge?.stopSidecarBeforeCrashTest !== 'function') {
          throw new Error('The Electron-owned sidecar shutdown bridge is unavailable');
        }
        await bridge.stopSidecarBeforeCrashTest();
      }, faultKey);
    }
  }
});

test('indexed coordinates remain usable after a native annotation tile failure', async ({
  page,
  workspace,
  electronApp,
}, info) => {
  test.setTimeout(180_000);
  const sourcePath = join(workspace.dir, SOURCE_NAME);
  const annotationCallsKey = `indexed-annotation-failure-${randomUUID()}`;
  await page.evaluate(() => Reflect.set(window, '__webglExposeForTests', true));
  await expect
    .poll(
      () =>
        electronApp.evaluate(() => {
          const runtime = globalThis as typeof globalThis & {
            __waypointTest?: { getSidecarSessionState(): { state: string } };
          };
          return runtime.__waypointTest?.getSidecarSessionState().state ?? 'unavailable';
        }),
      { timeout: 45_000 }
    )
    .toBe('ready');
  if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true') {
    await page.getByTestId('files-button').click();
  }
  await fileTreeItemByName(page, SOURCE_NAME)
    .and(page.locator('[data-entry-path$="/owned-source.gff3"]'))
    .dblclick();

  const viewer = page.getByTestId('indexed-genome-tab');
  await expect
    .poll(
      async () => {
        const phase = await viewer
          .getByTestId('indexed-genome-loading')
          .getAttribute('data-load-phase', { timeout: 1_000 })
          .catch(() => null);
        if (phase === 'error') {
          const message = await viewer.getByTestId('indexed-genome-loading').innerText();
          await info.attach('indexed-annotation-source-admission-error', {
            body: await page.screenshot(),
            contentType: 'image/png',
          });
          throw new Error(`The owned source did not reach coordinate readiness: ${message}`);
        }
        return viewer.getAttribute('data-coordinate-ready');
      },
      { timeout: 60_000 }
    )
    .toBe('true');
  await assertCanvasHasContentEventually(page, 'indexed-genome-webgl-map', {
    minNonBackground: 50,
  });
  const sessionId = await viewer.getAttribute('data-session-id');
  if (!sessionId) throw new Error('The indexed source has no native session');
  const session = await page.evaluate((id) => window.electronAPI.genome.getSession(id), sessionId);
  expect(session).toMatchObject({ sourcePath, coordinateReady: true, length: SOURCE_LENGTH });
  await expect(viewer).not.toHaveAttribute('data-annotation-track-state', 'error');
  await info.attach('indexed-annotation-before-refusal', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });

  await electronApp.evaluate(
    ({ ipcMain }, { sessionId, annotationCallsKey }) => {
      const requests: string[] = [];
      Reflect.set(globalThis, annotationCallsKey, requests);
      ipcMain.removeHandler('genome:getAnnotationTile');
      ipcMain.handle(
        'genome:getAnnotationTile',
        (_event, requestedSessionId: string, _request: unknown, requestId: string) => {
          if (requestedSessionId !== sessionId) throw new Error('Unexpected annotation session');
          requests.push(requestId);
          throw new Error('Synthetic annotation tile unavailable');
        }
      );
    },
    { sessionId, annotationCallsKey }
  );

  try {
    const coordinate = page.getByLabel('Go to coordinate');
    await page.getByLabel('Window size').selectOption('10000');
    await coordinate.fill(String(SAVED.start0 + 1));
    await coordinate.press('Enter');
    await expect(viewer).toHaveAttribute('data-annotation-track-state', 'error', {
      timeout: 30_000,
    });
    await expect(viewer).toHaveAttribute('data-annotation-user-state', 'Needs attention');
    const requests = await electronApp.evaluate((_electron, key) => {
      return Reflect.get(globalThis, key) as string[];
    }, annotationCallsKey);
    expect(requests.some((id) => id.startsWith('annotation-viewport-'))).toBe(true);

    const readCamera = () =>
      page.evaluate(() => {
        const probe = window as Window & {
          __webglRenderer?: {
            getRendererDebugSnapshot?: () => {
              camera?: { viewStartBp: number; viewEndBp: number };
            };
          };
        };
        const camera = probe.__webglRenderer?.getRendererDebugSnapshot?.()?.camera;
        return camera ? { start0: camera.viewStartBp, end0: camera.viewEndBp } : null;
      });
    await expect.poll(readCamera).toEqual(SAVED);
    await expect(coordinate).toBeEnabled();
    await coordinate.fill(String(RETIRED.start0 + 1));
    await coordinate.press('Enter');
    await expect.poll(readCamera, { timeout: 15_000 }).toEqual(RETIRED);
    await expect(viewer).toHaveAttribute('data-session-id', sessionId);
    await expect(viewer).toHaveAttribute('data-coordinate-ready', 'true');
    await expect(viewer).toHaveAttribute('data-annotation-track-state', 'error');
    await assertCanvasHasContentEventually(page, 'indexed-genome-webgl-map', {
      minNonBackground: 50,
    });
    await info.attach('indexed-annotation-viewport-after-refusal', {
      body: Buffer.from(JSON.stringify({ requests, before: SAVED, after: await readCamera() })),
      contentType: 'application/json',
    });
    await info.attach('indexed-annotation-after-refusal', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  } finally {
    await electronApp.evaluate(({ ipcMain }, key) => {
      ipcMain.removeHandler('genome:getAnnotationTile');
      Reflect.deleteProperty(globalThis, key);
    }, annotationCallsKey);
  }
});
