// @electron-lane manual: Requires the retained scientific corpus and an independently owned native backend.
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { randomUUID, createHash } from 'node:crypto';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import Database from 'better-sqlite3';
import {
  describeScientificCloudHistory,
  serializeScientificHistory,
} from '../../packages/core/scientific-objects/src/index';
import { exportCanonicalClosure } from '../../packages/core/workspace-revisions/src/codec';
import {
  scientificHistoryCurrentFiles,
  validateScientificCloudManifest,
} from '../../packages/core/scientific-artifacts/src/index';
import { ScientificObjectStore } from '../../apps/desktop/src/main/scientific-object-store';
import { reconcileScientificNativeProjectionsInsideTx } from '../../apps/desktop/src/main/scientific-native-projection';
import { parseWorkspaceIdentity } from '../../packages/core/domain-services/src/scientific-documents';
import { workspaceScopeKey } from '../../apps/desktop/src/shared/workspace-scoped-identity';
import {
  test,
  expect,
  closeAndVerifyExited,
  stopFixtureOwnedSidecar,
  openSequenceDocument,
} from './electron-fixtures';
import { createTestWorkspace } from './fixtures/git-workspace';
import { scientificHistoryReuse } from './helpers/scientific-history-reuse';
import { ScientificRecoveryAttempt } from './helpers/scientific-recovery-lifecycle';
import { createDisposableScenarioTestProfile } from '../helpers/disposable-scenario-profile';
import { isWorkspaceMountReady, mountWorkspaceFolder } from './helpers/renderer-workspace-mount';

const capture = process.env.DNAFORGE_SCIENTIFIC_SAVE_CAPTURE;
const source = scientificHistoryReuse(
  process.env.DNAFORGE_SCIENTIFIC_HISTORY_SOURCE_RECEIPT,
  capture
);
const reused = scientificHistoryReuse(
  process.env.DNAFORGE_SCIENTIFIC_HISTORY_REUSE_RECEIPT,
  capture,
  'scientific-cloud-independent-receiver'
);
const journey = test.extend<{ historyLifecycle: ScientificRecoveryAttempt }>({
  historyLifecycle: async ({ sidecarRuntime }, use, testInfo) => {
    const owner = new ScientificRecoveryAttempt({
      ledgerRoot: join(homedir(), '.waypoint-test', 'e2e3243-cloud-history-attempts'),
      captureRoot: process.env.DNAFORGE_SCIENTIFIC_RECOVERY_CAPTURE,
      sourceCapture: capture,
      pin: process.env.DNAFORGE_SCIENTIFIC_RECOVERY_PIN,
      writerPort: sidecarRuntime.externallyOwned ? undefined : sidecarRuntime.apiPort,
    });
    testInfo.annotations.push(owner.annotation);
    try {
      await use(owner);
    } finally {
      owner.finish(
        testInfo.status === 'passed'
          ? 'passed'
          : testInfo.status === 'interrupted'
            ? 'interrupted'
            : 'failed',
        testInfo.errors.map((error) => ({ message: error.message, stack: error.stack }))
      );
    }
  },
  workspace: async ({ historyLifecycle }, use) => {
    const workspace = reused
      ? {
          dir: reused.workspace,
          gbFile: join(reused.workspace, 'pRS416.U03450.1.gb'),
          files: [],
          git: (args: string) =>
            execFileSync('git', args.split(' '), { cwd: reused.workspace, encoding: 'utf8' }),
          readFile: () => readFileSync(join(reused.workspace, 'pRS416.U03450.1.gb'), 'utf8'),
          editFile: (text: string) =>
            writeFileSync(join(reused.workspace, 'pRS416.U03450.1.gb'), text),
          cleanup: () => {
            throw new Error('The named independent receiver stays under its lifecycle owner.');
          },
        }
      : createTestWorkspace({ name: 'scientific-recovery', empty: true });
    historyLifecycle.registerRoot('workspace', workspace.dir);
    await use(workspace);
  },
  userDataProfile: async ({ workspace, historyLifecycle }, use) => {
    if (!capture || !source)
      throw new Error('Use the approved protected capture and stopped native source receipt.');
    const parent = join(realpathSync(tmpdir()), 'dnaforge-electron-test-profiles');
    mkdirSync(parent, { recursive: true });
    const path =
      reused?.profile ?? createDisposableScenarioTestProfile(parent, 'electron-userdata-');
    historyLifecycle.registerRoot('profile', path);
    historyLifecycle.writeDiagnostic('native-receiver.json', {
      status: 'starting',
      source: source.profile,
      project: workspace.dir,
      profile: path,
      previousReceipt: reused?.previousReceipt,
    });
    await use({ path, release: (assertExited: () => void) => assertExited() });
  },
  page: async ({ electronApp, workspace }, use) => {
    const p = await electronApp.firstWindow();
    await p.waitForLoadState('domcontentloaded');
    await expect(p.getByTestId('files-button')).toBeVisible();
    await p.waitForFunction(isWorkspaceMountReady);
    await p.evaluate(mountWorkspaceFolder, workspace.dir);
    await p.waitForFunction(
      (root) => window.__test?.getWorkspaceRootPaths?.().includes(root),
      workspace.dir
    );
    await use(p);
  },
});

