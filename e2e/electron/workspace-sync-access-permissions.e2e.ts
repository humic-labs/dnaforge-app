// @electron-lane linux
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test, expect } from './electron-fixtures';
import type { AccessAction } from './fixtures/workspace-sync-access-main';
import {
  createRendererDefines,
  testRendererDefineValues,
} from '../../apps/desktop/src/shared/renderer-build-defines';

const managementActions: AccessAction[] = ['grant', 'invite', 'resend', 'revoke'];

test('native access actions preserve valid bindings and stop confirmed revocation', async ({
  electronApp,
}, info) => {
  let responses: Array<{ status: number; body: unknown }> = [];
  const requests: Array<{
    method: string | undefined;
    path: string | undefined;
    authorization: string | undefined;
  }> = [];
  const server = createServer((request, response) => {
    requests.push({
      method: request.method,
      path: request.url,
      authorization: request.headers.authorization,
    });
    request.resume();
    const next = responses.shift();
    response.writeHead(next?.status ?? 500, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(next?.body ?? { code: 'UNEXPECTED_REQUEST' }));
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No owned HTTP address.');
    const baseUrl = `http://127.0.0.1:${address.port}`;
    await mkdir(info.outputDir, { recursive: true });
    const fixturePath = info.outputPath('workspace-sync-access-main.cjs');
    await build({
      entryPoints: [resolve(__dirname, 'fixtures/workspace-sync-access-main.ts')],
      outfile: fixturePath,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['electron', 'better-sqlite3', '@sentry/electron/main'],
      define: createRendererDefines(testRendererDefineValues({ appVersion: '1.0.0' })),
    });
    for (const scenario of ['management-denied', 'target-missing', 'access-removed'] as const) {
      for (const action of managementActions) {
        requests.length = 0;
        responses = [
          {
            status: scenario === 'management-denied' ? 403 : 404,
            body: {
              code: scenario === 'management-denied' ? 'FORBIDDEN' : 'NOT_FOUND',
              message: 'Synthetic HTTP boundary refusal.',
            },
          },
        ];
        if (scenario !== 'management-denied')
          responses.push(
            scenario === 'target-missing'
              ? {
                  status: 200,
                  body: {
                    workspaceId: 'remote-a',
                    displayName: 'Shared fixture',
                    viewer: {
                      role: 'manager',
                      sources: [{ kind: 'direct', role: 'manager', orgId: null }],
                    },
                    owner: {
                      kind: 'personal',
                      accountId: 'account-owner',
                      email: 'owner@example.test',
                      displayName: null,
                    },
                    canManage: true,
                    admins: [],
                    grants: [],
                    invites: [],
                  },
                }
              : { status: 404, body: { code: 'NOT_FOUND', message: 'Workspace not found.' } }
          );
        const result = await electronApp.evaluate(
          async (_electron, input) => {
            const requireFromMain = process
              .getBuiltinModule('module')
              .createRequire(process.execPath);
            const fixture: typeof import('./fixtures/workspace-sync-access-main') = requireFromMain(
              input.fixturePath
            );
            const DatabaseConstructor: typeof import('better-sqlite3') =
              requireFromMain('better-sqlite3');
            return fixture.runAccessAction(input, DatabaseConstructor);
          },
          {
            fixturePath,
            baseUrl,
            action,
            databasePath: info.outputPath(`${scenario}-${action}.sqlite`),
          }
        );
        expect(result.result).toMatchObject({ ok: false });
        const removed = scenario === 'access-removed';
        expect(result.binding).toMatchObject({
          enabled: removed ? 0 : 1,
          detached_reason: removed ? 'access_removed' : null,
        });
        expect(result.queue).toMatchObject({ status: removed ? 'blocked' : 'pending' });
        expect(requests).toHaveLength(scenario === 'management-denied' ? 1 : 2);
        expect(
          requests.every((request) => request.authorization === 'Bearer synthetic-access-token')
        ).toBe(true);
        if (scenario !== 'management-denied')
          expect(requests[1]).toMatchObject({
            method: 'GET',
            path: '/api/desktop-sync/workspaces/remote-a/access',
          });
        expect(responses).toEqual([]);
      }
    }
    for (const status of [200, 403, 404]) {
      requests.length = 0;
      responses = [
        {
          status,
          body:
            status === 200
              ? {
                  workspaceId: 'remote-a',
                  displayName: 'Old project',
                  viewer: {
                    role: 'manager',
                    sources: [{ kind: 'direct', role: 'manager', orgId: null }],
                  },
                  owner: {
                    kind: 'personal',
                    accountId: 'account-owner',
                    email: 'owner@example.test',
                    displayName: null,
                  },
                  canManage: true,
                  admins: [],
                  grants: [],
                  invites: [],
                }
              : { code: status === 403 ? 'FORBIDDEN' : 'NOT_FOUND' },
        },
      ];
      const result = await electronApp.evaluate(
        async (_electron, input) => {
          const requireFromMain = process
            .getBuiltinModule('module')
            .createRequire(process.execPath);
          const fixture: typeof import('./fixtures/workspace-sync-access-main') = requireFromMain(
            input.fixturePath
          );
          const DatabaseConstructor: typeof import('better-sqlite3') =
            requireFromMain('better-sqlite3');
          return fixture.runAccessAction(
            { ...input, action: 'read', replaceBinding: true },
            DatabaseConstructor
          );
        },
        { fixturePath, baseUrl, databasePath: info.outputPath(`replacement-${status}.sqlite`) }
      );
      expect(result.result).toMatchObject({ ok: false });
      expect(result.binding).toMatchObject({
        enabled: 1,
        detached_reason: null,
        access_role: 'viewer',
        remote_workspace_id: 'remote-a',
      });
      expect(result.queue).toMatchObject({ status: 'pending', error_code: null });
      expect(requests).toHaveLength(1);
      expect(responses).toEqual([]);
    }
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    );
  }
});

