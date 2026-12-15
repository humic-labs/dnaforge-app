// @electron-lane macos-gpu
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileTreeItemByName } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import {
  test as base,
  expect,
  workflowConsent,
  nativeWorkflowPrivacy,
  type WorkflowCollector,
  type WorkflowEvent,
} from './helpers/native-workflow-telemetry';
import { registerNativeWorkflowPrivacyValues } from './helpers/native-workflow-privacy-lifecycle';

const READ_NAME = 'SANGER_C1_WIRE_CANARY.ab1';
const CALLED_BASES = 'ACGTAC';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const FIELD_KEYS = [
  'feature_area',
  'operation_id',
  'sanger_read_revision_id',
  'sanger_view_id',
  'viewport_operation_id',
  'sanger_stage',
  'sanger_origin',
  'sanger_classification',
  'sanger_reason',
  'sanger_started_at_ms',
  'sanger_parse_started_at_ms',
  'sanger_view_started_at_ms',
  'viewport_started_at_ms',
  'sanger_viewport_kind',
  'sanger_trace_available',
  'sanger_quality_available',
  'sanger_trace_visible',
  'sanger_quality_visible',
  'sanger_bases_visible',
  'occurred_at_ms',
];
const SDK_KEYS = new Set([
  'token',
  'distinct_id',
  '$device_id',
  '$session_id',
  '$window_id',
  '$lib',
  '$lib_version',
  '$geoip_disable',
  '$process_person_profile',
  '$time',
  '$insert_id',
  '$browser',
  '$browser_version',
  '$os',
  '$os_version',
  '$device_type',
  '$screen_height',
  '$screen_width',
  '$viewport_height',
  '$viewport_width',
  '$host',
  '$event_type',
  '$element_type',
  '$current_url',
  '$pathname',
  '$groups',
  'event_version',
  'screen_category',
  'app_version',
  'platform_family',
  'environment',
  'release_channel',
  'build_tag',
  'artifact_build_tag',
  'telemetry_mode',
  'beta_invite_id',
  'beta_cohort',
  'invite_batch',
  'app_session_id',
  'episode_correlation_id',
  'pseudonymous_install_id',
  'pseudonymous_attempt_id',
  'pseudonymous_download_id',
  'is_synthetic',
  'telemetry_canary_id',
  'telemetry_actor',
  'runtime_origin_class',
  'ci_run_id',
  'internal_operator',
  'identity_kind',
]);
const UUID_KEYS = new Set([
  'operation_id',
  'sanger_read_revision_id',
  'sanger_view_id',
  'viewport_operation_id',
]);
const CLOCK_KEYS = new Set([
  'sanger_started_at_ms',
  'sanger_parse_started_at_ms',
  'sanger_view_started_at_ms',
  'viewport_started_at_ms',
  'occurred_at_ms',
]);
const BOOLEAN_KEYS = new Set([
  'sanger_trace_available',
  'sanger_quality_available',
  'sanger_trace_visible',
  'sanger_quality_visible',
  'sanger_bases_visible',
]);
const ENUM_FIELDS: Record<string, readonly string[]> = {
  feature_area: ['file'],
  sanger_stage: [
    'read_requested',
    'parse_started',
    'parsed',
    'revision_ready',
    'scene_admitted',
    'first_viewport_presented',
    'read_refused',
    'read_failed',
    'read_cancelled',
    'read_superseded',
    'viewport_accepted',
    'viewport_presented',
    'viewport_refused',
    'viewport_failed',
    'viewport_cancelled',
    'viewport_superseded',
  ],
  sanger_origin: ['initial_read', 'local_reload', 'native_reload', 'attached_read', 'reopen'],
  sanger_classification: ['requested_ab1', 'decoded_ab1'],
  sanger_reason: [
    'source_unavailable',
    'decode',
    'scene',
    'renderer',
    'stale_revision',
    'closed',
    'superseded',
  ],
  sanger_viewport_kind: ['pan', 'zoom'],
};