journey(
  'independent native profile adopts the saved real scientific authority and reopens its exact resources and history',
  async ({
    page,
    workspace,
    userDataProfile,
    electronApp,
    sidecarRuntime,
    relaunchElectron,
    historyLifecycle,
  }) => {
    journey.setTimeout(240_000);
    const errors: string[] = [];
    const observe = (p: typeof page) => {
      p.on('pageerror', (error) => errors.push(error.message));
      p.on('console', (message) => {
        if (
          message.type() === 'error' &&
          /scientific|primer|strain|genbank|reconcile|viewer/iu.test(message.text())
        )
          errors.push(message.text());
      });
    };
    observe(page);
    const local = await page.evaluate(async (root) => {
      const rows = await window.electronAPI.db.select<{ id: number; repo_uuid: string | null }>(
        'SELECT id,repo_uuid FROM workspaces WHERE path=?',
        [root]
      );
      return rows[0]!;
    }, workspace.dir);
    await closeAndVerifyExited(electronApp);
    await stopFixtureOwnedSidecar(sidecarRuntime);
    const nativeBinding = join(
      __dirname,
      '../../apps/desktop/src/main/__tests__/__fixtures__/better_sqlite3_node.node'
    );
    const sourcePath = join(source!.profile, 'dnaforge.db');
    const sourceBefore = createHash('sha256').update(readFileSync(sourcePath)).digest('hex');
    const original = new Database(sourcePath, {
      readonly: true,
      fileMustExist: true,
      nativeBinding,
    });
    const receiver = new Database(join(userDataProfile.path, 'dnaforge.db'), {
      fileMustExist: true,
      nativeBinding,
    });
    let expected: ReturnType<ScientificObjectStore['read']>,
      recordCount = 0,
      logical = '',
      receiverUuid: string;
    let snapshots: { resourceId: string; revisionId: string; path: string; document: unknown }[];
    let currentFiles: ReturnType<typeof scientificHistoryCurrentFiles>;
    let sourceWorkingHashes: { path: string; hash: string }[];
    try {
      const originalOwner = original
        .prepare('SELECT id FROM workspaces WHERE path=?')
        .get(source!.workspace) as { id: number };
      const sourceStore = new ScientificObjectStore(original, originalOwner.id);
      expected = sourceStore.read();
      const history = sourceStore.exportHistory();
      currentFiles = scientificHistoryCurrentFiles(expected.graph, expected.head);
      const currentManifest = {
        schemaVersion: 1 as const,
        files: currentFiles.map((file) => {
          const bytes = readFileSync(join(source!.workspace, file.path));
          return {
            path: file.path,
            contentSha256: createHash('sha256').update(bytes).digest('hex'),
            sizeBytes: bytes.byteLength,
            contentType: 'application/octet-stream',
          };
        }),
      };
      sourceWorkingHashes = currentManifest.files.map((file) => ({
        path: file.path,
        hash: file.contentSha256,
      }));
      const workingDifferences = currentManifest.files.filter(
        (file, index) =>
          file.contentSha256 !== currentFiles[index].blob.hash.slice('sha256:'.length) ||
          file.sizeBytes !== currentFiles[index].blob.byteLength
      );
      if (workingDifferences.length)
        expect(() =>
          validateScientificCloudManifest(expected.graph, expected.head, currentManifest)
        ).toThrow(/differ from accepted/);
      else validateScientificCloudManifest(expected.graph, expected.head, currentManifest);
      historyLifecycle.writeDiagnostic('source-manifest-binding.json', {
        status: workingDifferences.length ? 'working-edits-refused' : 'passed',
        acceptedHead: expected.head,
        files: currentManifest.files.length,
        source: source!.workspace,
        workingDifferences: workingDifferences.map((file) => ({
          path: file.path,
          hash: file.contentSha256,
        })),
      });
      logical = history.graph.workspaceId;
      recordCount = history.graph.records.length;
      snapshots = sourceStore
        .catalog()
        .entries.filter((entry) => !entry.tombstone && entry.path)
        .flatMap((entry) => {
          const snapshot = expected.reader.current(entry.resourceId);
          return snapshot && entry.path
            ? [
                {
                  resourceId: snapshot.resourceId,
                  revisionId: snapshot.revisionId,
                  path: entry.path,
                  document: snapshot.document,
                },
              ]
            : [];
        });
      receiverUuid = local.repo_uuid ?? randomUUID();

      if (local.id === originalOwner.id) {
        for (const table of [
          'scientific_revision_records',
          'scientific_revision_refs',
          'scientific_revision_blobs',
          'scientific_materialization_jobs',
        ])
          expect(
            receiver
              .prepare(`SELECT count(*) AS n FROM ${table} WHERE workspace_id=?`)
              .get(local.id)
          ).toEqual({ n: 0 });
        const max = receiver.prepare('SELECT max(id) AS id FROM workspaces').get() as {
          id: number;
        };
        const next = Math.max(91, originalOwner.id + 1, max.id + 1);
        const quoted = (value: string) => `"${value.replaceAll('"', '""')}"`;
        receiver.pragma('foreign_keys = ON');
        receiver
          .transaction(() => {
            receiver.pragma('defer_foreign_keys = ON');
            for (const table of receiver
              .prepare("SELECT name FROM sqlite_master WHERE type='table'")
              .all() as { name: string }[])
              for (const key of receiver
                .prepare(`PRAGMA foreign_key_list(${quoted(table.name)})`)
                .all() as { table: string; from: string; to: string }[])
                if (key.table === 'workspaces' && key.to === 'id')
                  receiver
                    .prepare(
                      `UPDATE ${quoted(table.name)} SET ${quoted(key.from)}=? WHERE ${quoted(key.from)}=?`
                    )
                    .run(next, local.id);
            receiver.prepare('UPDATE workspaces SET id=? WHERE id=?').run(next, local.id);
          })
          .immediate();
        expect(receiver.pragma('foreign_key_check')).toEqual([]);
        local.id = next;
      }
      receiver.prepare('UPDATE workspaces SET repo_uuid=? WHERE id=?').run(receiverUuid, local.id);
      expect(receiverUuid).not.toBe(logical);
      expect(local.id).not.toBe(originalOwner.id);
      const store = new ScientificObjectStore(receiver, local.id);
      const installation = store.installHistory(
        {
          archive: {
            descriptor: describeScientificCloudHistory(history),
            bytes: serializeScientificHistory(history),
          },
          expectedHead: store.read().head,
          readBlob: (blob) => sourceStore.readBlob(blob),
        },
        () => {
          reconcileScientificNativeProjectionsInsideTx(receiver, local.id);
          return undefined;
        }
      );
      expect(['adopted', 'unchanged']).toContain(installation.kind);
      expect(store.read().head).toBe(expected.head);
      const after = new Map(
        exportCanonicalClosure(store.read().graph).records.map((record) => [record.id, record])
      );
      for (const record of history.graph.records) expect(after.get(record.id)).toEqual(record);
      historyLifecycle.writeDiagnostic('native-receiver.json', {
        status: 'database-installed',
        logicalWorkspaceId: logical,
        receivedHead: expected.head,
        records: recordCount,
        blobs: history.blobs.length,
        local,
        receiverUuid,
        installation,
        project: workspace.dir,
        profile: userDataProfile.path,
      });
    } finally {
      receiver.close();
      original.close();
    }
    expect(createHash('sha256').update(readFileSync(sourcePath)).digest('hex')).toBe(sourceBefore);
    const primary =
      snapshots!.find((entry) => entry.path === 'pRS416.U03450.1.gb') ??
      snapshots!.find((entry) => (entry.document as { kind: string }).kind === 'sequence')!;
    workspace.gbFile = join(workspace.dir, primary.path);
    let reopened = await relaunchElectron();
    observe(reopened);
    const identity = parseWorkspaceIdentity(workspaceScopeKey(receiverUuid!, local.id));
    const request = { workspaceRoot: workspace.dir, request: { workspace: identity } };
    await expect
      .poll(
        () =>
          reopened.evaluate((input) => window.electronAPI.scientificObjects.list(input), request),
        { timeout: 90_000 }
      )
      .toMatchObject({ head: expected!.head, entries: expect.arrayContaining(snapshots!) });
    const receivedManifest = {
      schemaVersion: 1 as const,
      files: currentFiles!.map((file) => {
        const bytes = readFileSync(join(workspace.dir, file.path));
        return {
          path: file.path,
          contentSha256: createHash('sha256').update(bytes).digest('hex'),
          sizeBytes: bytes.byteLength,
          contentType: 'application/octet-stream',
        };
      }),
    };
    validateScientificCloudManifest(expected!.graph, expected!.head, receivedManifest);
    expect(() =>
      validateScientificCloudManifest(expected!.graph, expected!.head, {
        ...receivedManifest,
        files: receivedManifest.files.slice(1),
      })
    ).toThrow(/differ from accepted/);
    expect(() =>
      validateScientificCloudManifest(expected!.graph, expected!.head, {
        ...receivedManifest,
        files: receivedManifest.files.map((file, index) =>
          index ? file : { ...file, contentSha256: '0'.repeat(64) }
        ),
      })
    ).toThrow(/differ from accepted/);
    historyLifecycle.writeDiagnostic('received-manifest-binding.json', {
      status: 'passed',
      files: receivedManifest.files.length,
    });

    historyLifecycle.writeDiagnostic('restored-file-list-before-open.json', {
      status: 'observed',
      rows: await reopened.getByTestId('file-tree-item').count(),
      emptyFolder: await reopened.getByText('Empty folder', { exact: true }).count(),
    });
    await expect(reopened.getByTestId('file-tree-item').first()).toBeVisible();
    const opened = await openSequenceDocument(reopened, join(workspace.dir, primary.path));
    await expect(
      reopened.locator('[data-testid="sequence-viewer-container"] canvas').first()
    ).toBeVisible();
    await expect
      .poll(() =>
        reopened.evaluate(
          (id) => window.__test!.getSequenceStore().sequences[id]?.sequence,
          opened.documentId
        )
      )
      .toBe((primary.document as { bases: string }).bases);
    const primer = snapshots!.find(
      (entry) => (entry.document as { kind: string }).kind === 'primer'
    )!;
    const acceptedPrimer = await reopened.evaluate(
      (input) => window.electronAPI.scientificObjects.read(input),
      {
        workspaceRoot: workspace.dir,
        request: {
          workspace: identity,
          resourceId: primer.resourceId,
          revisionId: primer.revisionId,
        },
      }
    );
    expect(acceptedPrimer?.document).toEqual(primer.document);
    expect(errors).toEqual([]);
    for (const file of sourceWorkingHashes!)
      expect(
        createHash('sha256')
          .update(readFileSync(join(source!.workspace, file.path)))
          .digest('hex')
      ).toBe(file.hash);
    await reopened.screenshot({
      path: join(historyLifecycle.diagnosticsPath, 'native-received-sequence.png'),
    });
    reopened = await relaunchElectron();
    observe(reopened);
    expect(
      (
        await reopened.evaluate(
          (input) => window.electronAPI.scientificObjects.list(input),
          request
        )
      ).head
    ).toBe(expected!.head);
    expect(errors).toEqual([]);
    historyLifecycle.writeDiagnostic('native-receiver-final.json', {
      status: 'passed',
      head: expected!.head,
      logicalWorkspaceId: logical,
      receiverUuid: receiverUuid!,
      localWorkspaceId: local.id,
      records: recordCount,
      sourceDatabaseUnchanged: true,
      errors,
    });
  }
);
