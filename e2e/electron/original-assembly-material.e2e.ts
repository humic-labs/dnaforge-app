// @electron-lane linux
import { readFileSync, readdirSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { CommandSystemDebugState } from '../../apps/desktop/src/commands/types';
import {
  test,
  expect,
  closeAndVerifyExited,
  fileTreeItemByName,
  openSequenceDocument,
} from './electron-fixtures';
import { e2eSessionHeaders } from './fixtures/session-token';
import { waitForSidecar } from './helpers/accepted-assembly-mcp';
import {
  checkOriginalAssembly,
  ORIGINAL_ASSEMBLY,
  type OriginalAssemblyObservations,
} from './helpers/original-assembly-acceptance';

const identity = 'e2e3282-original-material-native';
const capabilities =
  'read-workspace,read-sequences,edit-assembly,create-entity,modify-tabs,write-workspace';
const previousIdentity = process.env.DNAFORGE_MCP_AGENT_IDENTITY;
const previousCapabilities = process.env.DNAFORGE_MCP_GRANT_CAPABILITIES;
test.beforeAll(() => {
  process.env.DNAFORGE_MCP_AGENT_IDENTITY = identity;
  process.env.DNAFORGE_MCP_GRANT_CAPABILITIES = capabilities;
});
test.afterAll(() => {
  if (previousIdentity === undefined) delete process.env.DNAFORGE_MCP_AGENT_IDENTITY;
  else process.env.DNAFORGE_MCP_AGENT_IDENTITY = previousIdentity;
  if (previousCapabilities === undefined) delete process.env.DNAFORGE_MCP_GRANT_CAPABILITIES;
  else process.env.DNAFORGE_MCP_GRANT_CAPABILITIES = previousCapabilities;
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function designFiles(root: string): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === '.git' || entry.isSymbolicLink()) return [];
    const path = join(root, entry.name);
    return entry.isDirectory() ? designFiles(path) : path.endsWith('.wpdesign.json') ? [path] : [];
  });
}