function syntheticAb1(qualityCount = 6): Uint8Array {
  const shorts = (values: number[]) => {
    const result = new Uint8Array(values.length * 2);
    const view = new DataView(result.buffer);
    values.forEach((value, index) => view.setInt16(index * 2, value, false));
    return result;
  };
  const characters = (text: string) =>
    Uint8Array.from(text, (character) => character.charCodeAt(0));
  const entries = [
    { tag: 'PBAS', number: 2, size: 1, data: characters('ACGTAC') },
    { tag: 'PCON', number: 2, size: 1, data: new Uint8Array(qualityCount).fill(40) },
    { tag: 'PLOC', number: 2, size: 2, data: shorts([1, 3, 5, 7, 9, 11]) },
    { tag: 'FWO_', number: 1, size: 1, data: characters('ACGT') },
    ...[9, 10, 11, 12].map((number) => ({
      tag: 'DATA',
      number,
      size: 2,
      data: shorts(Array.from({ length: 16 }, (_, index) => (index % 4 === number % 4 ? 30 : 0))),
    })),
  ];
  const directoryOffset = 128;
  let dataOffset = directoryOffset + entries.length * 28;
  const bytes = new Uint8Array(
    dataOffset +
      entries.reduce((count, entry) => count + (entry.data.length > 4 ? entry.data.length : 0), 0)
  );
  const view = new DataView(bytes.buffer);
  view.setUint32(0, 0x41424946, false);
  view.setInt16(4, 101, false);
  view.setInt32(18, entries.length, false);
  view.setInt32(26, directoryOffset, false);
  entries.forEach((entry, index) => {
    const offset = directoryOffset + index * 28;
    bytes.set(characters(entry.tag), offset);
    view.setInt32(offset + 4, entry.number, false);
    view.setInt16(offset + 8, entry.size === 2 ? 4 : 2, false);
    view.setInt16(offset + 10, entry.size, false);
    view.setInt32(offset + 12, entry.data.length / entry.size, false);
    view.setInt32(offset + 16, entry.data.length, false);
    if (entry.data.length <= 4) bytes.set(entry.data, offset + 20);
    else {
      view.setInt32(offset + 20, dataOffset, false);
      bytes.set(entry.data, dataOffset);
      dataOffset += entry.data.length;
    }
  });
  return bytes;
}

const test = base.extend<{ workspace: TestWorkspace }>({
  workspace: async ({ workflowCollector }, use) => {
    const workspace = createTestWorkspace({ name: 'sanger-c1-closed-egress' });
    try {
      const readPath = join(workspace.dir, READ_NAME);
      writeFileSync(readPath, syntheticAb1());
      workspace.git('add .');
      workspace.git('commit -m "Add synthetic Sanger lifecycle input"');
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

function properties(event: WorkflowEvent): Record<string, unknown> {
  if (!event.properties) throw new Error('SANGER_WIRE_PROPERTIES_REQUIRED');
  return event.properties;
}
function sangerRows(collector: WorkflowCollector, after: number) {
  return collector.eventsSince(after).filter((event) => event.event === 'sanger_read_stage');
}
function oneStage(events: WorkflowEvent[], stage: string) {
  const matches = events.filter((event) => event.properties?.sanger_stage === stage);
  expect(matches, `SANGER_NATIVE_${stage.toUpperCase()}_ONCE_REQUIRED`).toHaveLength(1);
  const row = matches[0];
  if (!row) throw new Error('SANGER_NATIVE_STAGE_REQUIRED');
  return properties(row);
}
function closedWire(event: WorkflowEvent) {
  const value = properties(event);
  expect(value.event_version).toBe(1);
  for (const [key, item] of Object.entries(value)) {
    expect(FIELD_KEYS.includes(key) || SDK_KEYS.has(key), 'SANGER_WIRE_UNKNOWN_KEY').toBe(true);
    if (key === '$groups') {
      expect(item && typeof item === 'object' && !Array.isArray(item)).toBeTruthy();
      const groups = item as Record<string, unknown>;
      expect(Object.keys(groups)).toEqual(['organization']);
      expect(groups.organization).toMatch(UUID);
    } else {
      expect(
        item === null || ['string', 'number', 'boolean'].includes(typeof item),
        'SANGER_WIRE_NONSCALAR_VALUE'
      ).toBe(true);
    }
    if (UUID_KEYS.has(key)) expect(item).toMatch(UUID);
    if (CLOCK_KEYS.has(key)) {
      expect(typeof item).toBe('number');
      expect(Number.isFinite(item)).toBe(true);
      expect(item).toBeGreaterThanOrEqual(0);
    }
    if (BOOLEAN_KEYS.has(key)) expect(typeof item).toBe('boolean');
    if (ENUM_FIELDS[key]) expect(ENUM_FIELDS[key]).toContain(item);
  }
}

test('an actual AB1 read preserves original lifecycle and native paint identity in closed SDK egress', async ({
  page,
  workspace,
  workflowCollector,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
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
  const corrupt = syntheticAb1(5);
  const corrected = syntheticAb1(6);
  const referenceBefore = readFileSync(workspace.gbFile);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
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
