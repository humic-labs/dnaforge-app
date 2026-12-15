// @electron-lane linux
import { existsSync, readdirSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import type {
  WorkspaceOperationStage,
  workspaceOperationFailureState,
} from '../../apps/desktop/src/services/workspace-operation-test-injection';
import type { WorkspaceSyncRuntime } from '../../apps/desktop/src/main/workspace-sync-runtime';
import { test, expect } from './electron-fixtures';
import { injectReadyAssembly } from './helpers/ready-assembly';
import { runNativeFixtureStatements } from './helpers/native-fixture-sql';
import { openLimsRegistry, registryRow } from './lims-shared';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

type OperationStage = WorkspaceOperationStage;
type FailureState = ReturnType<typeof workspaceOperationFailureState>;
type ReplayResult = Awaited<
  ReturnType<WorkspaceSyncRuntime['replayPendingRendererRefreshForTest']>
>;

function ownerBridge(page: Page) {
  return {
    isAvailable: () =>
      page.evaluate(() => Boolean((window as unknown as { __test?: unknown }).__test)),
    arm: (input: { stage: OperationStage; workspaceRoot?: string | null }) =>
      page.evaluate(
        (value) =>
          (window as unknown as DesktopTestWindow).__test.armWorkspaceOperationFailure(
            value
          ) as Promise<void>,
        input
      ),
    disarm: () =>
      page.evaluate(
        () =>
          (
            window as unknown as DesktopTestWindow
          ).__test.disarmWorkspaceOperationFailure() as Promise<void>
      ),
    failureState: () =>
      page.evaluate(
        () =>
          (
            window as unknown as DesktopTestWindow
          ).__test.workspaceOperationFailureState() as Promise<FailureState>
      ),
    participantCount: () =>
      page.evaluate(
        () =>
          (
            window as unknown as DesktopTestWindow
          ).__test.workspaceDisplayParticipantCount() as Promise<number>
      ),
    waitForReconcileIdle: (workspaceRoot: string) =>
      page.evaluate(
        (root) =>
          (window as unknown as DesktopTestWindow).__test.waitForWorkspaceReconcileIdle(
            root
          ) as Promise<void>,
        workspaceRoot
      ),
    constructIdFor: async (designId: string) => {
      const constructId = await page.evaluate(
        (id) =>
          ((window as unknown as DesktopTestWindow).__test.getDesignStore().designs[id]
            ?.constructId ?? null) as string | null,
        designId
      );
      if (!constructId)
        throw new Error(`Design ${designId} has no construct id after finalization.`);
      return constructId;
    },
  };
}

type DeliveryRow = {
  id: string;
  state: string;
  last_error_code: string | null;
  last_error_message: string | null;
  settled_at: number | null;
};

async function clickFinalize(page: Page, panelId: string): Promise<void> {
  const finalizeButton = page.locator(
    `[data-panel-content="${panelId}"] [data-testid="finalize-accepted-assembly"]`
  );
  await expect(finalizeButton).toBeVisible({ timeout: 20_000 });
  await expect(finalizeButton).toBeEnabled({ timeout: 20_000 });
  await finalizeButton.click();
}

async function commitCount(
  workspace: { git: (cmd: string) => string },
  baseHead: string
): Promise<number> {
  return Number(workspace.git(`rev-list --count ${baseHead}..HEAD`));
}

async function waitForCommitCount(
  workspace: { git: (cmd: string) => string },
  baseHead: string,
  expected: number
): Promise<void> {
  await expect.poll(() => commitCount(workspace, baseHead), { timeout: 60_000 }).toBe(expected);
}

async function waitForDesignTabMaturation(page: Page, designId: string): Promise<void> {
  await expect
    .poll(
      () =>
        page.evaluate(
          (id) =>
            !(window as unknown as DesktopTestWindow).__canvasStore
              .getState()
              .findTab('design', id),
          designId
        ),
      { timeout: 30_000 }
    )
    .toBe(true);
}

function committedFiles(workspace: { git: (cmd: string) => string }, ref = 'HEAD'): string[] {
  return workspace
    .git(`show --name-only --format= ${ref}`)
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean);
}

