// @electron-lane linux
import { waitForScientificSequenceIdentity } from './helpers/scientific-sequence-identity';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  appendFileSync,
  cpSync,
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { type ElectronApplication, type Page } from '@playwright/test';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { parseWorkspaceIdentity } from '../../packages/core/domain-services/src/scientific-documents';
import { workspaceScopeKey } from '../../apps/desktop/src/shared/workspace-scoped-identity';
import {
  buildPrimerArtifact,
  parsePrimerArtifact,
  revisePrimerArtifactContent,
  serializePrimerArtifact,
} from '../../apps/desktop/src/features/primers/public/primer-artifact';
import Database from 'better-sqlite3';
import {
  test,
  expect,
  closeAndVerifyExited,
  finishElectronBrowserTrace,
  launchEnv,
  launchFixtureElectron,
  openSequenceDocument,
  registerElectronBootDiagnostics,
  stopFixtureOwnedSidecar,
} from './electron-fixtures';
import { createTestWorkspace } from './fixtures/git-workspace';
import { declareStandaloneGenBank } from './fixtures/standalone-genbank';
import { readLimsStrainProjectionInReadonlyDb } from './helpers/lims-audit-oracle';
import { ScientificRecoveryAttempt } from './helpers/scientific-recovery-lifecycle';
import { stopE2eOwnedElectronProcesses } from './helpers/e2e-owned-processes';

const captureRoot = process.env.DNAFORGE_SCIENTIFIC_RECOVERY_CAPTURE;
const sourceCapture = process.env.DNAFORGE_SCIENTIFIC_RECOVERY_SOURCE;
const legacyMain = process.env.DNAFORGE_SCIENTIFIC_LEGACY_MAIN;
const digest = (bytes: Uint8Array | string) => createHash('sha256').update(bytes).digest('hex');
const openReadonlyFileTestDb = (path: string) =>
  new Database(path, {
    readonly: true,
    fileMustExist: true,
    nativeBinding: join(
      __dirname,
      '../../apps/desktop/src/main/__tests__/__fixtures__/better_sqlite3_node.node'
    ),
  });

