// @electron-lane macos-gpu
import { readSangerTrackPaint } from './helpers/sanger-track-paint';
import { properties, sangerRows, closedWire } from './helpers/sanger-workflow-events';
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
import { pngAttachment } from '../helpers/test-attachments';

const READ_NAME = 'SANGER_C1_WIRE_CANARY.ab1';
const CALLED_BASES = 'ACGTAC';

const test = base.extend<{ workspace: TestWorkspace }>({
  workspace: async ({ workflowCollector }, use) => {
    const workspace = createTestWorkspace({ name: 'sanger-c1-closed-egress' });
    try {
      const readPath = join(workspace.dir, READ_NAME);
      writeFileSync(readPath, syntheticAb1({ qualityScore: 0 }));
      workspace.commit('Record synthetic Sanger zero qualities');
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

test('a genuine AB1 preserves supplied zero qualities while native channels and called bases paint', async ({
  page,
  workspace,
  workflowCollector,
}, info) => {
  const readPath = join(workspace.dir, READ_NAME);
  const zeroQuality = syntheticAb1({ qualityScore: 0 });
  const referenceBefore = readFileSync(workspace.gbFile);
  const errors = collectPageErrors(page);
  registerNativeWorkflowPrivacyValues(workflowCollector, [workspace.gbFile]);
  await workflowConsent(page);
  expect(readFileSync(readPath)).toEqual(Buffer.from(zeroQuality));
  const sourceHead = workspace.git('rev-parse HEAD');
  const sourceBlob = workspace.git(`rev-parse "HEAD:${READ_NAME}"`);
  const cursor = workflowCollector.cursor();
  await page.evaluate(() => {
    (window as unknown as { __webglExposeForTests?: boolean }).__webglExposeForTests = true;
  });
  await fileTreeItemByName(page, READ_NAME).dblclick();
  const viewer = page.getByTestId('shared-sequence-read-viewer');
  const failure = page.getByTestId('shared-sequence-read-error');
  await expect(viewer).toBeVisible();
  await expect(failure).toHaveCount(0);
  await expect(viewer.getByTestId('indexed-genome-webgl-map').locator('canvas')).toBeVisible();
  const loaded = page.getByTestId('sequence-loaded');
  await expect(loaded).toHaveCount(1);
  const documentId = await loaded.getAttribute('data-document-id');
  const active = page.locator('[role="tab"][data-tab-id][aria-selected="true"]');
  await expect(active).toHaveCount(1);
  const tabId = await active.getAttribute('data-tab-id');
  if (!documentId || !tabId) throw new Error('SANGER_Q0_VISIBLE_OWNER_REQUIRED');
  const owner = await page.evaluate(
    async ({ documentId, tabId, readPath }) => {
      const bridge = window.__test;
      if (!bridge?.resolveSequenceDocumentIdForSource)
        throw new Error('SANGER_Q0_EXISTING_CATALOG_OBSERVATION_REQUIRED');
      const state = bridge.getSequenceStore();
      const sequence = state.sequences[documentId];
      if (!sequence) throw new Error('SANGER_Q0_CURRENT_SEQUENCE_REQUIRED');
      const tabs = bridge.getCanvasState().panels.flatMap((panel) => panel.tabs);
      return {
        documentId,
        tabId,
        sourceDocumentId: await bridge.resolveSequenceDocumentIdForSource(readPath),
        currentTabOwners: tabs.filter((tab) => tab.id === tabId).map((tab) => tab.entityId),
        sequenceId: sequence.id,
        calledBases: sequence.sequence,
        quality: sequence.quality ? Array.from(sequence.quality) : null,
        qualityCount: sequence.quality?.length ?? null,
        version: state.getVersion(documentId),
        savedVersion: state.savedVersions[documentId],
        dirty: state.isDirty(documentId),
      };
    },
    { documentId, tabId, readPath }
  );
  expect(owner.sourceDocumentId).toBe(documentId);
  expect(owner.currentTabOwners).toEqual([documentId]);
  expect(owner.calledBases).toBe(CALLED_BASES);
  expect(owner.qualityCount).toBe(6);
  expect(owner.quality).toEqual([0, 0, 0, 0, 0, 0]);
  expect(owner.dirty).toBe(false);
  expect(owner.version).toBe(owner.savedVersion);
  const laneId = `sanger-direct-${owner.sequenceId}`;
  await expect(viewer).toHaveAttribute('data-read-lane-ids', laneId);
  await expect
    .poll(async () => {
      const current = await readSangerTrackPaint(page, laneId);
      return Boolean(
        current &&
        current.kind === 'sanger' &&
        current.channelStrokes === 4 &&
        current.paintCount > 0 &&
        current.qualityBars === 0 &&
        current.baseGlyphs > 0
      );
    })
    .toBe(true);
  const painted = await readSangerTrackPaint(page, laneId);
  expect(painted).toMatchObject({ kind: 'sanger', channelStrokes: 4, qualityBars: 0 });
  expect(painted?.paintCount).toBeGreaterThan(0);
  expect(painted?.baseGlyphs).toBeGreaterThan(0);
  await expect(failure).toHaveCount(0);
  const presented = await workflowCollector.waitForAcceptedEvent(
    (event) =>
      event.event === 'sanger_read_stage' &&
      event.properties?.sanger_stage === 'first_viewport_presented',
    { after: cursor, timeoutMs: 15_000 }
  );
  expect(properties(presented).sanger_quality_available).toBe(true);
  await workflowCollector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });
  const observedSangerRows = sangerRows(workflowCollector, cursor);
  expect(observedSangerRows.length).toBeGreaterThan(0);
  for (const row of observedSangerRows) closedWire(row);
  expect(readFileSync(readPath)).toEqual(Buffer.from(zeroQuality));
  expect(readFileSync(workspace.gbFile)).toEqual(referenceBefore);
  expect(workspace.git('rev-parse HEAD')).toBe(sourceHead);
  expect(workspace.git(`rev-parse "HEAD:${READ_NAME}"`)).toBe(sourceBlob);
  expect(errors).toEqual([]);
  await info.attach('sanger-c1-zero-quality-native-paint', pngAttachment(await page.screenshot()));
  await info.attach('sanger-c1-zero-quality-owner', {
    body: Buffer.from(JSON.stringify({ owner, painted, sourceHead, sourceBlob })),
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
