// @electron-lane macos-gpu
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { captureQualityBarRaster, measureQualityBars } from './helpers/sanger-quality-bar-raster';
import { collectPageErrors, fileTreeItemByName } from './electron-fixtures';
import { expect, workflowConsent, nativeWorkflowPrivacy } from './helpers/native-workflow-telemetry';
import { projectRelativePath, settledProjectHead } from './helpers/settled-project-head';
import {
  READ_NAME,
  CALLED_BASES,
  qualityBarTest as test,
  inspectQualityBarRead,
  reportQualityBarFailure,
} from './helpers/sanger-quality-bar-workflow';

test.describe.configure({ timeout: 60_000 });

test('native low and high Sanger qualities paint their own frozen colors and bar heights', async ({
  electronApp,
  page,
  workspace,
  workflowCollector,
}, info) => {
  let failureClass: 'precondition' | 'product' = 'precondition';
  const readPath = join(workspace.dir, READ_NAME);
  const input = readFileSync(readPath);
  const reference = readFileSync(workspace.gbFile);
  const errors = collectPageErrors(page);
  try {
    await workflowConsent(page);
    await page.evaluate(() => {
      Reflect.set(window, '__webglExposeForTests', true);
    });
    failureClass = 'product';
    await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
    await fileTreeItemByName(page, READ_NAME).dblclick();
    failureClass = 'product';
    const { viewer, canvas, owner } = await inspectQualityBarRead(page, readPath);
    const laneId = `sanger-direct-${owner.sequenceId}`;
    await expect(viewer, 'SANGER_BAR_RESULT_LANE_OWNER').toHaveAttribute(
      'data-read-lane-ids',
      laneId
    );
    failureClass = 'precondition';
    const application = page.locator('[data-workspace-session-runtime="electron"]');
    await expect(application).toHaveAttribute('data-workspace-session-phase', 'idle');
    await expect(application).toHaveAttribute('data-workspace-session-workspace-id', workspace.dir);
    const sourceHead = await settledProjectHead(workspace, workspace.gbFile);
    expect(
      workspace.git(`merge-base "${workspace.preparedHead}" "${sourceHead}"`),
      'SANGER_BAR_PRECONDITION_H0_PARENT'
    ).toBe(workspace.preparedHead);
    expect(
      workspace.git(
        `rev-list --count HEAD -- "${projectRelativePath(workspace, workspace.gbFile)}"`
      ),
      'SANGER_BAR_PRECONDITION_H0_ONCE'
    ).toBe('1');
    const sourceBlob = workspace.git(`rev-parse "HEAD:${READ_NAME}"`);
    const raster = await captureQualityBarRaster(electronApp, page, canvas, laneId, info);
    await info.attach('sanger-c1-per-bar-composited-raster', {
      body: Buffer.from(
        JSON.stringify({
          raster,
          owner,
          preparedHead: workspace.preparedHead,
          sourceHead,
          sourceBlob,
        })
      ),
      contentType: 'application/json',
    });
    failureClass = 'product';
    const measured = measureQualityBars(raster);
    expect(readFileSync(readPath), 'SANGER_BAR_RESULT_SOURCE_BYTES').toEqual(input);
    expect(readFileSync(workspace.gbFile), 'SANGER_BAR_RESULT_REFERENCE_BYTES').toEqual(reference);
    expect(workspace.git('rev-parse HEAD'), 'SANGER_BAR_RESULT_H0_RETAINED').toBe(sourceHead);
    expect(workspace.git(`rev-parse "HEAD:${READ_NAME}"`), 'SANGER_BAR_RESULT_SOURCE_BLOB').toBe(
      sourceBlob
    );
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