const recoveryTest = test.extend<{ recoveryLifecycle: ScientificRecoveryAttempt }>({
  recoveryLifecycle: async ({ sidecarRuntime }, use, testInfo) => {
    const attempt = new ScientificRecoveryAttempt({
      captureRoot,
      sourceCapture,
      legacyMain,
      pin: process.env.DNAFORGE_SCIENTIFIC_RECOVERY_PIN,
      writerPort: sidecarRuntime.externallyOwned ? undefined : sidecarRuntime.apiPort,
    });
    testInfo.annotations.push(attempt.annotation);
    try {
      await use(attempt);
    } finally {
      attempt.finish(
        testInfo.status === 'passed'
          ? 'passed'
          : testInfo.status === 'interrupted'
            ? 'interrupted'
            : 'failed',
        testInfo.errors.map((error) => ({ message: error.message, stack: error.stack }))
      );
    }
  },

  workspace: async ({ recoveryLifecycle }, use) => {
    const workspace = createTestWorkspace({ name: 'scientific-recovery' });
    recoveryLifecycle.registerRoot('workspace', workspace.dir);
    try {
      if (sourceCapture) {
        const source = JSON.parse(readFileSync(join(sourceCapture, 'manifest.json'), 'utf8')) as {
          status: string;
          files: { path: string; kind: string; byteLength: number; sha256: string }[];
          git: { head: string };
        };
        expect(source.status).toBe('captured');
        expect(source.git.head).toMatch(/^[0-9a-f]{40}$/u);

        expect(source.files.map((file) => file.path)).not.toContain(
          '.dnaforge/scientific-objects.json'
        );
        for (const file of source.files) {
          expect(file.kind).toBe('file');
          const path = join(sourceCapture, 'working-files', file.path);
          expect(path.startsWith(`${sourceCapture}/working-files/`)).toBe(true);
          const bytes = readFileSync(path);
          expect(bytes.length).toBe(file.byteLength);
          expect(digest(bytes)).toBe(file.sha256);
        }
        for (const path of workspace.files) rmSync(path);
        cpSync(join(sourceCapture, 'working-files'), workspace.dir, { recursive: true });
        const primary =
          source.files.find((file) => file.path === 'pRS416.U03450.1.gb') ??
          source.files.find((file) => !file.path.includes('/') && file.path.endsWith('.gb'));
        if (!primary) throw new Error('The real recovery source has no root GenBank sequence.');
        workspace.gbFile = join(workspace.dir, primary.path);
        workspace.files = source.files.map((file) => join(workspace.dir, file.path));
        const historyBundle = join(sourceCapture, 'workspace-history.bundle');
        execFileSync('git', ['-C', workspace.dir, 'bundle', 'verify', historyBundle], {
          stdio: 'pipe',
        });
        execFileSync(
          'git',
          [
            '-C',
            workspace.dir,
            'fetch',
            '--no-tags',
            historyBundle,
            `${source.git.head}:refs/heads/recovery-source-history`,
          ],
          { stdio: 'pipe' }
        );
        execFileSync(
          'git',
          ['-C', workspace.dir, 'symbolic-ref', 'HEAD', 'refs/heads/recovery-source-history'],
          { stdio: 'pipe' }
        );

        execFileSync('git', ['-C', workspace.dir, 'reset', '--mixed', source.git.head], {
          stdio: 'pipe',
        });
        expect(workspace.git('rev-parse HEAD').trim()).toBe(source.git.head);
        expect(workspace.git(`cat-file -t ${source.git.head}`).trim()).toBe('commit');
        execFileSync('git', ['-C', workspace.dir, 'fsck', '--no-dangling'], { stdio: 'pipe' });
      } else {
        declareStandaloneGenBank(workspace, basename(workspace.gbFile));
        workspace.git('add -- .forge/catalog.json');
        workspace.git('commit -m "Declare standalone sequence file"');
      }
      await use(workspace);
    } catch (error) {
      recoveryLifecycle.writeDiagnostic('workspace-setup-or-journey-error.json', {
        error: String(error),
      });
      throw error;
    }
  },
  userDataProfile: async ({ userDataProfile, workspace, recoveryLifecycle }, use) => {
    recoveryLifecycle.registerRoot('profile', userDataProfile.path);
    recoveryLifecycle.writeDiagnostic('journey.json', {
      status: 'running',
      sourceCapture,
      workspace: workspace.dir,
      profile: realpathSync(userDataProfile.path),
      legacyMain,
    });

    await use({ ...userDataProfile, release: (assertExited: () => void) => assertExited() });
  },
});

async function mount(page: Page, root: string) {
  await page.waitForLoadState('domcontentloaded');
  await page.waitForFunction(() => typeof window.__test?.mountFolderInPlace === 'function');
  await page.evaluate((root) => window.__test!.mountFolderInPlace(root), root);
  await page.waitForFunction((root) => window.__test?.getWorkspaceRootPaths().includes(root), root);
}

async function editAndSave(page: Page, path: string, expectedBases: string) {
  const { documentId } = await openSequenceDocument(page, path);
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await page
    .locator('[data-testid="sequence-viewer-container"] canvas')
    .first()
    .click({ position: { x: 100, y: 50 }, force: true });
  await page.evaluate((id) => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.__test!.getSequenceStore().dispatchEdit(id, { type: 'SET_CURSOR', position: 0 });
  }, documentId);
  await page.keyboard.type('N');
  await expect
    .poll(() =>
      page.evaluate((id) => window.__test!.getSequenceStore().dirtyPaths[id] === true, documentId)
    )
    .toBe(true);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
  await expect
    .poll(() =>
      page.evaluate((id) => window.__test!.getSequenceStore().dirtyPaths[id] === true, documentId)
    )
    .toBe(false);
  await expect
    .poll(() => parseGenBankFull(readFileSync(path, 'utf8')).sequence)
    .toBe(`N${expectedBases}`);
}