test('native pending admission stays queued without claiming sync acceptance', async ({
  electronApp,
}, info) => {
  const requests: Array<{
    authorization: string | undefined;
    idempotency: string | string[] | undefined;
  }> = [];
  let code = 'SEQUENCE_PACKAGE_ADMISSION_PENDING';
  const server = createServer((request, response) => {
    requests.push({
      authorization: request.headers.authorization,
      idempotency: request.headers['idempotency-key'],
    });
    request.resume();
    response.writeHead(503, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ code, message: 'Stored sequence packages are being verified.' }));
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No owned HTTP address.');
    await mkdir(info.outputDir, { recursive: true });
    const fixturePath = info.outputPath('workspace-sync-admission-main.cjs');
    await build({
      entryPoints: [resolve(__dirname, 'fixtures/workspace-sync-access-main.ts')],
      outfile: fixturePath,
      bundle: true,
      platform: 'node',
      format: 'cjs',
      external: ['electron', 'better-sqlite3', '@sentry/electron/main'],
      define: createRendererDefines(testRendererDefineValues({ appVersion: '1.0.0' })),
    });
    for (const scenario of [
      {
        code: 'SEQUENCE_PACKAGE_ADMISSION_PENDING',
        error: 'IN_PROGRESS',
        axis: 'queued',
        label: 'Syncing',
      },
      {
        code: 'INTERNAL_ERROR',
        error: 'SERVER',
        axis: 'offline_retry',
        label: 'Offline — changes saved on this computer',
      },
    ]) {
      code = scenario.code;
      const result = await electronApp.evaluate(
        async (_electron, input) => {
          const requireFromMain = process
            .getBuiltinModule('module')
            .createRequire(process.execPath);
          const fixture: typeof import('./fixtures/workspace-sync-access-main') = requireFromMain(
            input.fixturePath
          );
          const DatabaseConstructor: typeof import('better-sqlite3') =
            requireFromMain('better-sqlite3');
          return fixture.runAdmissionProgress(input, DatabaseConstructor);
        },
        {
          fixturePath,
          databasePath: info.outputPath(`${code}.sqlite`),
          baseUrl: `http://127.0.0.1:${address.port}`,
        }
      );
      expect(result.result).toMatchObject({ ok: false });
      if (scenario.error === 'IN_PROGRESS')
        expect(result.result).toMatchObject({
          message: 'Sync is still in progress. DNAForge will retry automatically.',
        });
      expect(result.status).toMatchObject({
        syncAxis: scenario.axis,
        canDisplayPlainSynced: false,
        blockers: expect.arrayContaining(['queued_work', 'local_head_mismatch']),
      });
      expect(result.display.label).toBe(scenario.label);
      expect(result.queue).toMatchObject({
        status: 'retry_wait',
        error_code: scenario.error,
        idempotency_key: 'immutable-upload',
        attempt_count: 1,
        next_attempt_at: 2100,
      });
      expect(result.acceptedVersions).toEqual({ count: 0 });
      await info.attach(`admission-${code}`, {
        body: JSON.stringify(result, null, 2),
        contentType: 'application/json',
      });
    }
    expect(requests).toEqual(
      Array.from({ length: 2 }, () => ({
        authorization: 'Bearer synthetic-access-token',
        idempotency: 'immutable-upload',
      }))
    );
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    );
  }
});