test('original public Gibson material survives explicit Save and a normal distinct-process cold reopen', async ({
  page,
  electronApp,
  userDataProfile,
  relaunchElectron,
}, testInfo) => {
  test.setTimeout(180_000);
  const observed: OriginalAssemblyObservations = {};
  const commands: Array<{ name: string; input: Record<string, unknown>; output: unknown }> = [];
  const evidence: Record<string, unknown> = {
    execution: 'built-in commands; no Hosted/model turn',
  };
  let report: ReturnType<typeof checkOriginalAssembly> | undefined;
  try {
    evidence.runtimeBefore = await electronApp.evaluate(({ app }) => ({
      pid: process.pid,
      userData: app.getPath('userData'),
      executable: process.execPath,
      version: app.getVersion(),
      isPackaged: app.isPackaged,
    }));
    evidence.accountBefore = await page.evaluate(() => window.electronAPI.auth.getActiveSession());
    const project = await page.evaluate(() =>
      window.electronAPI.workspace.createEmptyWorkspace({
        name: 'Original Assembly material native',
      })
    );
    observed.workspaceRoot = project.rootPath;
    evidence.project = project;
    await page.evaluate(async (root) => {
      const bridge = (
        window as unknown as {
          __test: {
            openProjectSourceForTest(
              source: { kind: 'local-folder'; path: string },
              options: { inPlace: boolean; replaceCurrent: boolean; telemetrySource: string }
            ): Promise<unknown>;
            getWorkspaceRootPaths(): string[];
          };
        }
      ).__test;
      await bridge.openProjectSourceForTest(
        { kind: 'local-folder', path: root },
        { inPlace: true, replaceCurrent: true, telemetrySource: 'e2e' }
      );
      const roots = bridge.getWorkspaceRootPaths();
      if (roots.length !== 1 || roots[0] !== root)
        throw new Error('The fresh project is not the sole mounted root.');
    }, project.rootPath);
    observed.sourceFiles = {};
    for (const file of ['pEGFP-N1.gb', 'pACYC177.gb'] as const) {
      const sourcePath = resolve(
        __dirname,
        '../../test-fixtures/demo-workspace/assembly-demo/plasmids',
        file
      );
      const imported = await page.evaluate(
        (input) => window.electronAPI.workspace.importFile(input),
        {
          targetRoot: project.rootPath,
          sourcePath,
          expectedSourceSha256: ORIGINAL_ASSEMBLY.files[file],
        }
      );
      expect(imported.skipped).not.toBe(true);
      expect(imported.packageProductPaths).toHaveLength(1);
      const opened = await openSequenceDocument(page, imported.packageProductPaths![0]);
      observed.sourceFiles[file] = {
        bytes: readFileSync(sourcePath),
        documentId: opened.documentId,
      };
    }
    expect(designFiles(project.rootPath)).toEqual([]);
    const apiUrl = await page.evaluate(() => window.electronAPI.config.getApiUrl());
    await waitForSidecar(apiUrl);
    const command = async (name: string, input: Record<string, unknown>) => {
      const headers = {
        ...e2eSessionHeaders(),
        'Content-Type': 'application/json',
        'X-DNAForge-Agent-Identity': identity,
        'X-DNAForge-Agent-Capabilities': capabilities,
      };
      const response = await fetch(`${apiUrl.replace(/\/+$/, '')}/mcp/call`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ name, arguments: input }),
      });
      let body: unknown = await response.json();
      commands.push({ name, input, output: body });
      if (response.status === 202) {
        if (!isRecord(body) || typeof body.jobId !== 'string' || !body.jobId)
          throw new Error(`Original material command has no owned job: ${JSON.stringify(body)}`);
        expect(body).toMatchObject({ ok: true, toolName: name });
        expect(body.status).toMatch(/^(queued|running)$/);
        const jobId = body.jobId;
        await expect
          .poll(async () => {
            const status = await fetch(
              `${apiUrl.replace(/\/+$/, '')}/mcp/jobs/${encodeURIComponent(jobId)}`,
              { headers }
            );
            const snapshot: unknown = await status.json();
            commands.push({ name: `${name}:status`, input: { jobId }, output: snapshot });
            expect(status.status, JSON.stringify(snapshot)).toBe(200);
            expect(snapshot).toMatchObject({ ok: true, jobId, toolName: name });
            if (!isRecord(snapshot)) throw new Error('The owned job snapshot is unavailable.');
            body = snapshot;
            return snapshot.status;
          })
          .toMatch(/^(completed|failed|canceled)$/);
      } else {
        expect(response.status, JSON.stringify(body)).toBe(200);
      }
      if (
        !isRecord(body) ||
        body.ok !== true ||
        body.status !== 'completed' ||
        !isRecord(body.result) ||
        body.result.ok !== true ||
        !isRecord(body.result.result)
      )
        throw new Error(`Original material command failed: ${name}: ${JSON.stringify(body)}`);
      return body.result.result;
    };
    const created = await command('create_design', {
      name: ORIGINAL_ASSEMBLY.name,
      assemblyMethod: 'gibson',
      destinationProject: project.displayName,
      open: true,
    });
    if (typeof created.designId !== 'string')
      throw new Error('The product did not return its design identity.');
    const designId = created.designId;
    for (const part of ORIGINAL_ASSEMBLY.parts) {
      await command('add_design_region', {
        designId,
        documentId: observed.sourceFiles[part.file]?.documentId,
        start: part.start + 1,
        end: part.end,
      });
    }
    const beforeDraft = await command('get_design', { designId });
    evidence.beforeDraft = beforeDraft;
    if (
      !isRecord(beforeDraft.tmResolution) ||
      !isRecord(beforeDraft.tmResolution.model) ||
      beforeDraft.tmResolution.model.kind !== 'local'
    )
      throw new Error('The original material run requires the actual local Tm model.');
    const drafted = await command('draft_design_assembly', {
      designId,
      expectedVersion: beforeDraft.version,
    });
    evidence.drafted = drafted;
    expect(drafted.drafted, JSON.stringify(drafted)).toBe(true);
    evidence.designBeforeSave = await command('get_design', { designId });
    await page.getByRole('tab', { name: ORIGINAL_ASSEMBLY.name }).click();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const canvas = window.__test!.getCanvasStore();
          const panel = canvas.panels[canvas.focusedPanelId];
          return panel?.tabs.find((tab) => tab.id === panel.activeTabId)?.entityId;
        })
      )
      .toBe(designId);
    evidence.beforeSaveFocus = await page.evaluate(() => {
      const debug: unknown = Reflect.get(window, '__waypointCommandDebug');
      return {
        command: typeof debug === 'function' ? debug() : null,
        canvas: window.__test!.getCanvasStore().panels,
        focusedPanelId: window.__test!.getCanvasStore().focusedPanelId,
        activeElement: document.activeElement?.outerHTML,
        documentHasFocus: document.hasFocus(),
      };
    });
    const save = await page.evaluate((id) => {
      const canvas = window.__test!.getCanvasStore();
      const panel = canvas.panels[canvas.focusedPanelId];
      const tab = panel?.tabs.find((candidate) => candidate.id === panel.activeTabId);
      const getDebug = Reflect.get(window, '__waypointCommandDebug') as
        | (() => CommandSystemDebugState)
        | undefined;
      if (tab?.type !== 'design' || tab.entityId !== id || !getDebug)
        throw new Error('The actual design tab and Save command observation are unavailable.');
      return {
        designId: id,
        tabId: tab.id,
        version: window.__test!.getDesignStore().designs[id].version,
        keyboardEventCount: getDebug().keyboardEventCount ?? 0,
      };
    }, designId);
    await page.keyboard.press(`${process.platform === 'darwin' ? 'Meta' : 'Control'}+s`);
    await expect
      .poll(async () => {
        const completion = await page.evaluate((before) => {
          const getDebug = Reflect.get(window, '__waypointCommandDebug') as
            | (() => CommandSystemDebugState)
            | undefined;
          const debug = getDebug?.();
          const canvas = window.__test!.getCanvasStore();
          const panel = canvas.panels[canvas.focusedPanelId];
          const tab = panel?.tabs.find((candidate) => candidate.id === panel.activeTabId);
          const record = JSON.parse(
            localStorage.getItem(`waypoint-design-recovery-v1:${before.designId}`) ?? 'null'
          );
          return {
            command: debug?.lastCommand,
            keyboardObserved: (debug?.keyboardEventCount ?? 0) > before.keyboardEventCount,
            keyboardTarget: debug?.lastKeyboardEvent?.target,
            matchedCommand: debug?.lastKeyboardEvent?.matchedCommand,
            designId: tab?.entityId,
            tabId: tab?.id,
            mirrorPending: window.__test!.hasPendingDesignArtifactMirror(before.designId),
            publication: record && {
              designId: record.design?.id,
              version: record.design?.version,
              status: record.status,
              pending: record.pending,
              retired: record.retired === true,
              durable: record.durable,
              revisionMatchesBase: record.revision === record.base,
            },
          };
        }, save);
        evidence.explicitSave = completion;
        return completion;
      })
      .toEqual({
        command: { command: 'file.save', handled: true, blocked: false, scope: 'app.global' },
        keyboardObserved: true,
        keyboardTarget: `tab-${save.tabId}`,
        matchedCommand: 'file.save',
        designId,
        tabId: save.tabId,
        mirrorPending: false,
        publication: {
          designId,
          version: save.version,
          status: 'saved',
          pending: false,
          retired: false,
          durable: true,
          revisionMatchesBase: true,
        },
      });
    await expect
      .poll(() =>
        page.evaluate((id) => window.__test!.hasPendingDesignArtifactMirror(id), designId)
      )
      .toBe(false);
    const artifacts = designFiles(project.rootPath).filter(
      (path) => JSON.parse(readFileSync(path, 'utf8')).id === designId
    );
    expect(artifacts).toHaveLength(1);
    const artifactPath = artifacts[0];
    observed.saved = {
      path: artifactPath,
      content: readFileSync(artifactPath, 'utf8'),
      readAt: Date.now(),
    };
    await testInfo.attach('original-material-before-cold', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    const child = electronApp.process();
    if (!child.pid) throw new Error('The actual original main PID is unavailable.');
    const beforePid = child.pid;
    const closed = new Promise<{
      exitCode: number | null;
      signal: NodeJS.Signals | null;
      exitedAt: number;
    }>((resolve) => {
      child.once('close', (exitCode, signal) =>
        resolve({ exitCode, signal, exitedAt: Date.now() })
      );
    });
    await closeAndVerifyExited(electronApp);
    const exited = await closed;
    evidence.normalExit = exited;
    expect(exited).toMatchObject({ exitCode: 0, signal: null });
    const coldApp = await relaunchElectron(project.rootPath, 'app');
    const coldPage = await coldApp.firstWindow();
    await coldPage.waitForLoadState('domcontentloaded');
    await expect(coldPage.getByTestId('files-button')).toBeVisible();
    await coldPage.waitForFunction(() => typeof window.__test?.getDesignStore === 'function');
    const cold = await coldApp.evaluate(({ app }) => ({
      pid: process.pid,
      startedAt: Date.now() - process.uptime() * 1000,
      userData: app.getPath('userData'),
      executable: process.execPath,
      version: app.getVersion(),
      isPackaged: app.isPackaged,
    }));
    expect(cold.userData).toBe(userDataProfile.path);
    expect(cold.pid).not.toBe(beforePid);
    evidence.runtimeAfter = cold;
    observed.processes = { beforePid, afterPid: cold.pid, ...exited, startedAt: cold.startedAt };
    await fileTreeItemByName(coldPage, basename(artifactPath)).dblclick();
    await expect
      .poll(() =>
        coldPage.evaluate((id) => window.__test!.getDesignStore().designs[id]?.id, designId)
      )
      .toBe(designId);
    observed.reopenedDesign = await coldPage.evaluate(
      (id) => window.__test!.getDesignStore().designs[id],
      designId
    );
    await expect
      .poll(() =>
        coldPage.evaluate(() => {
          const genome: unknown = Reflect.get(window, '__webglGenome');
          return genome && typeof genome === 'object' && 'name' in genome ? genome.name : undefined;
        })
      )
      .toBe(ORIGINAL_ASSEMBLY.name);
    observed.renderedProduct = await coldPage.evaluate(() => {
      const genome: unknown = Reflect.get(window, '__webglGenome');
      return genome &&
        typeof genome === 'object' &&
        'sequence' in genome &&
        typeof genome.sequence === 'string'
        ? genome.sequence
        : undefined;
    });
    observed.reopened = {
      path: artifactPath,
      content: readFileSync(artifactPath, 'utf8'),
      readAt: Date.now(),
    };
    evidence.accountAfter = await coldPage.evaluate(() =>
      window.electronAPI.auth.getActiveSession()
    );
    await testInfo.attach('original-material-after-cold', {
      body: await coldPage.screenshot(),
      contentType: 'image/png',
    });
    report = checkOriginalAssembly(observed);
    const materialCriteria = [
      'ready-circular-Gibson',
      'three-regions',
      'core-bases',
      'no-extra-material',
      'no-validation-errors',
      'three-homologies',
      'homology-material',
      'six-primer-oligos',
    ];
    for (const label of ['saved', 'reopened-file', 'cold-store']) {
      for (const criterion of [
        ...materialCriteria,
        ...[1, 2, 3].flatMap((index) => [
          `part-${index}`,
          `source-${index}`,
          `junction-${index - 1}`,
        ]),
      ])
        expect(report.recordedJourney.checks).toContainEqual({
          criterion: `${label}:${criterion}`,
          status: 'PASS',
        });
    }
    for (const criterion of [
      'saved:artifact-schema',
      'reopened-file:artifact-schema',
      'cold-store-matches-saved-science',
      'actual-rendered-product',
      'actual-file-in-project',
      'same-file-bytes-after-cold-reopen',
      'normal-exit-and-cold-process',
    ])
      expect(report.recordedJourney.checks).toContainEqual({ criterion, status: 'PASS' });
    expect(report.recordedJourney.status).toBe('INCOMPLETE');
    expect(report.recordedJourney.checks).toContainEqual({
      criterion: 'one-completed-Hosted-turn',
      status: 'INCOMPLETE',
    });
    expect(report.parentComplete).toBe(false);
    expect(report.ordinaryUserGate).toBe('OPEN');
    expect(report.releaseGate).toBe('OPEN');
  } finally {
    if (!page.isClosed()) {
      evidence.saveAtFinally = await page.evaluate(() => {
        const debug: unknown = Reflect.get(window, '__waypointCommandDebug');
        return {
          command: typeof debug === 'function' ? debug() : null,
          activeElement: document.activeElement?.outerHTML,
          documentHasFocus: document.hasFocus(),
        };
      });
    }
    report ??= checkOriginalAssembly(observed);
    await testInfo.attach('original-material-native-observations', {
      body: JSON.stringify({ observed, evidence, commands, report }, null, 2),
      contentType: 'application/json',
    });
  }
});
