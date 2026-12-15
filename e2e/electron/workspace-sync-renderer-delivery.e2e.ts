// @electron-lane linux
import { randomUUID } from 'node:crypto';

import { CURRENT_SCHEMA_VERSION } from './helpers/application-schema-version';
import { expect, test } from './electron-fixtures';
import {
  nativeWorkspaceSchemaVersionFixture,
  setWorkspaceIdentityFixture,
} from './helpers/workspace-identity-fixture';
import { runNativeFixtureStatements } from './helpers/native-fixture-sql';

const LEGACY_SCHEMA_VERSION = 33;
const VALID_LEGACY_ID = 'legacy-renderer-delivery-valid';
const MALFORMED_LEGACY_ID = 'legacy-renderer-delivery-malformed';
const MALFORMED_PAYLOAD = '{not-json';

type WorkspaceRow = {
  id: number;
  path: string;
};

type DeliveryRow = {
  id: string;
  payload_json: string | null;
  state: string;
  last_error_code: string | null;
  last_error_message: string | null;
};

async function readDeliveries(page: import('@playwright/test').Page, workspaceId: number) {
  return page.evaluate(
    (id) =>
      window.electronAPI.db.select<DeliveryRow[]>(
        `SELECT id, payload_json, state, last_error_code, last_error_message
         FROM workspace_sync_renderer_deliveries
         WHERE workspace_id = ?
         ORDER BY id`,
        [id]
      ),
    workspaceId
  );
}