function expectFinalizationCommit(files: string[]): void {
  expect(files.some((f) => f.startsWith('assemblies/') && f.endsWith('.gb'))).toBe(true);
  expect(files.some((f) => f.startsWith('assemblies/') && f.endsWith('/.forge/plasmid.json'))).toBe(
    true
  );
  expect(files.some((f) => f.startsWith('.waypoint/lims/'))).toBe(true);
}

function packageDirs(workspaceDir: string): string[] {
  const assembliesDir = join(workspaceDir, 'assemblies');
  if (!existsSync(assembliesDir)) return [];
  return readdirSync(assembliesDir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name);
}

const errorToasts = (page: Page) => page.locator('[data-testid="toast-error"]');

async function readDelivery(page: Page, deliveryId: string): Promise<DeliveryRow | undefined> {
  const rows = await page.evaluate(
    (id) =>
      (window as unknown as DesktopTestWindow).electronAPI!.db.select(
        `SELECT id, state, last_error_code, last_error_message, settled_at
         FROM workspace_sync_renderer_deliveries WHERE id = ?`,
        [id]
      ) as Promise<DeliveryRow[]>,
    deliveryId
  );
  return rows[0];
}

async function replayPendingDelivery(
  electronApp: ElectronApplication,
  workspaceId: number
): Promise<ReplayResult> {
  return electronApp.evaluate(
    (_electron, id) =>
      (
        globalThis as unknown as {
          __waypointTest: {
            replayPendingRendererRefreshForTest(workspaceId: number): Promise<ReplayResult>;
          };
        }
      ).__waypointTest.replayPendingRendererRefreshForTest(id),
    workspaceId
  );
}