recoveryTest(
  'native enrollment and recovery preserve the full legacy project and newer blocked delivery; the prior application can open and Save the independent copy',
  async (
    {
      page,
      electronApp,
      workspace,
      userDataProfile,
      sidecarRuntime,
      relaunchElectron,
      recoveryLifecycle,
    },
    testInfo
  ) => {
    recoveryTest.setTimeout(180_000);
    const capturePath = captureRoot ? recoveryLifecycle.diagnosticsPath : undefined;
    let currentApp = electronApp;
    recoveryLifecycle.registerWriter(electronApp.process().pid);
    const errors: string[] = [];
    const observe = (window: Page) => window.on('pageerror', (error) => errors.push(error.message));
    observe(page);
    const profile = realpathSync(userDataProfile.path);
    const recoveryRoot = join(profile, 'scientific-recovery');
    const originalManifestFileCount = workspace.files.length;
    const capturedGitHead = sourceCapture
      ? (
          JSON.parse(readFileSync(join(sourceCapture, 'manifest.json'), 'utf8')) as {
            git: { head: string };
          }
        ).git.head
      : undefined;
    const expectCapturedHistory = (projectPath: string) => {
      if (!capturedGitHead) return;
      expect(
        execFileSync('git', ['-C', projectPath, 'cat-file', '-t', capturedGitHead], {
          encoding: 'utf8',
        }).trim()
      ).toBe('commit');
    };
    const inputStrains = workspace.files
      .filter((path) => path.endsWith('.entity.json'))
      .map(
        (path) =>
          JSON.parse(readFileSync(path, 'utf8')) as { kind?: string; id: string; name: string }
      )
      .filter((record) => record.kind === 'strain')
      .map(({ id, name }) => ({ id, name }));
    const originalSequence = readFileSync(workspace.gbFile, 'utf8');
    const originalBases = parseGenBankFull(originalSequence).sequence;
    console.log(
      '[scientific-recovery] copied project mounted; resolving its existing catalog identity'
    );
    if (sourceCapture) {
      await openSequenceDocument(page, workspace.gbFile);
      await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
    }
    await expect
      .poll(() =>
        page.evaluate(
          async (path) =>
            (
              await window.electronAPI.db.select<{ entity_id: string }>(
                "SELECT entity_id FROM catalog_entity_files WHERE path=? AND status='current'",
                [path]
              )
            )[0]?.entity_id ?? null,
          workspace.gbFile
        )
      )
      .not.toBeNull();
    await page.evaluate(
      (root) => window.__test!.waitForWorkspaceReconcileIdle(root),
      workspace.dir
    );
    const owner = await waitForScientificSequenceIdentity(page, workspace.dir, workspace.gbFile);
    const identity = parseWorkspaceIdentity(workspaceScopeKey(owner.repo_uuid, owner.id));
    const realPrimerPaths = workspace.files.filter((path) => path.endsWith('.primer.json'));
    const preferredPrimer = realPrimerPaths.find(
      (path) => path === join(workspace.dir, 'primers/C_DEL104_F.primer.json')
    );
    let primerPath = (
      preferredPrimer ? [preferredPrimer, ...realPrimerPaths] : realPrimerPaths
    ).find((path) => parsePrimerArtifact(readFileSync(path, 'utf8')).bindings.length === 0);
    if (sourceCapture && !primerPath)
      throw new Error('The real recovery source has no suitable unbound primer artifact.');
    if (!primerPath) {
      primerPath = join(workspace.dir, 'recovery-screening.primer.json');
      const artifact = await buildPrimerArtifact({
        id: 'recovery-screening-primer',
        catalogNumber: 'P000901',
        name: 'Recovery screening primer',
        sequence: originalBases.slice(100, 120),
        source: 'manual',
        workspaceRoot: workspace.dir,
        artifactPath: primerPath,
      });
      writeFileSync(primerPath, serializePrimerArtifact(artifact));
    }
    const originalPrimer = readFileSync(primerPath, 'utf8');
    const primer = parsePrimerArtifact(originalPrimer);
    const gitignorePath = join(workspace.dir, '.gitignore');
    const originalIgnoreRules = existsSync(gitignorePath)
      ? readFileSync(gitignorePath, 'utf8')
      : '';
    appendFileSync(
      gitignorePath,
      `${originalIgnoreRules && !originalIgnoreRules.endsWith('\n') ? '\n' : ''}ignored-recovery.bin\n`
    );
    writeFileSync(join(workspace.dir, 'ignored-recovery.bin'), Buffer.from([0, 255, 17, 128]));
    writeFileSync(
      join(workspace.dir, 'untracked-recovery.txt'),
      'Untracked laboratory review note.\n'
    );
    const list = () =>
      page.evaluate((input) => window.electronAPI.scientificObjects.list(input), {
        workspaceRoot: workspace.dir,
        request: { workspace: identity },
      });
    expect((await list()).head).toBeNull();
    console.log('[scientific-recovery] interrupting checkpoint copy in the owned process');
    const copyInterruptedPath = join(profile, 'recovery-copy-interrupted.json');
    await electronApp.evaluate((_, markerPath) => {
      const nodeFs = process.getBuiltinModule('fs');
      const fs = nodeFs.promises;
      const copy = fs.copyFile;
      fs.copyFile = (async (...args: Parameters<typeof fs.copyFile>) => {
        if (
          String(args[1]).includes('/scientific-recovery/') &&
          String(args[1]).includes('.pending/project/')
        ) {
          if (!nodeFs.existsSync(markerPath))
            nodeFs.writeFileSync(
              markerPath,
              JSON.stringify({ pid: process.pid, destination: String(args[1]) }),
              { flag: 'wx' }
            );
          await new Promise<void>(() => undefined);
        }
        return copy(...args);
      }) as typeof fs.copyFile;
      process.getBuiltinModule('module').syncBuiltinESMExports();
    }, copyInterruptedPath);
    let enrollmentSettled = false;
    let interruptionRequested = false;
    const interrupted = page
      .evaluate((input) => window.electronAPI.scientificObjects.submit(input), {
        workspaceRoot: workspace.dir,
        request: {
          workspace: identity,
          operationId: 'recovery-real-enrollment',
          expectedHead: null,
          source: {
            kind: 'documents' as const,
            entries: [
              {
                resourceId: owner.documentId,
                path: basename(workspace.gbFile),
                representation: { format: 'genbank-v1', text: originalSequence },
              },
              {
                resourceId: primer.id,
                path: primerPath.slice(workspace.dir.length + 1),
                representation: { format: 'primer-v2', text: originalPrimer },
              },
            ],
          },
        },
      })
      .then(
        () => {
          enrollmentSettled = true;
          return { outcome: 'accepted' as const };
        },
        (error: Error) => {
          enrollmentSettled = true;
          return {
            outcome: 'rejected' as const,
            interruptionRequested,
            message: error.message,
          };
        }
      );
    void interrupted.then((outcome) =>
      console.log('[scientific-recovery] interrupted enrollment outcome:', JSON.stringify(outcome))
    );

    await expect.poll(() => existsSync(copyInterruptedPath)).toBe(true);
    const copyInterrupted = JSON.parse(readFileSync(copyInterruptedPath, 'utf8'));
    expect(copyInterrupted.pid).toBe(electronApp.process().pid);
    expect(copyInterrupted.destination.startsWith(`${recoveryRoot}/`)).toBe(true);
    expect(copyInterrupted.destination).toContain('.pending/project/');

    const interruptedProcess = electronApp.process();
    await finishElectronBrowserTrace(electronApp, true);
    expect(enrollmentSettled).toBe(false);
    expect(interruptedProcess.kill('SIGKILL')).toBe(true);
    interruptionRequested = true;
    await expect.poll(() => interruptedProcess.signalCode).toBe('SIGKILL');
    expect(await interrupted).toMatchObject({
      outcome: 'rejected',
      interruptionRequested: true,
    });
    await stopFixtureOwnedSidecar(sidecarRuntime);
    expect(readdirSync(recoveryRoot).some((name) => name.endsWith('.pending'))).toBe(true);
    expect(readdirSync(recoveryRoot).filter((name) => /^[0-9a-f-]{36}$/u.test(name))).toEqual([]);
    currentApp = await relaunchElectron(undefined, 'app');
    recoveryLifecycle.registerWriter(currentApp.process().pid);
    page = await currentApp.firstWindow();
    observe(page);

    await mount(page, workspace.dir);
    await page.evaluate(
      (root) => window.__test!.waitForWorkspaceReconcileIdle(root),
      workspace.dir
    );
    expect((await list()).head).toBeNull();
    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(originalSequence);
    expect(readFileSync(primerPath, 'utf8')).toBe(originalPrimer);
    console.log(
      '[scientific-recovery] restart retained an unenrolled original; retrying enrollment'
    );
    const enrolled = await page.evaluate(
      (input) => window.electronAPI.scientificObjects.submit(input),
      {
        workspaceRoot: workspace.dir,
        request: {
          workspace: identity,
          operationId: 'recovery-real-enrollment',
          expectedHead: null,
          source: {
            kind: 'documents' as const,
            entries: [
              {
                resourceId: owner.documentId,
                path: basename(workspace.gbFile),
                representation: { format: 'genbank-v1', text: originalSequence },
              },
              {
                resourceId: primer.id,
                path: primerPath.slice(workspace.dir.length + 1),
                representation: { format: 'primer-v2', text: originalPrimer },
              },
            ],
          },
        },
      }
    );
    expect(enrolled).toMatchObject({
      receipt: { outcome: 'changed' },
      delivery: { kind: 'complete' },
    });
    const baselineName = readdirSync(recoveryRoot).find((name) => /^[0-9a-f-]{36}$/u.test(name));
    if (!baselineName) throw new Error('First enrollment published no recovery checkpoint.');
    const baseline = join(recoveryRoot, baselineName);
    expectCapturedHistory(join(baseline, 'project'));
    const manifest = JSON.parse(readFileSync(join(baseline, 'manifest.json'), 'utf8'));
    expect(manifest).toMatchObject({
      kind: 'pre-enrollment',
      acceptedHead: null,
      workspaceId: owner.id,
    });
    expect(readFileSync(join(baseline, 'project', basename(workspace.gbFile)), 'utf8')).toBe(
      originalSequence
    );
    expect(readFileSync(join(baseline, 'project', 'ignored-recovery.bin'))).toEqual(
      Buffer.from([0, 255, 17, 128])
    );
    if (sourceCapture)
      expect(
        manifest.files.filter((file: { kind: string }) => file.kind === 'file').length
      ).toBeGreaterThan(originalManifestFileCount);

    page = await relaunchElectron();
    observe(page);
    console.log('[scientific-recovery] checkpoint verified; saving a new accepted sequence edit');
    await editAndSave(page, workspace.gbFile, originalBases);
    const saved = await list();
    const acceptedPrimer = saved.entries.find((entry) => entry.resourceId === primer.id);
    if (!acceptedPrimer) throw new Error('The enrolled primer has no accepted revision.');
    const revised = await revisePrimerArtifactContent(primer, {
      name: `${primer.name} reviewed`,
      sequence: primer.sequence.bases,
    });
    const revisedText = serializePrimerArtifact(revised);
    const workingEdit = 'Unsubmitted external primer working edit; keep these exact bytes.\n';
    writeFileSync(primerPath, workingEdit);
    const blocked = await page.evaluate(
      (input) => window.electronAPI.scientificObjects.submit(input),
      {
        workspaceRoot: workspace.dir,
        request: {
          workspace: identity,
          operationId: 'recovery-blocked-primer-edit',
          expectedHead: saved.head,
          source: {
            kind: 'native-artifact' as const,
            expectedRevisionId: acceptedPrimer.revisionId,
            entry: {
              resourceId: primer.id,
              path: primerPath.slice(workspace.dir.length + 1),
              representation: { format: 'primer-v2', text: revisedText },
            },
          },
        },
      }
    );
    expect(blocked).toMatchObject({
      receipt: { outcome: 'changed' },
      delivery: { kind: 'blocked' },
    });
    const accepted = await list();
    page = await relaunchElectron();
    observe(page);
    expect((await list()).head).toBe(accepted.head);
    expect(readFileSync(primerPath, 'utf8')).toBe(workingEdit);

    console.log(
      '[scientific-recovery] newer accepted primer edit is blocked; invoking the actual recovery menu'
    );
    currentApp = await relaunchElectron(undefined, 'app');
    recoveryLifecycle.registerWriter(currentApp.process().pid);
    page = await currentApp.firstWindow();
    observe(page);
    const recoveryMenuPid = currentApp.process().pid;
    const recoveryDialogPath = join(profile, `recovery-dialog-${recoveryMenuPid}.json`);
    expect(existsSync(recoveryDialogPath)).toBe(false);
    await expect
      .poll(() =>
        currentApp.evaluate(({ Menu }) =>
          Boolean(
            Menu.getApplicationMenu()?.getMenuItemById('dnaforge-scientific-storage-recovery')
          )
        )
      )
      .toBe(true);
    await currentApp.evaluate(
      ({ Menu, dialog }, input) => {
        const fs = process.getBuiltinModule('fs');
        const state = globalThis as unknown as {
          recoveryMessages: { message: string; detail: string }[];
          restoreRecoveryDialogs: () => void;
        };
        state.recoveryMessages = [];
        const message = dialog.showMessageBox,
          open = dialog.showOpenDialog;
        state.restoreRecoveryDialogs = () => {
          dialog.showMessageBox = message;
          dialog.showOpenDialog = open;
        };
        dialog.showMessageBox = (async (...args: unknown[]) => {
          const options = args.at(-1) as { message: string; detail: string; buttons: string[] };
          state.recoveryMessages.push({ message: options.message, detail: options.detail });
          if (
            [
              'The separate recovery copy is ready.',
              'Recovery copy was not created.',
              'The recovery copy was created, but could not be shown.',
            ].includes(options.message)
          ) {
            const pendingAcknowledgementPath = `${input.acknowledgementPath}.pending`;
            fs.writeFileSync(
              pendingAcknowledgementPath,
              JSON.stringify({ pid: process.pid, messages: state.recoveryMessages }),
              { flag: 'wx' }
            );
            fs.renameSync(pendingAcknowledgementPath, input.acknowledgementPath);
            state.restoreRecoveryDialogs();
          }
          return {
            response: options.buttons[0] === 'Reveal Recovery Copy' ? 1 : 0,
            checkboxChecked: false,
          };
        }) as typeof dialog.showMessageBox;
        dialog.showOpenDialog = (async () => ({
          canceled: false,
          filePaths: [input.root],
        })) as typeof dialog.showOpenDialog;
        const item = Menu.getApplicationMenu()?.getMenuItemById(
          'dnaforge-scientific-storage-recovery'
        );
        if (!item)
          throw new Error('Scientific Storage Recovery is missing from the native File menu.');
        item.click(undefined, undefined, undefined);
      },
      { root: workspace.dir, acknowledgementPath: recoveryDialogPath }
    );

    await expect
      .poll(
        () => {
          const actor = currentApp.process();
          if (actor.exitCode !== null || actor.signalCode !== null)
            throw new Error(`Recovery menu actor ${recoveryMenuPid} exited before completion.`);
          return existsSync(recoveryDialogPath);
        },
        { timeout: 60_000 }
      )
      .toBe(true);
    const completion = JSON.parse(readFileSync(recoveryDialogPath, 'utf8')) as {
      pid: number;
      messages: { message: string; detail: string }[];
    };
    expect(completion.pid).toBe(recoveryMenuPid);
    const messages = completion.messages;
    recoveryLifecycle.writeDiagnostic('recovery-dialogs.json', messages);
    expect(
      messages.some((item) => item.message === 'The separate recovery copy is ready.'),
      JSON.stringify(messages)
    ).toBe(true);
    expect(
      messages.some((item) => item.message === 'Recovery copy was not created.'),
      JSON.stringify(messages)
    ).toBe(false);
    expect((await list()).head).toBe(accepted.head);
    const legacyName = readdirSync(recoveryRoot).find((name) =>
      /^legacy-[0-9a-f-]{36}$/u.test(name)
    );
    if (!legacyName) throw new Error('Native recovery published no independent legacy copy.');
    const legacy = JSON.parse(
      readFileSync(join(recoveryRoot, legacyName, 'recovery.json'), 'utf8')
    );
    expect(legacy.sourceCheckpointId).toBe(baselineName);
    expectCapturedHistory(legacy.projectPath);
    expect(readFileSync(join(legacy.projectPath, basename(workspace.gbFile)), 'utf8')).toBe(
      originalSequence
    );
    expect(
      readFileSync(join(legacy.projectPath, primerPath.slice(workspace.dir.length + 1)), 'utf8')
    ).toBe(originalPrimer);
    const preserved = join(recoveryRoot, legacy.preservedCurrentCheckpointId);
    expect(
      readFileSync(join(preserved, 'project', primerPath.slice(workspace.dir.length + 1)), 'utf8')
    ).toBe(workingEdit);
    const archivedDb = openReadonlyFileTestDb(join(preserved, 'database.db'));
    try {
      expect(
        archivedDb
          .prepare('SELECT head FROM scientific_revision_refs WHERE workspace_id=?')
          .get(owner.id)
      ).toEqual({ head: accepted.head });
      expect(
        archivedDb
          .prepare(
            "SELECT count(*) AS count FROM scientific_materialization_jobs WHERE workspace_id=? AND status!='succeeded'"
          )
          .get(owner.id)
      ).toEqual({ count: 1 });
      expect(
        archivedDb
          .prepare('SELECT count(*) AS count FROM scientific_revision_blobs WHERE bytes=?')
          .get(Buffer.from(revisedText))
      ).toEqual({ count: 1 });
    } finally {
      archivedDb.close();
    }
    const legacyStrains: { id: string; name: string }[] = [];
    const oldDb = openReadonlyFileTestDb(join(legacy.profilePath, 'dnaforge.db'));
    try {
      expect(oldDb.pragma('user_version', { simple: true })).toBe(41);
      expect(
        oldDb
          .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'scientific_%'")
          .all()
      ).toEqual([]);
      expect(oldDb.prepare('SELECT path FROM workspaces WHERE id=?').get(owner.id)).toEqual({
        path: legacy.projectPath,
      });
      expect(oldDb.prepare('SELECT count(*) AS count FROM workspace_sync_bindings').get()).toEqual({
        count: 0,
      });
      for (const strain of inputStrains) {
        const reconstructed = readLimsStrainProjectionInReadonlyDb(oldDb, owner.id, strain.id);
        expect(reconstructed).toEqual(strain);
        legacyStrains.push(strain);
      }
    } finally {
      oldDb.close();
    }
    if (capturePath) await page.screenshot({ path: join(capturePath, 'recovery-created.png') });

    console.log('[scientific-recovery] legacy copy and preserved current archive verified');
    let priorBuild: string | undefined;
    if (legacyMain) {
      expect(existsSync(legacyMain)).toBe(true);
      const oldRoot = join(dirname(legacyMain), '../../../..');
      priorBuild = execFileSync('git', ['-C', oldRoot, 'rev-parse', 'HEAD'], {
        encoding: 'utf8',
      }).trim();
      expect(priorBuild).toBe('7de9341ec1f23ae12c37e6fe6490e113f8026ca4');
      await closeAndVerifyExited(currentApp);
      await stopFixtureOwnedSidecar(sidecarRuntime);
      const oldEnvPath = join(dirname(legacyMain), '.env.local');
      expect(existsSync(oldEnvPath)).toBe(false);
      let oldApp: ElectronApplication | undefined;
      let oldEnvCreated = false;
      try {
        writeFileSync(oldEnvPath, `API_PORT=${sidecarRuntime.apiPort}\n`, { flag: 'wx' });
        recoveryLifecycle.registerTemporaryFile(oldEnvPath);
        oldEnvCreated = true;
        oldApp = await launchFixtureElectron(legacy.profilePath, {
          args: [
            legacyMain,
            `--workspace=${legacy.projectPath}`,
            `--user-data-dir=${legacy.profilePath}`,
            '--e2e',
            `--e2e-owned-sidecar-port=${sidecarRuntime.apiPort}`,
          ],
          env: {
            ...launchEnv(legacy.profilePath, sidecarRuntime),
            NODE_ENV: 'test',
            WAYPOINT_TEST: '1',
            DNAFORGE_BACKGROUND_WINDOW: '1',
          },
        });
        recoveryLifecycle.registerWriter(oldApp.process().pid);
        registerElectronBootDiagnostics(oldApp, legacy.profilePath);
        const oldPage = await oldApp.firstWindow();
        observe(oldPage);
        await mount(oldPage, legacy.projectPath);
        await oldPage.evaluate(
          (root) => window.__test!.waitForWorkspaceReconcileIdle(root),
          legacy.projectPath
        );
        for (const legacyStrain of legacyStrains) {
          expect(
            await oldPage.evaluate(
              (id) => window.electronAPI.lims.queryEntities({ id }),
              legacyStrain.id
            )
          ).toEqual([expect.objectContaining(legacyStrain)]);
        }
        console.log(
          '[scientific-recovery] prior schema-41 application mounted the recovery copy; testing Save'
        );
        await editAndSave(
          oldPage,
          join(legacy.projectPath, basename(workspace.gbFile)),
          originalBases
        );
        const rows = await oldPage.evaluate(() =>
          window.electronAPI.db.select<{ user_version: number }>('PRAGMA user_version')
        );
        expect(rows).toEqual([{ user_version: 41 }]);
        if (capturePath)
          await oldPage.screenshot({ path: join(capturePath, 'prior-application-save.png') });
        execFileSync('git', ['-C', legacy.projectPath, 'fsck', '--no-dangling'], { stdio: 'pipe' });
      } finally {
        if (oldApp) await closeAndVerifyExited(oldApp);

        await stopE2eOwnedElectronProcesses(legacyMain, sidecarRuntime.apiPort);
        await stopFixtureOwnedSidecar(sidecarRuntime);

        if (oldEnvCreated) recoveryLifecycle.removeTemporaryFile(oldEnvPath);
      }
    } else {
      testInfo.annotations.push({
        type: 'unqualified',
        description:
          'Prior application open/Save requires DNAFORGE_SCIENTIFIC_LEGACY_MAIN; recovery and preservation still run.',
      });
    }
    currentApp = await relaunchElectron(undefined, 'app');
    recoveryLifecycle.registerWriter(currentApp.process().pid);
    page = await currentApp.firstWindow();
    observe(page);
    expect((await list()).head).toBe(accepted.head);
    expect(readFileSync(primerPath, 'utf8')).toBe(workingEdit);
    expect(parseGenBankFull(readFileSync(workspace.gbFile, 'utf8')).sequence).toBe(
      `N${originalBases}`
    );
    expect(readFileSync(join(baseline, 'project', basename(workspace.gbFile)), 'utf8')).toBe(
      originalSequence
    );
    expect(errors).toEqual([]);
    recoveryLifecycle.writeDiagnostic('journey.json', {
      status: 'passed',
      sourceCapture,
      priorBuild,
      workspace: workspace.dir,
      profile,
      legacy,
      acceptedHead: accepted.head,
      baselineFiles: manifest.files.length,
      messages,
    });
  }
);
