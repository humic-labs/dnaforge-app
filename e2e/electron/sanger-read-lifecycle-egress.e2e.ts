// @electron-lane macos-gpu
import {
  UUID,
  properties,
  sangerRows,
  oneStage,
  closedWire,
} from './helpers/sanger-workflow-events';
import { syntheticAb1 } from '../../apps/desktop/src/test/fixtures/synthetic-ab1';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectPageErrors, fileTreeItemByName } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import {
  test as base,
  expect,
  workflowConsent,
  nativeWorkflowPrivacy,
} from './helpers/native-workflow-telemetry';
import { registerNativeWorkflowPrivacyValues } from './helpers/native-workflow-privacy-lifecycle';

const READ_NAME = 'SANGER_C1_WIRE_CANARY.ab1';
const CALLED_BASES = 'ACGTAC';

const test = base.extend<{ workspace: TestWorkspace }>({
  workspace: async ({ workflowCollector }, use) => {
    const workspace = createTestWorkspace({ name: 'sanger-c1-closed-egress' });
    try {
      const readPath = join(workspace.dir, READ_NAME);
      writeFileSync(readPath, syntheticAb1());
      workspace.commit('Add synthetic Sanger lifecycle input');
      registerNativeWorkflowPrivacyValues(workflowCollector, [
        workspace.dir,
        readPath,
        READ_NAME,
        CALLED_BASES,
      ]);
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

test('an actual AB1 read preserves original lifecycle and native paint identity in closed SDK egress', async ({
  page,
  workspace,
  workflowCollector,
}) => {
  const errors = collectPageErrors(page);
  await workflowConsent(page);
  await page.evaluate(() => {
    (window as unknown as { __webglExposeForTests?: boolean }).__webglExposeForTests = true;
  });
  const cursor = workflowCollector.cursor();
  const beforeOpen = await page.evaluate(() => Date.now());
  await fileTreeItemByName(page, READ_NAME).dblclick();
  const viewer = page.getByTestId('shared-sequence-read-viewer');
  await expect(viewer).toBeVisible();
  await expect(viewer.getByTestId('indexed-genome-webgl-map').locator('canvas')).toBeVisible();
  const laneId = (await viewer.getAttribute('data-read-lane-ids'))?.split(',')[0] ?? '';
  expect(laneId).toMatch(/^sanger-direct-/u);
  const readPaint = () =>
    page.evaluate((id) => {
      const runtime = window as unknown as {
        __webglRendererByProduct?: {
          indexed?: {
            getTrackDiagnostics(id: string): {
              kind: string | null;
              paintCount: number;
              channelStrokes: number;
              qualityBars: number;
              baseGlyphs: number;
            } | null;
          };
        };
      };
      const diagnostics = runtime.__webglRendererByProduct?.indexed?.getTrackDiagnostics(id);
      return diagnostics
        ? {
            kind: diagnostics.kind,
            paintCount: diagnostics.paintCount,
            channelStrokes: diagnostics.channelStrokes,
            qualityBars: diagnostics.qualityBars,
            baseGlyphs: diagnostics.baseGlyphs,
          }
        : null;
    }, laneId);
  await expect
    .poll(
      async () => {
        const current = await readPaint();
        return Boolean(
          current &&
          current.kind === 'sanger' &&
          current.channelStrokes === 4 &&
          current.paintCount > 0 &&
          current.qualityBars > 0 &&
          current.baseGlyphs > 0
        );
      },
      { timeout: 15_000 }
    )
    .toBe(true);
  const painted = await readPaint();
  expect(painted).toMatchObject({ kind: 'sanger', channelStrokes: 4 });
  expect(painted?.paintCount).toBeGreaterThan(0);
  expect(painted?.qualityBars).toBeGreaterThan(0);
  expect(painted?.baseGlyphs).toBeGreaterThan(0);
  const first = await workflowCollector.waitForAcceptedEvent(
    (event) =>
      event.event === 'sanger_read_stage' &&
      event.properties?.sanger_stage === 'first_viewport_presented',
    { after: cursor, timeoutMs: 15_000 }
  );
  await workflowCollector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });
  const allRows = sangerRows(workflowCollector, cursor);
  const final = properties(first);
  const readRows = allRows.filter((event) => event.properties?.operation_id === final.operation_id);
  const requested = oneStage(readRows, 'read_requested');
  const parseStarted = oneStage(readRows, 'parse_started');
  const parsed = oneStage(readRows, 'parsed');
  const viewRows = readRows.filter(
    (event) => event.properties?.sanger_view_id === final.sanger_view_id
  );
  const admitted = oneStage(viewRows, 'scene_admitted');
  oneStage(viewRows, 'first_viewport_presented');
  expect(requested).toMatchObject({
    feature_area: 'file',
    sanger_origin: 'initial_read',
    sanger_classification: 'requested_ab1',
  });
  expect(requested.operation_id).toMatch(UUID);
  expect(requested.sanger_started_at_ms).toBeGreaterThanOrEqual(beforeOpen);
  expect(parseStarted.sanger_started_at_ms).toBe(requested.sanger_started_at_ms);
  expect(parseStarted.sanger_parse_started_at_ms).toBeGreaterThanOrEqual(
    requested.sanger_started_at_ms as number
  );
  expect(parsed).toMatchObject({
    operation_id: requested.operation_id,
    sanger_origin: 'initial_read',
    sanger_classification: 'decoded_ab1',
    sanger_started_at_ms: requested.sanger_started_at_ms,
    sanger_parse_started_at_ms: parseStarted.sanger_parse_started_at_ms,
  });
  expect(parsed.sanger_read_revision_id).toMatch(UUID);
  expect(admitted).toMatchObject({
    operation_id: parsed.operation_id,
    sanger_read_revision_id: parsed.sanger_read_revision_id,
    sanger_classification: 'decoded_ab1',
    sanger_trace_available: true,
    sanger_quality_available: true,
  });
  expect(admitted.sanger_view_id).toMatch(UUID);
  expect(
    new Set([parsed.operation_id, parsed.sanger_read_revision_id, admitted.sanger_view_id]).size
  ).toBe(3);
  expect(admitted.sanger_view_started_at_ms).toBeGreaterThanOrEqual(
    parsed.occurred_at_ms as number
  );
  expect(final).toMatchObject({
    operation_id: parsed.operation_id,
    sanger_read_revision_id: parsed.sanger_read_revision_id,
    sanger_view_id: admitted.sanger_view_id,
    sanger_origin: 'initial_read',
    sanger_classification: 'decoded_ab1',
    sanger_started_at_ms: requested.sanger_started_at_ms,
    sanger_parse_started_at_ms: parseStarted.sanger_parse_started_at_ms,
    sanger_view_started_at_ms: admitted.sanger_view_started_at_ms,
    sanger_trace_available: true,
    sanger_quality_available: true,
    sanger_trace_visible: true,
    sanger_quality_visible: true,
    sanger_bases_visible: true,
  });
  expect(parseStarted.occurred_at_ms).toBeGreaterThanOrEqual(requested.occurred_at_ms as number);
  expect(parsed.occurred_at_ms).toBeGreaterThanOrEqual(parseStarted.occurred_at_ms as number);
  expect(admitted.occurred_at_ms).toBeGreaterThanOrEqual(parsed.occurred_at_ms as number);
  expect(final.occurred_at_ms).toBeGreaterThanOrEqual(admitted.occurred_at_ms as number);
  for (const row of readRows) {
    expect(properties(row).sanger_started_at_ms).toBe(requested.sanger_started_at_ms);
  }
  const afterPresentation = await page.evaluate(() => Date.now());
  expect(final.occurred_at_ms).toBeLessThanOrEqual(afterPresentation);
  const accepted = workflowCollector
    .requestsSince(0)
    .filter((request) => request.responseStatus >= 200 && request.responseStatus < 300);
  expect(
    accepted.some((request) =>
      request.events.some(
        ({ value }) =>
          value.event === 'sanger_read_stage' &&
          value.properties?.operation_id === parsed.operation_id &&
          value.properties?.sanger_view_id === final.sanger_view_id &&
          value.properties?.sanger_stage === 'first_viewport_presented'
      )
    )
  ).toBe(true);
  for (const row of allRows) closedWire(row);
  expect(errors).toEqual([]);
  await expect(page.getByTestId('shared-sequence-read-error')).toHaveCount(0);
  await nativeWorkflowPrivacy(workflowCollector, [
    workspace.dir,
    join(workspace.dir, READ_NAME),
    READ_NAME,
    CALLED_BASES,
  ]);
});

test('same corrupt AB1 refuses on reopen and its corrected owned source recovers without changing calls', async ({
  page,
  workspace,
  workflowCollector,
}, info) => {
  const readPath = join(workspace.dir, READ_NAME);
  const corrupt = syntheticAb1({ qualityCount: 5 });
  const corrected = syntheticAb1();
  const referenceBefore = readFileSync(workspace.gbFile);
  const errors = collectPageErrors(page);
  registerNativeWorkflowPrivacyValues(workflowCollector, [workspace.gbFile]);
  await workflowConsent(page);
  writeFileSync(readPath, corrupt);
  workspace.git(`add -- "${READ_NAME}"`);
  workspace.git(`commit --only -m "Record corrupt synthetic Sanger input" -- "${READ_NAME}"`);
  const cursor = workflowCollector.cursor();
  const viewer = page.getByTestId('shared-sequence-read-viewer');
  const failure = page.getByTestId('shared-sequence-read-error');
  const loaded = page.getByTestId('sequence-loaded');
  const readOwner = async () => {
    await expect(loaded).toHaveCount(1);
    const documentId = await loaded.getAttribute('data-document-id');
    const active = page.locator('[role="tab"][data-tab-id][aria-selected="true"]');
    await expect(active).toHaveCount(1);
    const tabId = await active.getAttribute('data-tab-id');
    if (!documentId || !tabId) throw new Error('SANGER_C2_VISIBLE_OWNER_REQUIRED');
    const observed = await page.evaluate(
      async ({ documentId, tabId, readPath }) => {
        const bridge = window.__test;
        if (!bridge?.resolveSequenceDocumentIdForSource)
          throw new Error('SANGER_C2_EXISTING_CATALOG_OBSERVATION_REQUIRED');
        const state = bridge.getSequenceStore();
        const sequence = state.sequences[documentId];
        if (!sequence) throw new Error('SANGER_C2_CURRENT_SEQUENCE_REQUIRED');
        const tabs = bridge.getCanvasState().panels.flatMap((panel) => panel.tabs);
        return {
          documentId,
          tabId,
          sourceDocumentId: await bridge.resolveSequenceDocumentIdForSource(readPath),
          currentTabOwners: tabs.filter((tab) => tab.id === tabId).map((tab) => tab.entityId),
          sequenceId: sequence.id,
          calledBases: sequence.sequence,
          qualityCount: sequence.quality?.length ?? null,
          version: state.getVersion(documentId),
          savedVersion: state.savedVersions[documentId],
          dirty: state.isDirty(documentId),
        };
      },
      { documentId, tabId, readPath }
    );
    expect(observed.sourceDocumentId).toBe(documentId);
    expect(observed.currentTabOwners).toEqual([documentId]);
    expect(observed.calledBases).toBe(CALLED_BASES);
    expect(observed.dirty).toBe(false);
    return observed;
  };
  const closeRead = async (tabId: string) => {
    const close = page.getByTestId(`tab-close-${tabId}`);
    await expect(close).toBeVisible();
    await close.click();
    await expect(close).toHaveCount(0);
  };
  const readPaint = (laneId: string) =>
    page.evaluate((id) => {
      const registry: unknown = Reflect.get(window, '__webglRendererByProduct');
      if (!registry || typeof registry !== 'object') return null;
      const renderer: unknown = Reflect.get(registry, 'indexed');
      if (!renderer || typeof renderer !== 'object') return null;
      const inspect: unknown = Reflect.get(renderer, 'getTrackDiagnostics');
      if (typeof inspect !== 'function') return null;
      const diagnostics: unknown = Reflect.apply(inspect, renderer, [id]);
      if (!diagnostics || typeof diagnostics !== 'object') return null;
      const kind: unknown = Reflect.get(diagnostics, 'kind');
      const paintCount: unknown = Reflect.get(diagnostics, 'paintCount');
      const channelStrokes: unknown = Reflect.get(diagnostics, 'channelStrokes');
      const qualityBars: unknown = Reflect.get(diagnostics, 'qualityBars');
      const baseGlyphs: unknown = Reflect.get(diagnostics, 'baseGlyphs');
      if (
        typeof kind !== 'string' ||
        typeof paintCount !== 'number' ||
        typeof channelStrokes !== 'number' ||
        typeof qualityBars !== 'number' ||
        typeof baseGlyphs !== 'number'
      )
        return null;
      return { kind, paintCount, channelStrokes, qualityBars, baseGlyphs };
    }, laneId);
  const requirePaint = async (sequenceId: string) => {
    await expect(failure).toHaveCount(0);
    await expect(viewer.getByTestId('indexed-genome-webgl-map').locator('canvas')).toBeVisible();
    const laneId = `sanger-direct-${sequenceId}`;
    await expect(viewer).toHaveAttribute('data-read-lane-ids', laneId);
    await expect
      .poll(
        async () => {
          const current = await readPaint(laneId);
          return Boolean(
            current &&
            current.kind === 'sanger' &&
            current.channelStrokes === 4 &&
            current.paintCount > 0 &&
            current.qualityBars > 0 &&
            current.baseGlyphs > 0
          );
        },
        { timeout: 15_000 }
      )
      .toBe(true);
    return readPaint(laneId);
  };

  await fileTreeItemByName(page, READ_NAME).dblclick();
  await expect(failure).toBeVisible({ timeout: 15_000 });
  await expect(viewer.locator('canvas')).toHaveCount(0);
  await expect(viewer).toHaveAttribute('data-read-lane-ids', '');
  const firstRefused = await readOwner();
  expect(firstRefused.qualityCount).toBe(5);
  expect(readFileSync(readPath)).toEqual(Buffer.from(corrupt));
  expect(readFileSync(workspace.gbFile)).toEqual(referenceBefore);
  await info.attach('sanger-c2-first-corruption-refused', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await closeRead(firstRefused.tabId);

  await fileTreeItemByName(page, READ_NAME).dblclick();
  await expect(failure).toBeVisible({ timeout: 15_000 });
  await expect(viewer.locator('canvas')).toHaveCount(0);
  await expect(viewer).toHaveAttribute('data-read-lane-ids', '');
  const unchangedRefused = await readOwner();
  expect(unchangedRefused.documentId).toBe(firstRefused.documentId);
  expect(unchangedRefused.qualityCount).toBe(5);
  expect(unchangedRefused.calledBases).toBe(firstRefused.calledBases);
  expect(readFileSync(readPath)).toEqual(Buffer.from(corrupt));
  expect(readFileSync(workspace.gbFile)).toEqual(referenceBefore);
  await info.attach('sanger-c2-unchanged-corruption-refused-again', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await closeRead(unchangedRefused.tabId);

  writeFileSync(readPath, corrected);
  workspace.git(`add -- "${READ_NAME}"`);
  workspace.git(`commit --only -m "Correct synthetic Sanger input" -- "${READ_NAME}"`);
  await fileTreeItemByName(page, READ_NAME).dblclick();
  await expect(failure).toHaveCount(0);
  await expect(viewer.getByTestId('indexed-genome-webgl-map').locator('canvas')).toBeVisible({
    timeout: 15_000,
  });
  const recovered = await readOwner();
  expect(recovered.documentId).toBe(firstRefused.documentId);
  expect(recovered.qualityCount).toBe(6);
  expect(recovered.calledBases).toBe(firstRefused.calledBases);
  const recoveredPaint = await requirePaint(recovered.sequenceId);
  expect(readFileSync(readPath)).toEqual(Buffer.from(corrected));
  expect(readFileSync(workspace.gbFile)).toEqual(referenceBefore);
  await info.attach('sanger-c2-corrected-same-source-painted', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await closeRead(recovered.tabId);

  await fileTreeItemByName(page, READ_NAME).dblclick();
  await expect(viewer.getByTestId('indexed-genome-webgl-map').locator('canvas')).toBeVisible({
    timeout: 15_000,
  });
  const reopened = await readOwner();
  expect(reopened.documentId).toBe(recovered.documentId);
  expect(reopened.qualityCount).toBe(6);
  expect(reopened.calledBases).toBe(recovered.calledBases);
  const reopenedPaint = await requirePaint(reopened.sequenceId);
  expect(readFileSync(readPath)).toEqual(Buffer.from(corrected));
  expect(readFileSync(workspace.gbFile)).toEqual(referenceBefore);
  await workflowCollector.waitForAcceptedEvent((event) => event.event === 'sanger_read_stage', {
    after: cursor,
    timeoutMs: 15_000,
  });
  await workflowCollector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });
  const observedSangerRows = sangerRows(workflowCollector, cursor);
  expect(observedSangerRows.length).toBeGreaterThan(0);
  for (const row of observedSangerRows) closedWire(row);
  expect(errors).toEqual([]);
  await info.attach('sanger-c2-corrected-source-reopened', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await info.attach('sanger-c2-outer-recovery-ownership', {
    body: Buffer.from(
      JSON.stringify({
        scope: 'owned standalone AB1 outer close/reopen and explicit same-path correction only',
        firstRefused,
        unchangedRefused,
        recovered,
        reopened,
        recoveredPaint,
        reopenedPaint,
        observedSangerRows,
        correctedSourceRetained: readFileSync(readPath).equals(Buffer.from(corrected)),
        referenceRetained: readFileSync(workspace.gbFile).equals(referenceBefore),
        attachmentRecoveryQualified: false,
        scientificPerformanceReleaseQualified: false,
      })
    ),
    contentType: 'application/json',
  });
  await nativeWorkflowPrivacy(workflowCollector, [
    workspace.dir,
    readPath,
    READ_NAME,
    CALLED_BASES,
    workspace.gbFile,
  ]);
});