test.describe('workspace operation owner', () => {
  test.beforeEach(async ({ page }) => {
    const owner = ownerBridge(page);
    expect(await owner.isAvailable()).toBe(true);
    await owner.disarm();
  });

  test('finalization commits the same durable file set with the Registry closed and open', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(240_000);
    const rendererErrors: string[] = [];
    page.on('pageerror', (error) => rendererErrors.push(error.message));

    const owner = ownerBridge(page);
    const baseline = await owner.participantCount();
    const closed = await injectReadyAssembly(page, 'realAssemblyGibsonPcrPcr', workspace.dir);
    const headBeforeClosed = workspace.git('rev-parse HEAD');
    await clickFinalize(page, closed.panelId);
    await waitForCommitCount(workspace, headBeforeClosed, 1);
    await waitForDesignTabMaturation(page, closed.id);
    const closedFiles = committedFiles(workspace);
    expectFinalizationCommit(closedFiles);
    const closedConstructId = await owner.constructIdFor(closed.id);

    expect(await owner.participantCount()).toBe(baseline);
    await openLimsRegistry(page);
    await expect.poll(() => owner.participantCount()).toBe(baseline + 1);
    await expect(registryRow(page, closedConstructId)).toBeVisible({ timeout: 30_000 });

    const open = await injectReadyAssembly(page, 'realAssemblyGibsonPcrPcrSpacer', workspace.dir);
    const headBeforeOpen = workspace.git('rev-parse HEAD');
    await clickFinalize(page, open.panelId);
    await waitForCommitCount(workspace, headBeforeOpen, 1);
    await waitForDesignTabMaturation(page, open.id);
    const openFiles = committedFiles(workspace);
    expectFinalizationCommit(openFiles);
    const openConstructId = await owner.constructIdFor(open.id);
    await expect(registryRow(page, openConstructId)).toBeVisible({ timeout: 30_000 });

    const categories = (files: string[]) =>
      [
        ...new Set(
          files.map((f) =>
            f
              .replace(/assemblies\/[^/]+\//, 'assemblies/<pkg>/')
              .replace(/\/[^/]+\.(gb|primers\.csv|primers\.fasta)$/, '/<name>.$1')
          )
        ),
      ].sort();
    expect(categories(openFiles).filter((f) => f.startsWith('assemblies/'))).toEqual(
      categories(closedFiles).filter((f) => f.startsWith('assemblies/'))
    );
    expect(workspace.git('status --porcelain')).not.toContain('.waypoint/lims/');
    expect(rendererErrors).toEqual([]);
  });

  test('a failed reconstruction stops before history and an exact retry finishes with one commit', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(240_000);
    const owner = ownerBridge(page);
    const design = await injectReadyAssembly(page, 'realAssemblyGibsonPcrPcr', workspace.dir);
    const headBefore = workspace.git('rev-parse HEAD');
    await owner.arm({ stage: 'reconstruction', workspaceRoot: workspace.dir });
    try {
      await clickFinalize(page, design.panelId);
      const errorCard = page.locator(
        `[data-panel-content="${design.panelId}"] [data-testid="accepted-assembly-error"]`
      );
      await expect(errorCard).toBeVisible({ timeout: 60_000 });
      await expect(errorCard).toContainText(/workspace records could not be rebuilt/i);
      expect(await owner.failureState()).toMatchObject({
        stage: 'reconstruction',
        hits: 1,
        pending: false,
      });
      expect(await commitCount(workspace, headBefore)).toBe(0);
      const written = packageDirs(workspace.dir);
      expect(written.length).toBeGreaterThanOrEqual(1);
      expect(
        existsSync(join(workspace.dir, 'assemblies', written[0], '.forge', 'plasmid.json'))
      ).toBe(true);
      expect(workspace.git('status --porcelain')).toContain('assemblies/');
      expect(
        await page.evaluate(
          (id) =>
            Boolean(
              (window as unknown as DesktopTestWindow).__canvasStore
                .getState()
                .findTab('design', id)
            ),
          design.id
        )
      ).toBe(true);
    } finally {
      await owner.disarm();
    }

    await clickFinalize(page, design.panelId);
    await waitForCommitCount(workspace, headBefore, 1);
    await expect(page.locator('[data-testid="confirm-dialog-confirm"]')).toHaveCount(0);
    await waitForDesignTabMaturation(page, design.id);
    expectFinalizationCommit(committedFiles(workspace));
    expect(packageDirs(workspace.dir)).toHaveLength(1);
    expect(workspace.git('status --porcelain')).not.toContain('.waypoint/lims/');
  });

  test('a failed Registry reload cannot change the durable finalization outcome or spam pop-ups', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(240_000);
    const owner = ownerBridge(page);
    const baseline = await owner.participantCount();
    await openLimsRegistry(page);
    await expect.poll(() => owner.participantCount()).toBe(baseline + 1);
    const design = await injectReadyAssembly(page, 'realAssemblyGibsonPcrPcr', workspace.dir);
    const headBefore = workspace.git('rev-parse HEAD');
    await owner.arm({ stage: 'display', workspaceRoot: workspace.dir });
    try {
      await clickFinalize(page, design.panelId);
      await waitForCommitCount(workspace, headBefore, 1);
      await waitForDesignTabMaturation(page, design.id);
      expectFinalizationCommit(committedFiles(workspace));
      expect(await owner.failureState()).toMatchObject({ stage: 'display', hits: 1 });
      await expect(errorToasts(page)).toHaveCount(0);
    } finally {
      await owner.disarm();
    }

    const constructId = await owner.constructIdFor(design.id);
    await expect(registryRow(page, constructId)).toHaveCount(0);
    await page.evaluate((root) => {
      window.dispatchEvent(
        new CustomEvent('waypoint:workspace-files-changed', { detail: { workspaceRoot: root } })
      );
    }, workspace.dir);
    await expect(registryRow(page, constructId)).toBeVisible({ timeout: 30_000 });
    await expect(errorToasts(page)).toHaveCount(0);
  });

  test('an incoming delivery stays pending until its required Registry reload succeeds', async ({
    electronApp,
    page,
    workspace,
  }) => {
    test.setTimeout(180_000);
    const owner = ownerBridge(page);
    const rendererErrors: string[] = [];
    page.on('pageerror', (error) => rendererErrors.push(error.message));
    const baseline = await owner.participantCount();
    await openLimsRegistry(page);
    await expect.poll(() => owner.participantCount()).toBe(baseline + 1);

    const workspaceUuid = randomUUID();
    const remoteWorkspaceId = randomUUID();
    const remoteVersionId = randomUUID();
    const deliveryId = `renderer-refresh-${randomUUID()}`;
    const localHeadSha = workspace.git('rev-parse HEAD');
    const payload = JSON.stringify({
      version: 1,
      notice: {
        workspaceUuid,
        workspaceRoot: workspace.dir,
        remoteVersionId,
        changedPaths: [workspace.gbFile],
        deletedPaths: [],
        affectedNotebookIds: [],
        affectedDesignIds: [],
        deletedDesignIds: [],
      },
    });
    const [workspaceRow] = await page.evaluate(
      (workspacePath) =>
        (window as unknown as DesktopTestWindow).electronAPI!.db.select(
          'SELECT id FROM workspaces WHERE path = ? LIMIT 1',
          [workspacePath]
        ) as Promise<Array<{ id: number }>>,
      workspace.dir
    );
    if (!workspaceRow) throw new Error('The native workspace row was not mounted.');
    await runNativeFixtureStatements(electronApp, [
      {
        sql: 'UPDATE workspaces SET repo_uuid = ? WHERE id = ?',
        params: [workspaceUuid, workspaceRow.id],
      },
      {
        sql: `INSERT INTO workspace_sync_bindings (
           workspace_id, workspace_uuid, owner_account_id, remote_workspace_id, enabled,
           remote_latest_version_id, remote_latest_version_number, last_acked_local_head_sha,
           created_at, updated_at
         ) VALUES (?, ?, 'account-a', ?, 1, ?, 2, ?, 10, 10)`,
        params: [workspaceRow.id, workspaceUuid, remoteWorkspaceId, remoteVersionId, localHeadSha],
      },
      {
        sql: `INSERT INTO workspace_sync_renderer_deliveries (
           id, workspace_id, workspace_uuid, workspace_root, owner_account_id, remote_workspace_id,
           remote_version_id, local_head_sha, payload_version, payload_json, state, created_at, updated_at
         ) VALUES (?, ?, ?, ?, 'account-a', ?, ?, ?, 1, ?, 'pending', 20, 20)`,
        params: [
          deliveryId,
          workspaceRow.id,
          workspaceUuid,
          workspace.dir,
          remoteWorkspaceId,
          remoteVersionId,
          localHeadSha,
          payload,
        ],
      },
    ]);

    await owner.arm({ stage: 'display', workspaceRoot: workspace.dir });
    try {
      const failed = await replayPendingDelivery(electronApp, workspaceRow.id);
      expect(failed).toMatchObject({ state: 'pending', deliveryId });
      expect((failed as { error: string }).error).toMatch(/Injected workspace display failure/);
      expect(await readDelivery(page, deliveryId)).toMatchObject({
        state: 'pending',
        last_error_code: 'RENDERER_DELIVERY_FAILED',
        settled_at: null,
      });
      expect((await readDelivery(page, deliveryId))?.last_error_message).toMatch(
        /Injected workspace display failure/
      );
      expect(
        await page.evaluate(() => {
          const event = new Event('beforeinput', { bubbles: true, cancelable: true });
          document.body.dispatchEvent(event);
          return event.defaultPrevented;
        })
      ).toBe(false);
    } finally {
      await owner.disarm();
    }

    const succeeded = await replayPendingDelivery(electronApp, workspaceRow.id);
    expect(succeeded).toEqual({ state: 'succeeded', deliveryId });
    const settled = await readDelivery(page, deliveryId);
    expect(settled).toMatchObject({
      state: 'succeeded',
      last_error_code: null,
      last_error_message: null,
    });
    expect(settled?.settled_at).not.toBeNull();
    expect(await replayPendingDelivery(electronApp, workspaceRow.id)).toEqual({ state: 'none' });
    await owner.waitForReconcileIdle(workspace.dir);
    expect(rendererErrors).toEqual([]);
  });
});
