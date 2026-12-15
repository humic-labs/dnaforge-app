// @electron-lane macos-gpu
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseAb1 } from '@waypoint/sequence-utils';
import { captureQualityBarRaster, measureQualityBars } from './helpers/sanger-quality-bar-raster';
import { fileTreeItemByName } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import {
  test as base,
  expect,
  workflowConsent,
  nativeWorkflowPrivacy,
} from './helpers/native-workflow-telemetry';
import { registerNativeWorkflowPrivacyValues } from './helpers/native-workflow-privacy-lifecycle';
import { projectRelativePath, settledProjectHead } from './helpers/settled-project-head';

const READ_NAME = 'SANGER_C1_BAR_CANARY.ab1';
const CALLED_BASES = 'ACGTAC';
const QUALITIES = [10, 19, 20, 40, 60, 255];
const EXPECTED_TRACE = {
  channels: {
    A: [0, 30, 0, 0, 0, 30, 0, 0, 0, 30, 0, 0, 0, 30, 0, 0],
    C: [0, 0, 30, 0, 0, 0, 30, 0, 0, 0, 30, 0, 0, 0, 30, 0],
    G: [0, 0, 0, 30, 0, 0, 0, 30, 0, 0, 0, 30, 0, 0, 0, 30],
    T: [30, 0, 0, 0, 30, 0, 0, 0, 30, 0, 0, 0, 30, 0, 0, 0],
  },
  peakPositions: [1, 3, 5, 7, 9, 11],
  baseOrder: 'ACGT',
  maxValue: 30,
};

