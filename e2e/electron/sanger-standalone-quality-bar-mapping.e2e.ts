// @electron-lane macos-gpu
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { captureQualityBarRaster, measureQualityBars } from './helpers/sanger-quality-bar-raster';
import { collectPageErrors, fileTreeItemByName } from './electron-fixtures';
import { expect, workflowConsent, nativeWorkflowPrivacy } from './helpers/native-workflow-telemetry';
import { projectRelativePath, settledProjectHead } from './helpers/settled-project-head';
import {
  READ_NAME,
  CALLED_BASES,
  qualityBarTest,
  inspectQualityBarRead,
  reportQualityBarFailure,
  type QualityBarWorkspace,
} from './helpers/sanger-quality-bar-workflow';

type PreparedWorkspace = QualityBarWorkspace & {
  readonly preparedSourceBlob: string;
  readonly preparedInput: Buffer;
};

const test = qualityBarTest.extend<{ workspace: PreparedWorkspace }>({
  workspace: async ({ workspace }, use) => {
    await use({
      ...workspace,
      preparedSourceBlob: workspace.git(`rev-parse "HEAD:${READ_NAME}"`),
      preparedInput: readFileSync(join(workspace.dir, READ_NAME)),
    });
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
  const errors = collectPageErrors(page);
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
    const { viewer, canvas, owner } = await inspectQualityBarRead(page, readPath);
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
    return reportQualityBarFailure(info, failureClass, error);
  }
});