test('migrates and retains pending renderer deliveries across native restarts', async ({
  page,
  electronApp,
  workspace,
  relaunchElectron,
}) => {
  const rendererErrors: string[] = [];
  const watchRenderer = (activePage: import('@playwright/test').Page): void => {
    activePage.on('pageerror', (error) => rendererErrors.push(error.message));
  };
  watchRenderer(page);

  const workspaceUuid = randomUUID();
  const remoteWorkspaceId = randomUUID();
  const remoteVersionId = randomUUID();
  const localHeadSha = workspace.git('rev-parse HEAD');
  const validPayload = JSON.stringify({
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
      window.electronAPI.db.select<WorkspaceRow[]>(
        'SELECT id, path FROM workspaces WHERE path = ? LIMIT 1',
        [workspacePath]
      ),
    workspace.dir
  );
  expect(workspaceRow).toEqual({ id: expect.any(Number), path: workspace.dir });
  if (!workspaceRow) throw new Error('The native workspace row was not mounted.');

  await setWorkspaceIdentityFixture(electronApp, {
    workspaceId: workspaceRow.id,
    workspaceRoot: workspace.dir,
    workspaceUuid,
  });
  await runNativeFixtureStatements(electronApp, [
    {
      sql: `INSERT INTO workspace_sync_bindings (
           workspace_id, workspace_uuid, owner_account_id, remote_workspace_id, enabled,
           remote_latest_version_id, remote_latest_version_number, last_acked_local_head_sha,
           created_at, updated_at
         ) VALUES (?, ?, 'account-a', ?, 1, ?, 2, ?, 10, 10)`,
      params: [workspaceRow.id, workspaceUuid, remoteWorkspaceId, remoteVersionId, localHeadSha],
    },
  ]);

  await runNativeFixtureStatements(electronApp, [
    {
      sql: `INSERT INTO workspace_sync_queue (
           id, workspace_id, operation, status, base_remote_version_id, local_head_sha,
           error_code, error_message, created_at, updated_at
         ) VALUES (?, ?, 'refresh', 'failed', ?, ?, 'RENDERER_REFRESH_PENDING', ?, 20, 20)`,
      params: [VALID_LEGACY_ID, workspaceRow.id, remoteVersionId, localHeadSha, validPayload],
    },
    {
      sql: `INSERT INTO workspace_sync_queue (
           id, workspace_id, operation, status, base_remote_version_id, local_head_sha,
           error_code, error_message, created_at, updated_at
         ) VALUES (?, ?, 'refresh', 'failed', ?, ?, 'RENDERER_REFRESH_PENDING', ?, 21, 21)`,
      params: [
        MALFORMED_LEGACY_ID,
        workspaceRow.id,
        remoteVersionId,
        localHeadSha,
        MALFORMED_PAYLOAD,
      ],
    },
  ]);
  expect(await nativeWorkspaceSchemaVersionFixture(electronApp, LEGACY_SCHEMA_VERSION)).toBe(
    LEGACY_SCHEMA_VERSION
  );

  const restarted = await relaunchElectron(undefined, 'window');
  let restartedPage = restarted.page;
  watchRenderer(restartedPage);

  expect(await nativeWorkspaceSchemaVersionFixture(restarted.app)).toBe(CURRENT_SCHEMA_VERSION);
  expect(await readDeliveries(restartedPage, workspaceRow.id)).toEqual([
    {
      id: MALFORMED_LEGACY_ID,
      payload_json: MALFORMED_PAYLOAD,
      state: 'needs_attention',
      last_error_code: 'RENDERER_DELIVERY_INVALID',
      last_error_message: 'Pending renderer refresh payload is unreadable.',
    },
    {
      id: VALID_LEGACY_ID,
      payload_json: validPayload,
      state: 'pending',
      last_error_code: null,
      last_error_message: null,
    },
  ]);
  expect(
    await restartedPage.evaluate(
      ({ malformedLegacyId, validLegacyId }) =>
        window.electronAPI.db.select<Array<{ id: string }>>(
          `SELECT id FROM workspace_sync_queue
           WHERE id IN (?, ?)
           ORDER BY id`,
          [malformedLegacyId, validLegacyId]
        ),
      {
        malformedLegacyId: MALFORMED_LEGACY_ID,
        validLegacyId: VALID_LEGACY_ID,
      }
    )
  ).toEqual([]);

  const migratedStatus = await restartedPage.evaluate(
    (uuid) => window.electronAPI.cloudSync.getStatus(uuid),
    workspaceUuid
  );
  expect(migratedStatus).toMatchObject({
    canDisplayPlainSynced: false,
    blockers: expect.arrayContaining([
      'auth_unavailable',
      'renderer_refresh_pending',
      'terminal_error',
    ]),
    terminalErrorCode: 'RENDERER_DELIVERY_INVALID',
    terminalErrorMessage: 'Pending renderer refresh payload is unreadable.',
  });
  expect(migratedStatus.terminalErrorMessage).not.toContain(MALFORMED_PAYLOAD);
  expect(
    await restartedPage.evaluate(
      (uuid) => window.electronAPI.cloudSync.deleteCloudCopy(uuid),
      workspaceUuid
    )
  ).toMatchObject({
    ok: false,
    message: 'The desktop must finish applying incoming changes before removing the cloud copy.',
  });

  const cleanup = await runNativeFixtureStatements(restarted.app, [
    {
      sql: `INSERT INTO workspace_sync_queue (
           id, workspace_id, operation, status, error_code, error_message, created_at, updated_at
         ) VALUES ('generic-sync-error', ?, 'refresh', 'failed', 'SERVER',
           'temporary sync failure', 30, 30)`,
      params: [workspaceRow.id],
    },
    {
      sql: 'DELETE FROM workspace_sync_queue WHERE workspace_id = ?',
      params: [workspaceRow.id],
    },
  ]);
  expect(cleanup[1]).toBe(1);

  restartedPage = await relaunchElectron();
  watchRenderer(restartedPage);
  expect(await readDeliveries(restartedPage, workspaceRow.id)).toEqual([
    expect.objectContaining({
      id: MALFORMED_LEGACY_ID,
      payload_json: MALFORMED_PAYLOAD,
      state: 'needs_attention',
    }),
    expect.objectContaining({
      id: VALID_LEGACY_ID,
      payload_json: validPayload,
      state: 'pending',
    }),
  ]);
  expect(
    await restartedPage.evaluate(
      (uuid) => window.electronAPI.cloudSync.getStatus(uuid),
      workspaceUuid
    )
  ).toMatchObject({
    canDisplayPlainSynced: false,
    blockers: expect.arrayContaining(['renderer_refresh_pending']),
    terminalErrorMessage: 'Pending renderer refresh payload is unreadable.',
  });
  expect(rendererErrors).toEqual([]);
});