function syntheticAb1(): Uint8Array {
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
    { tag: 'PCON', number: 2, size: 1, data: Uint8Array.of(10, 19, 20, 40, 60, 255) },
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

type PreparedWorkspace = TestWorkspace & {
  readonly preparedHead: string;
  readonly preparedSourceBlob: string;
  readonly preparedInput: Buffer;
};

const test = base.extend<{ workspace: PreparedWorkspace }>({
  workspace: async ({ workflowCollector }, use) => {
    const workspace = createTestWorkspace({ name: 'sanger-c1-per-bar-quality' });
    try {
      const input = syntheticAb1();
      expect(input.byteLength, 'SANGER_BAR_PRECONDITION_ABIF_BYTES').toBe(504);
      const parsed = parseAb1(Buffer.from(input), READ_NAME);
      expect(parsed.sequence, 'SANGER_BAR_PRECONDITION_ABIF_SEQUENCE').toBe(CALLED_BASES);
      expect(parsed.quality, 'SANGER_BAR_PRECONDITION_ABIF_QUALITY').toEqual(QUALITIES);
      expect(parsed.metadata?.trace, 'SANGER_BAR_PRECONDITION_ABIF_TRACE').toEqual(EXPECTED_TRACE);
      writeFileSync(join(workspace.dir, READ_NAME), input);
      workspace.git(`add -- "${READ_NAME}"`);
      workspace.git(`commit --only -m "Add synthetic per-bar quality input" -- "${READ_NAME}"`);
      registerNativeWorkflowPrivacyValues(workflowCollector, [
        workspace.dir,
        workspace.gbFile,
        join(workspace.dir, READ_NAME),
        READ_NAME,
        CALLED_BASES,
      ]);
      const preparedWorkspace: PreparedWorkspace = {
        ...workspace,
        preparedHead: workspace.git('rev-parse HEAD'),
        preparedSourceBlob: workspace.git(`rev-parse "HEAD:${READ_NAME}"`),
        preparedInput: readFileSync(join(workspace.dir, READ_NAME)),
      };
      await use(preparedWorkspace);
    } finally {
      workspace.cleanup();
    }
  },
});
test.describe.configure({ timeout: 60_000 });

test('standalone Sanger low and high qualities paint frozen colors and bar heights', async ({
  electronApp,
  page,
  workspace,
  workflowCollector,
}, info) => {
  let failureClass: 'precondition' | 'product' = 'precondition';
  const readPath = join(workspace.dir, READ_NAME);
  const input = workspace.preparedInput;
  const reference = readFileSync(workspace.gbFile);
  const referencePath = projectRelativePath(workspace, workspace.gbFile);
  const sourceHead = await settledProjectHead(workspace, workspace.gbFile);
  expect(
    workspace.git(`merge-base "${workspace.preparedHead}" "${sourceHead}"`),
    'SANGER_BAR_PRECONDITION_PREPARED_ANCESTOR'
  ).toBe(workspace.preparedHead);
  const sourceBlob = workspace.preparedSourceBlob;
  expect(
    workspace.git(`rev-parse "HEAD:${READ_NAME}"`),
    'SANGER_BAR_PRECONDITION_SOURCE_BLOB'
  ).toBe(sourceBlob);
  const referenceBlob = workspace.git(`rev-parse "HEAD:${referencePath}"`);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const expectPreparedSourceUnchanged = () => {
    expect(workspace.git('rev-parse HEAD'), 'SANGER_BAR_RESULT_PRELAUNCH_HEAD').toBe(sourceHead);
    expect(
      workspace.git(`rev-parse "HEAD:${READ_NAME}"`),
      'SANGER_BAR_RESULT_PRELAUNCH_SOURCE_BLOB'
    ).toBe(sourceBlob);
    expect(
      workspace.git(`rev-parse "HEAD:${referencePath}"`),
      'SANGER_BAR_RESULT_PRELAUNCH_REFERENCE_BLOB'
    ).toBe(referenceBlob);
    expect(readFileSync(readPath), 'SANGER_BAR_RESULT_PRELAUNCH_SOURCE_BYTES').toEqual(input);
    expect(readFileSync(workspace.gbFile), 'SANGER_BAR_RESULT_PRELAUNCH_REFERENCE_BYTES').toEqual(
      reference
    );
  };
  try {
    await workflowConsent(page);
    await page.evaluate(() => {
      Reflect.set(window, '__webglExposeForTests', true);
    });
    failureClass = 'product';
    await fileTreeItemByName(page, READ_NAME).dblclick();
    failureClass = 'product';
    const viewer = page.getByTestId('shared-sequence-read-viewer');
    await expect(viewer, 'SANGER_BAR_RESULT_OPEN').toBeVisible();
    await expect(
      page.getByTestId('shared-sequence-read-error'),
      'SANGER_BAR_RESULT_REFUSAL'
    ).toHaveCount(0);
    const canvas = viewer.getByTestId('indexed-genome-webgl-map').locator('canvas');
    await expect(canvas, 'SANGER_BAR_RESULT_CANVAS').toBeVisible();
    const loaded = page.getByTestId('sequence-loaded');
    await expect(loaded).toHaveCount(1);
    const documentId = await loaded.getAttribute('data-document-id');
    const active = page.locator('[role="tab"][data-tab-id][aria-selected="true"]');
    await expect(active).toHaveCount(1);
    const tabId = await active.getAttribute('data-tab-id');
    if (!documentId || !tabId) throw new Error('SANGER_BAR_RESULT_VISIBLE_OWNER_REQUIRED');
    const owner = await page.evaluate(
      async ({ documentId, tabId, readPath }) => {
        const bridge = window.__test;
        if (!bridge?.resolveSequenceDocumentIdForSource)
          throw new Error('SANGER_BAR_PRECONDITION_OWNER_ADAPTER');
        const state = bridge.getSequenceStore();
        const sequence = state.sequences[documentId];
        if (!sequence) throw new Error('SANGER_BAR_RESULT_CURRENT_SEQUENCE');
        return {
          sourceDocumentId: await bridge.resolveSequenceDocumentIdForSource(readPath),
          currentTabOwners: bridge
            .getCanvasState()
            .panels.flatMap((panel) => panel.tabs)
            .filter((tab) => tab.id === tabId)
            .map((tab) => tab.entityId),
          sequenceId: sequence.id,
          calledBases: sequence.sequence,
          quality: sequence.quality ? Array.from(sequence.quality) : null,
          trace: sequence.metadata?.trace ?? null,
          length: sequence.length,
          version: state.getVersion(documentId),
          savedVersion: state.savedVersions[documentId],
          dirty: state.isDirty(documentId),
        };
      },
      { documentId, tabId, readPath }
    );
    expect(owner.sourceDocumentId, 'SANGER_BAR_RESULT_SOURCE_OWNER').toBe(documentId);
    expect(owner.currentTabOwners, 'SANGER_BAR_RESULT_TAB_OWNER').toEqual([documentId]);
    expect(owner.calledBases, 'SANGER_BAR_RESULT_SEQUENCE').toBe(CALLED_BASES);
    expect(owner.quality, 'SANGER_BAR_RESULT_QUALITY').toEqual(QUALITIES);
    expect(owner.trace, 'SANGER_BAR_RESULT_TRACE').toEqual(EXPECTED_TRACE);
    expect(owner.length).toBe(6);
    expect(owner.dirty).toBe(false);
    expect(Number.isInteger(owner.version)).toBe(true);
    expect(owner.version).toBeGreaterThan(0);
    expect(owner.version).toBe(owner.savedVersion);
    expectPreparedSourceUnchanged();
    const laneId = `sanger-direct-${owner.sequenceId}`;
    await expect(viewer, 'SANGER_BAR_RESULT_LANE_OWNER').toHaveAttribute(
      'data-read-lane-ids',
      laneId
    );
    failureClass = 'precondition';
    const application = page.locator('[data-workspace-session-runtime="electron"]');
    await expect(application).toHaveAttribute('data-workspace-session-phase', 'idle');
    await expect(application).toHaveAttribute('data-workspace-session-workspace-id', workspace.dir);
    const raster = await captureQualityBarRaster(electronApp, page, canvas, laneId, info);
    await info.attach('sanger-c1-per-bar-composited-raster', {
      body: Buffer.from(
        JSON.stringify({
          raster,
          owner,
          preparedHead: workspace.preparedHead,
          sourceHead,
          sourceBlob,
          referenceBlob,
        })
      ),
      contentType: 'application/json',
    });
    expectPreparedSourceUnchanged();
    failureClass = 'product';
    const measured = measureQualityBars(raster);
    expect(readFileSync(readPath), 'SANGER_BAR_RESULT_SOURCE_BYTES').toEqual(input);
    expect(readFileSync(workspace.gbFile), 'SANGER_BAR_RESULT_REFERENCE_BYTES').toEqual(reference);
    expect(workspace.git('rev-parse HEAD'), 'SANGER_BAR_RESULT_H0_RETAINED').toBe(sourceHead);
    expect(workspace.git(`rev-parse "HEAD:${READ_NAME}"`), 'SANGER_BAR_RESULT_SOURCE_BLOB').toBe(
      sourceBlob
    );
    expect(
      workspace.git(`rev-parse "HEAD:${referencePath}"`),
      'SANGER_BAR_RESULT_REFERENCE_BLOB'
    ).toBe(referenceBlob);
    expect(errors, 'SANGER_BAR_RESULT_PAGE_ERRORS').toEqual([]);
    await info.attach('sanger-c1-per-bar-measured', {
      body: Buffer.from(JSON.stringify(measured)),
      contentType: 'application/json',
    });
    await nativeWorkflowPrivacy(workflowCollector, [
      workspace.dir,
      workspace.gbFile,
      readPath,
      READ_NAME,
      CALLED_BASES,
    ]);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const classifiedFailure = message.includes('SANGER_BAR_PRECONDITION_')
      ? 'precondition'
      : message.includes('SANGER_BAR_RESULT_')
        ? 'product'
        : failureClass;
    await info.attach('sanger-c1-per-bar-failure-classification', {
      body: Buffer.from(
        JSON.stringify({
          failureClass: classifiedFailure,
          activeStage: failureClass,
          qualification: 'INCOMPLETE',
          error: message,
        })
      ),
      contentType: 'application/json',
    });
    throw error;
  }
});
