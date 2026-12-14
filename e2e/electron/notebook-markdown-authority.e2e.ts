// @electron-lane linux
import {
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';

import type { JSONContent, TiptapEditorHTMLElement } from '@tiptap/core';
import type { ElectronApplication, Page } from '@playwright/test';

import { serializeNotebookMarkdown } from '../../apps/desktop/src/db/notebook-markdown-codec';
import {
  buildNotebookPackageMetadata,
  serializeNotebookPackageMetadata,
} from '../../apps/desktop/src/db/notebook-package';

import {
  createNativeWorkflowProject,
  expect,
  nativeWorkflowPrivacy,
  nativeWorkflowResult,
  test as base,
  workflowConsent,
  workflowRows,
  type WorkflowCollector,
} from './helpers/native-workflow-telemetry';
import type { WorkflowOutcomeKind } from '../../apps/desktop/src/shared/scientific-workflow-vocab';
import { userMessage } from '../../packages/core/user-messages/src/index';
import { createTestWorkspace } from './fixtures/git-workspace';
import { ELECTRON_APPLICATION_ROOT } from './helpers/electron-application-paths';
import { openVerifiedFileTreeDocument } from './helpers/file-tree-document';

const FIXTURE_ROOT = join(
  __dirname,
  '../../apps/desktop/src/db/__fixtures__/notebook-packages/v1-rich-notebook'
);
const PACKAGE_NAME = 'v1-rich-notebook';
const LEGACY_METADATA = readFileSync(join(FIXTURE_ROOT, '.forge', 'notebook.json'), 'utf8');
const EXTENSIBLE_PACKAGE_NAME = 'extensible-notebook';
const EXTENSIBLE_TITLE = 'Extensible notebook';
const FUTURE_FORMAT_PACKAGE_NAME = 'future-format-notebook';
const FUTURE_FORMAT_TITLE = 'Future format notebook';
const RAW_MARKDOWN_SOURCE = ':::future-chart\nseries: [1, 2, 3]\n:::\n';
const UNSUPPORTED_CONTENT = userMessage('document.unsupportedContent');
const UNSUPPORTED_CONTENT_DETAIL = userMessage('document.unsupportedContentDetail');

async function reconcileWorkspaceAndWait(page: Page, workspaceRoot: string): Promise<void> {
  await page.evaluate((root) => {
    return new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        window.removeEventListener('waypoint:workspace-reconciled', onReconciled);
        window.clearTimeout(timeout);
      };
      const onReconciled = (event: Event) => {
        if ((event as CustomEvent).detail?.workspaceRoot !== root) return;
        cleanup();
        resolve();
      };
      const timeout = window.setTimeout(() => {
        cleanup();
        reject(new Error(`Workspace reconcile did not complete for ${root}`));
      }, 30_000);
      window.addEventListener('waypoint:workspace-reconciled', onReconciled);
      window.dispatchEvent(
        new CustomEvent('waypoint:workspace-files-changed', {
          detail: { workspaceRoot: root },
        })
      );
    });
  }, workspaceRoot);
}

const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'notebook-markdown-authority' });
    cpSync(FIXTURE_ROOT, join(workspace.dir, PACKAGE_NAME), { recursive: true });
    workspace.git('add .');
    workspace.git('commit -m "legacy rich notebook fixture"');
    await use(workspace);
    workspace.cleanup();
  },
});

const futureVersionTest = base.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'notebook-future-content-version' });
    const packageRoot = join(workspace.dir, PACKAGE_NAME);
    cpSync(FIXTURE_ROOT, packageRoot, { recursive: true });
    const metadataPath = join(packageRoot, '.forge', 'notebook.json');
    const metadata = JSON.parse(readFileSync(metadataPath, 'utf8')) as {
      content: {
        content: Array<{
          type: string;
          attrs?: {
            type?: string;
            version?: number;
            data?: Record<string, unknown>;
          };
        }>;
      };
    };
    const table = metadata.content.content.find(
      (node) => node.type === 'embed' && node.attrs?.type === 'table'
    );
    if (!table?.attrs?.data) throw new Error('Legacy notebook fixture table is missing');
    table.attrs.version = 2;
    table.attrs.data = {
      ...table.attrs.data,
      name: 'Future table payload',
      futureOnlySetting: 'preserved',
    };
    writeFileSync(metadataPath, `${JSON.stringify(metadata, null, 2)}\n`, 'utf8');
    workspace.git('add .');
    workspace.git('commit -m "future notebook content fixture"');
    await use(workspace);
    workspace.cleanup();
  },
});

function writeV2NotebookPackage(input: {
  workspaceRoot: string;
  packageName: string;
  id: string;
  title: string;
  content: JSONContent;
  formatVersion?: number;
}): {
  packageRoot: string;
  markdownPath: string;
  metadataPath: string;
  payloadPaths: string[];
} {
  const packageRoot = join(input.workspaceRoot, input.packageName);
  const markdownFileName = `${input.packageName}.md`;
  const markdownPath = join(packageRoot, markdownFileName);
  const metadataPath = join(packageRoot, '.forge', 'notebook.json');
  const serialized = serializeNotebookMarkdown({
    identity: { id: input.id, title: input.title, formatVersion: 2 },
    content: input.content,
  });
  const metadata = buildNotebookPackageMetadata({
    id: input.id,
    title: input.title,
    markdownFileName,
  });
  const metadataBytes =
    input.formatVersion === undefined
      ? serializeNotebookPackageMetadata(metadata)
      : `${JSON.stringify({ ...metadata, formatVersion: input.formatVersion }, null, 2)}\n`;

  mkdirSync(dirname(metadataPath), { recursive: true });
  writeFileSync(metadataPath, metadataBytes, 'utf8');
  writeFileSync(markdownPath, serialized.markdown, 'utf8');
  const payloadPaths = serialized.payloads.map(({ relativePath, content }) => {
    const payloadPath = join(packageRoot, relativePath);
    mkdirSync(dirname(payloadPath), { recursive: true });
    writeFileSync(payloadPath, content, 'utf8');
    return payloadPath;
  });
  return { packageRoot, markdownPath, metadataPath, payloadPaths };
}

const extensibleContentTest = base.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'notebook-extensible-content' });
    writeV2NotebookPackage({
      workspaceRoot: workspace.dir,
      packageName: EXTENSIBLE_PACKAGE_NAME,
      id: 'portable-shared-id',
      title: EXTENSIBLE_TITLE,
      content: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'Adjacent prose' }] },
          {
            type: 'embed',
            attrs: {
              type: 'future-diagram',
              version: 4,
              refId: 'diagram-1',
              data: { name: 'Future diagram payload', futureOnlySetting: 'preserved' },
            },
          },
          { type: 'rawMarkdown', attrs: { source: RAW_MARKDOWN_SOURCE } },
        ],
      },
    });
    workspace.git('add .');
    workspace.git('commit -m "extensible notebook fixture"');
    await use(workspace);
    workspace.cleanup();
  },
});

const futureFormatTest = base.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'notebook-future-format' });
    writeV2NotebookPackage({
      workspaceRoot: workspace.dir,
      packageName: FUTURE_FORMAT_PACKAGE_NAME,
      id: 'future-format-id',
      title: FUTURE_FORMAT_TITLE,
      formatVersion: 99,
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Future content' }] }],
      },
    });
    workspace.git('add .');
    workspace.git('commit -m "future-format notebook fixture"');
    await use(workspace);
    workspace.cleanup();
  },
});

async function notebookPageRow(
  page: Page,
  title = 'Rich legacy notebook'
): Promise<{
  id: string;
  title: string;
  content: string;
}> {
  type NotebookRow = { id: string; title: string; content: string };
  let rows: NotebookRow[] = [];
  await expect
    .poll(
      async () => {
        rows = await page.evaluate(async (queryTitle) => {
          const db = (
            window as unknown as {
              electronAPI: {
                db: {
                  select: (sql: string, params?: unknown[]) => Promise<unknown>;
                };
              };
            }
          ).electronAPI.db;
          return (await db.select(
            `SELECT id, title, content FROM pages WHERE title = ? ORDER BY updated_at DESC`,
            [queryTitle]
          )) as NotebookRow[];
        }, title);
        return rows.length;
      },
      { timeout: 20_000, message: `the ${title} projection never reached SQLite` }
    )
    .toBe(1);
  const row = rows[0];
  if (!row) throw new Error(`Expected one rich notebook row; got ${rows.length}`);
  return row;
}

function atomicExternalEdit(path: string, next: string): void {
  const temporary = `${path}.external-edit`;
  writeFileSync(temporary, next, 'utf8');
  renameSync(temporary, path);
}

const NOTEBOOK_CONFLICT_MESSAGE =
  'This notebook changed outside DNAForge. Choose which version to keep.';
const NOTEBOOK_RELOAD_ERROR_MESSAGE =
  'The changed notebook could not be read. Your current edits are still available.';

async function reviewNotebookChanges(page: Page) {
  const status = page.getByTestId('notebook-sync-status');
  const dialog = page.getByRole('dialog', { name: 'Notebook changes', exact: true });
  await expect(status).toBeVisible({ timeout: 20_000 });
  if (!(await dialog.isVisible())) await status.click();
  await expect(dialog).toBeVisible();
  return dialog;
}

async function openNotebook(
  page: Page,
  expectedText = 'Highlighted',
  packageName = PACKAGE_NAME,
  title = 'Rich legacy notebook'
): Promise<void> {
  const notebookItem = page.locator(
    `[data-testid="file-tree-item"][data-entry-name="${packageName}"]`
  );
  await expect(notebookItem).toBeVisible({ timeout: 30_000 });
  await openVerifiedFileTreeDocument(notebookItem);
  await expect(page.getByRole('tab', { name: new RegExp(title) })).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.locator('.ProseMirror')).toContainText(expectedText, { timeout: 20_000 });
}

function richBlockPayloadPath(
  packageRoot: string,
  predicate: (node: Record<string, unknown>) => boolean
): string {
  const blockDirectory = join(packageRoot, '.forge', 'blocks');
  for (const name of readdirSync(blockDirectory)) {
    const path = join(blockDirectory, name);
    const record = JSON.parse(readFileSync(path, 'utf8')) as { node?: unknown };
    if (
      record.node &&
      typeof record.node === 'object' &&
      !Array.isArray(record.node) &&
      predicate(record.node as Record<string, unknown>)
    ) {
      return path;
    }
  }
  throw new Error('Expected notebook rich-block payload was not found');
}

function replaceVisibleRichBlock(
  markdown: string,
  payloadRelativePath: string,
  visible: string
): string {
  const markerPosition = markdown.indexOf(`"payload":"${payloadRelativePath}"`);
  if (markerPosition < 0) throw new Error(`Missing block marker for ${payloadRelativePath}`);
  const visibleStart = markdown.indexOf('\n', markerPosition) + 1;
  const visibleEnd = markdown.indexOf('<!-- /dnaforge:block -->', visibleStart);
  if (visibleStart === 0 || visibleEnd < 0) {
    throw new Error(`Malformed block wrapper for ${payloadRelativePath}`);
  }
  return `${markdown.slice(0, visibleStart)}${visible}${markdown.slice(visibleEnd)}`;
}

async function createNotebook(page: Page, workspaceRoot: string, name: string): Promise<void> {
  await page.evaluate(
    async ({ root, title }) => {
      const bridge = window.__test as typeof window.__test & {
        createNotebookArtifact: (context: {
          workspaceRoot: string;
          parentPath: string;
          artifactTitle: string;
          artifactFileName: string;
        }) => Promise<void>;
      };
      await bridge.createNotebookArtifact({
        workspaceRoot: root,
        parentPath: root,
        artifactTitle: title,
        artifactFileName: title,
      });
    },
    { root: workspaceRoot, title: name }
  );
  await expect(page.getByRole('tab', { name: new RegExp(name) })).toBeVisible({
    timeout: 15_000,
  });
  await expect(page.locator('.ProseMirror')).toBeVisible({ timeout: 15_000 });
  const row = await notebookPageRow(page, name);
  await expect
    .poll(() =>
      page.evaluate(async (pageId) => {
        const files = await window.electronAPI.db.select<Array<{ path: string }>>(
          "SELECT path FROM catalog_entity_files WHERE entity_id = ? AND status = 'current'",
          [pageId]
        );
        return files[0]?.path;
      }, row.id)
    )
    .toBe(join(workspaceRoot, name));
}

async function notebookCommitTerminals(collector: WorkflowCollector, after: number) {
  await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });
  const rows = workflowRows(collector, after, 'content').filter(
    (event) => event.properties?.workflow_action === 'commit'
  );
  const terminals = rows.filter((event) =>
    ['result', 'error', 'cancel'].includes(String(event.properties?.action_phase))
  );
  const effects = new Set<unknown>();
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
  return terminals.map((event) => {
    const terminal = event.properties;
    if (!terminal) throw new Error('Notebook terminal has no properties');
    const sameAction = rows.filter((row) => row.properties?.action_id === terminal.action_id);
    const starts = sameAction.filter((row) => row.properties?.action_phase === 'start');
    expect(starts).toHaveLength(1);
    expect(sameAction).toHaveLength(2);
    const start = starts[0]?.properties;
    for (const key of [
      'action_id',
      'app_session_id',
      'episode_correlation_id',
      'artifact_correlation_id',
    ]) {
      expect(terminal[key]).toMatch(uuid);
      expect(terminal[key]).toBe(start?.[key]);
    }
    expect(terminal.effect_id).toMatch(uuid);
    expect(effects.has(terminal.effect_id)).toBe(false);
    effects.add(terminal.effect_id);
    if (typeof terminal.occurred_at_ms !== 'number' || typeof start?.occurred_at_ms !== 'number') {
      throw new Error('Notebook operation clocks are unavailable');
    }
    expect(terminal.occurred_at_ms).toBeGreaterThanOrEqual(start.occurred_at_ms);
    if (terminal.action_phase !== 'result') {
      expect(terminal.success).toBe(false);
      expect(
        collector
          .eventsSince(after)
          .filter(
            (row) =>
              row.event === 'meaningful_activity_completed' &&
              row.properties?.action_id === terminal.action_id
          )
      ).toEqual([]);
    }
    return terminal;
  });
}

async function notebookCommitOutcome(
  collector: WorkflowCollector,
  after: number,
  outcome: WorkflowOutcomeKind,
  options: { since?: number; actionId?: unknown } = {}
) {
  const event = await collector.waitForAcceptedEvent(
    (row) =>
      row.event === 'workflow_action_observed' &&
      row.properties?.workflow === 'content' &&
      row.properties.workflow_action === 'commit' &&
      row.properties.outcome_kind === outcome &&
      (options.actionId === undefined || row.properties.action_id === options.actionId),
    { after: options.since ?? after, timeoutMs: 15_000 }
  );
  await notebookCommitTerminals(collector, after);
  if (!event.properties) throw new Error('Notebook outcome has no accepted properties');
  return event.properties;
}

async function notebookCommitStart(collector: WorkflowCollector, after: number) {
  const event = await collector.waitForAcceptedEvent(
    (row) =>
      row.event === 'workflow_action_observed' &&
      row.properties?.workflow === 'content' &&
      row.properties.workflow_action === 'commit' &&
      row.properties.action_phase === 'start',
    { after, timeoutMs: 15_000 }
  );
  const actionId = event.properties?.action_id;
  const artifactId = event.properties?.artifact_correlation_id;
  if (typeof actionId !== 'string' || typeof artifactId !== 'string') {
    throw new Error('Notebook authored operation has no opaque identity');
  }
  return { actionId, artifactId };
}

type NotebookRenameGlobal = typeof globalThis & {
  __notebook963RenameGate:
    | {
        original: typeof import('node:fs/promises').rename;
        target: string;
        held: number;
        pending: Map<number, () => void>;
        expired: boolean;
      }
    | undefined;
};

async function installNotebookRenameGate(app: ElectronApplication, target: string) {
  await app.evaluate(async (_electron, path) => {
    const { createRequire, syncBuiltinESMExports } = process.getBuiltinModule('module');
    const requireFromMain = createRequire(process.execPath);
    const files: { rename: typeof import('node:fs/promises').rename } =
      requireFromMain('node:fs/promises');
    if ((globalThis as NotebookRenameGlobal).__notebook963RenameGate)
      throw new Error('Notebook rename gate is already installed');
    const state = {
      original: files.rename,
      target: path,
      held: 0,
      pending: new Map<number, () => void>(),
      expired: false,
    };
    (globalThis as NotebookRenameGlobal).__notebook963RenameGate = state;
    files.rename = async (from, to) => {
      if (String(to) === state.target && state.held < 2) {
        const index = state.held++;
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => {
            state.expired = true;
            state.pending.delete(index);
            reject(new Error('NOTE963_PRIVATE_RENAME_GATE_TIMEOUT'));
          }, 30_000);
          state.pending.set(index, () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      await state.original(from, to);
    };
    syncBuiltinESMExports();
  }, target);
}

async function releaseNotebookRename(app: ElectronApplication, index: number) {
  await app.evaluate((_electron, index) => {
    const state = (globalThis as NotebookRenameGlobal).__notebook963RenameGate;
    const release = state?.pending.get(index);
    if (!state || !release || state.expired)
      throw new Error('Notebook native replacement is not held');
    state.pending.delete(index);
    release();
  }, index);
}

async function restoreNotebookRename(app: ElectronApplication) {
  await app.evaluate(() => {
    const state = (globalThis as NotebookRenameGlobal).__notebook963RenameGate;
    if (!state) return;
    const { createRequire, syncBuiltinESMExports } = process.getBuiltinModule('module');
    const files: { rename: typeof import('node:fs/promises').rename } = createRequire(
      process.execPath
    )('node:fs/promises');
    files.rename = state.original;
    syncBuiltinESMExports();
    for (const release of state.pending.values()) release();
    state.pending.clear();
    delete (globalThis as NotebookRenameGlobal).__notebook963RenameGate;
  });
}

test('v1 migration, external edits, conflict resolution, and restart obey Markdown authority', async ({
  page,
  workspace,
  relaunchElectron,
  workflowCollector,
}) => {
  const packageRoot = join(workspace.dir, PACKAGE_NAME);
  const metadataPath = join(packageRoot, '.forge', 'notebook.json');
  const markdownPath = join(packageRoot, `${PACKAGE_NAME}.md`);

  await expect
    .poll(() => JSON.parse(readFileSync(metadataPath, 'utf8')).formatVersion, {
      timeout: 30_000,
      message: 'the legacy notebook package never migrated to format v2',
    })
    .toBe(2);
  const migrationDirectory = join(packageRoot, '.forge', 'migrations');
  const archivedLegacyMetadata = readdirSync(migrationDirectory).filter((name) =>
    /^v1-notebook-[a-f0-9]{64}\.json$/.test(name)
  );
  expect(archivedLegacyMetadata).toHaveLength(1);
  expect(readFileSync(join(migrationDirectory, archivedLegacyMetadata[0]), 'utf8')).toBe(
    LEGACY_METADATA
  );
  const migratedMarkdown = readFileSync(markdownPath, 'utf8');
  expect(
    migratedMarkdown.startsWith('---\nfixture: rich-v1\nunknown-key: preserve-exactly\n---\n')
  ).toBe(true);
  expect(migratedMarkdown).toContain('<!-- dnaforge:notebook ');

  const legacyContent = JSON.parse(LEGACY_METADATA).content;
  const migratedRow = await notebookPageRow(page);
  expect(JSON.parse(migratedRow.content)).toEqual(legacyContent);
  expect(migratedRow.id).toContain('::');

  await workflowConsent(page);
  const hydrationCursor = workflowCollector.cursor();
  await openNotebook(page);
  await expect(page.locator('.ProseMirror table')).toBeVisible();

  atomicExternalEdit(markdownPath, migratedMarkdown.replace('Highlighted', 'External clean edit'));
  await expect(page.locator('.ProseMirror')).toContainText('External clean edit', {
    timeout: 20_000,
  });
  await expect
    .poll(async () => (await notebookPageRow(page)).content, { timeout: 20_000 })
    .toContain('External clean edit');

  await workflowCollector.expectNoEvent(
    (event) =>
      event.event === 'notebook_external_reload_result' &&
      event.properties?.outcome === 'recovered',
    { after: hydrationCursor, quietMs: 1_000 }
  );
  const failureCursor = workflowCollector.cursor();
  atomicExternalEdit(markdownPath, '<!-- dnaforge:notebook {not-json} -->\n');
  const reloadDialog = await reviewNotebookChanges(page);
  const reloadError = reloadDialog.getByText(NOTEBOOK_RELOAD_ERROR_MESSAGE, { exact: true });
  await expect(reloadError).toBeVisible();
  await expect(page.locator('.ProseMirror')).toContainText('External clean edit');
  const failedReload = await workflowCollector.waitForAcceptedEvent(
    (event) =>
      event.event === 'notebook_external_reload_result' &&
      event.properties?.outcome === 'failed' &&
      event.properties?.reload_stage === 'external-change',
    { after: failureCursor, timeoutMs: 15_000 }
  );
  expect(failedReload.properties).toMatchObject({
    feature_area: 'reliability',
    workflow_status: 'failed',
    success: false,
    error_class: 'notebook_markdown_invalid',
    reload_reason: 'NOTEBOOK_MARKDOWN_INVALID',
    reload_stage: 'external-change',
    operation_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
    version: 2,
  });
  const retryCursor = workflowCollector.cursor();
  await reloadDialog.getByRole('button', { name: 'Retry', exact: true }).click();
  const failedRetry = await workflowCollector.waitForAcceptedEvent(
    (event) =>
      event.event === 'notebook_external_reload_result' &&
      event.properties?.outcome === 'failed' &&
      event.properties?.reload_stage === 'reload',
    { after: retryCursor, timeoutMs: 15_000 }
  );
  expect(failedRetry.properties).toMatchObject({
    reload_reason: 'NOTEBOOK_MARKDOWN_INVALID',
    operation_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
  });
  await expect(reloadError).toBeVisible();

  const repairedMarkdown = migratedMarkdown.replace('Highlighted', 'External repaired edit');
  const recoveryCursor = workflowCollector.cursor();
  atomicExternalEdit(markdownPath, repairedMarkdown);
  await expect(reloadError).toHaveCount(0, { timeout: 20_000 });
  await expect(page.locator('.ProseMirror')).toContainText('External repaired edit');
  const recoveredReload = await workflowCollector.waitForAcceptedEvent(
    (event) =>
      event.event === 'notebook_external_reload_result' &&
      event.properties?.outcome === 'recovered',
    { after: recoveryCursor, timeoutMs: 15_000 }
  );
  expect(recoveredReload.properties).toMatchObject({
    feature_area: 'reliability',
    workflow_status: 'completed',
    success: true,
    error_class: 'none',
    reload_reason: 'none',
    reload_stage: 'reload',
    operation_id: failedRetry.properties?.operation_id,
    version: 2,
  });
  expect(
    workflowRows(workflowCollector, hydrationCursor, 'content').filter(
      (event) => event.properties?.workflow_action === 'commit'
    )
  ).toEqual([]);
  await nativeWorkflowPrivacy(workflowCollector, [
    workspace.dir,
    markdownPath,
    migratedMarkdown,
    repairedMarkdown,
  ]);

  const tablePayloadPath = richBlockPayloadPath(packageRoot, (node) => {
    const attrs = node.attrs;
    return (
      node.type === 'embed' &&
      !!attrs &&
      typeof attrs === 'object' &&
      !Array.isArray(attrs) &&
      (attrs as Record<string, unknown>).type === 'table'
    );
  });
  const tablePayloadRelativePath = tablePayloadPath.slice(packageRoot.length + 1);
  const editedTable = [
    '| Construct | Colonies |',
    '| --- | ---: |',
    '| pUC19 | 12 |',
    '| pBR322 | =6+7 |',
    '',
  ].join('\n');
  const externalTableMarkdown = replaceVisibleRichBlock(
    readFileSync(markdownPath, 'utf8'),
    tablePayloadRelativePath,
    editedTable
  );
  const ordinaryAfterRecoveryCursor = workflowCollector.cursor();
  atomicExternalEdit(markdownPath, externalTableMarkdown);
  const renderedTable = page.locator('.ProseMirror table');
  await expect(renderedTable).toContainText('pUC19', { timeout: 20_000 });
  await expect(renderedTable).toContainText('pBR322');
  await expect(renderedTable).toContainText('12');
  await workflowCollector.expectNoEvent(
    (event) =>
      event.event === 'notebook_external_reload_result' &&
      event.properties?.outcome === 'recovered',
    { after: ordinaryAfterRecoveryCursor, quietMs: 1_000 }
  );

  await page.locator('.ProseMirror').getByText('External repaired edit', { exact: false }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' TABLE ROUNDTRIP');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
  await expect
    .poll(() => readFileSync(markdownPath, 'utf8'), { timeout: 20_000 })
    .toContain('TABLE ROUNDTRIP');

  const editor = page.locator('.ProseMirror');
  await editor.getByText('TABLE ROUNDTRIP', { exact: false }).click();
  await page.keyboard.press('End');
  await page.keyboard.type(' LOCAL UNSAVED');
  await expect(editor).toContainText('LOCAL UNSAVED');
  const beforeConflict = readFileSync(markdownPath, 'utf8');
  const externalConflict = beforeConflict.replace(
    'External repaired edit',
    'External competing edit'
  );
  atomicExternalEdit(markdownPath, externalConflict);

  const conflictDialog = await reviewNotebookChanges(page);
  const conflict = conflictDialog.getByText(NOTEBOOK_CONFLICT_MESSAGE, { exact: true });
  await expect(conflict).toBeVisible();
  await expect(editor).toContainText('LOCAL UNSAVED');
  expect(readFileSync(markdownPath, 'utf8')).toBe(externalConflict);

  await conflictDialog.getByRole('button', { name: 'Keep my edits', exact: true }).click();
  await expect(conflict).toHaveCount(0, { timeout: 10_000 });
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
  await expect
    .poll(() => readFileSync(markdownPath, 'utf8'), {
      timeout: 20_000,
      message: 'Keep my edits never committed the authorized local revision',
    })
    .toContain('LOCAL UNSAVED');
  const keptMarkdown = readFileSync(markdownPath, 'utf8');
  expect(keptMarkdown).not.toContain('External competing edit');

  const afterKeepPage = await relaunchElectron();
  await openNotebook(afterKeepPage, 'LOCAL UNSAVED');
  const afterKeepEditor = afterKeepPage.locator('.ProseMirror');
  await expect(afterKeepEditor).toContainText('LOCAL UNSAVED');

  await afterKeepPage.clock.install();
  await afterKeepEditor.getByText('LOCAL UNSAVED', { exact: false }).click();
  await afterKeepPage.keyboard.press('End');
  await afterKeepPage.keyboard.type(' LOCAL SECOND');
  await expect(afterKeepEditor).toContainText('LOCAL SECOND');
  const beforeSecondConflict = readFileSync(markdownPath, 'utf8');
  const firstAfterKeep = beforeSecondConflict.replace(
    'External repaired edit',
    'External accepted once'
  );
  atomicExternalEdit(markdownPath, firstAfterKeep);
  const afterKeepDialog = await reviewNotebookChanges(afterKeepPage);
  const afterKeepConflict = afterKeepDialog.getByText(NOTEBOOK_CONFLICT_MESSAGE, { exact: true });
  await expect(afterKeepConflict).toBeVisible();
  const secondAfterKeep = firstAfterKeep.replace(
    'External accepted once',
    'External second revision'
  );
  await afterKeepPage.clock.pauseAt(new Date(await afterKeepPage.evaluate(() => Date.now() + 100)));
  try {
    await afterKeepDialog
      .getByRole('button', { name: 'Keep my edits', exact: true })
      .press('Enter');
    await expect(afterKeepPage.getByTestId('notebook-sync-status')).toHaveCount(0);
    await expect(afterKeepConflict).toHaveCount(0, { timeout: 10_000 });
    await expect(afterKeepPage.getByText('Unsaved changes', { exact: true })).toBeVisible();
    expect(readFileSync(markdownPath, 'utf8')).toBe(firstAfterKeep);
    atomicExternalEdit(markdownPath, secondAfterKeep);
    await afterKeepPage.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
    await expect(afterKeepPage.getByTestId('notebook-sync-status')).toBeVisible();
  } finally {
    await afterKeepPage.clock.resume();
  }
  await reviewNotebookChanges(afterKeepPage);
  await expect(afterKeepConflict).toBeVisible();
  expect(readFileSync(markdownPath, 'utf8')).toBe(secondAfterKeep);
  await expect(afterKeepEditor).toContainText('LOCAL SECOND');

  await afterKeepDialog.getByRole('button', { name: 'Reload from file', exact: true }).click();
  await expect(afterKeepConflict).toHaveCount(0, { timeout: 10_000 });
  await expect(afterKeepEditor).toContainText('External second revision');
  await expect(afterKeepEditor).not.toContainText('LOCAL SECOND');

  const relaunchedPage = await relaunchElectron();
  await openNotebook(relaunchedPage, 'External second revision');
  await expect(relaunchedPage.locator('.ProseMirror')).not.toContainText('LOCAL SECOND');
  await expect(relaunchedPage.locator('.ProseMirror table')).toContainText('pBR322');
  expect(readFileSync(markdownPath, 'utf8')).toBe(secondAfterKeep);
});

test('one native authored revision joins its file and projection commit to an exact fresh same-process reopen', async ({
  page,
  workflowCollector,
}) => {
  test.setTimeout(120_000);
  const title = 'PCR959_PRIVATE_NOTEBOOK';
  const body = 'PCR959PRIVATEBODYA';
  const root = await createNativeWorkflowProject(page, 'PCR959_PRIVATE_PROJECT');
  const markdownPath = join(root, title, `${title}.md`);
  const metadataPath = join(root, title, '.forge', 'notebook.json');
  await workflowConsent(page);
  const hydrationCursor = workflowCollector.cursor();
  await createNotebook(page, root, title);
  const editor = page.locator('.ProseMirror');
  await expect(editor).toHaveAttribute('contenteditable', 'true');
  await workflowCollector.expectNoEvent(
    (event) =>
      event.properties?.workflow === 'content' && event.properties.workflow_action === 'commit',
    { after: hydrationCursor, quietMs: 1_000 }
  );
  await editor.locator('p').last().click();
  const editCursor = workflowCollector.cursor();
  await page.keyboard.insertText(body);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
  await expect
    .poll(() => existsSync(markdownPath) && readFileSync(markdownPath, 'utf8'), {
      timeout: 20_000,
      message: 'authored body did not reach native Markdown authority',
    })
    .toContain(body);
  const committed = await nativeWorkflowResult(workflowCollector, editCursor, {
    workflow: 'content',
    action: 'commit',
    outcome: 'notebook_committed',
  });
  expect(committed).toMatchObject({
    workflow_status: 'saved',
    record_write_status: 'written',
    record_projection_status: 'ready',
  });
  const row = await notebookPageRow(page, title);
  expect(row.content).toContain(body);
  const markdown = readFileSync(markdownPath);
  const metadata = readFileSync(metadataPath);
  const fingerprint = createHash('sha256').update(markdown).digest('hex');
  expect(committed.artifact_correlation_id).toMatch(/^[a-f0-9-]{36}$/iu);
  expect(committed.artifact_correlation_id).not.toBe(row.id);
  expect(
    workflowRows(workflowCollector, hydrationCursor, 'content').filter(
      (event) =>
        event.properties?.workflow_action === 'commit' && event.properties.action_phase === 'start'
    )
  ).toHaveLength(1);
  const openCursor = workflowCollector.cursor();
  const tab = page.getByRole('tab', { name: new RegExp(title, 'u') });
  await tab.getByRole('button', { name: /^Close /u }).click();
  await expect(tab).toHaveCount(0);
  await openNotebook(page, body, title, title);
  const reopened = await workflowCollector.waitForAcceptedEvent(
    (event) =>
      event.event === 'workflow_action_observed' &&
      event.properties?.outcome_kind === 'notebook_reopened',
    { after: openCursor, timeoutMs: 15_000 }
  );
  expect(reopened.properties).toMatchObject({
    parent_action_id: committed.action_id,
    artifact_correlation_id: committed.artifact_correlation_id,
    workflow: 'content',
    workflow_action: 'open',
    action_phase: 'result',
    workflow_status: 'viewed',
    success: true,
    app_session_id: committed.app_session_id,
    episode_correlation_id: committed.episode_correlation_id,
  });
  await workflowCollector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });
  expect(
    workflowRows(workflowCollector, openCursor, 'content').filter(
      (event) => event.properties?.workflow_action === 'open'
    )
  ).toEqual([reopened]);
  expect(reopened.properties?.action_id).not.toBe(committed.action_id);
  expect(
    workflowCollector
      .eventsSince(openCursor)
      .filter(
        (event) =>
          event.event === 'meaningful_activity_completed' &&
          event.properties?.action_id === reopened.properties?.action_id
      )
  ).toEqual([]);
  expect(readFileSync(markdownPath)).toEqual(markdown);
  expect(readFileSync(metadataPath)).toEqual(metadata);
  expect((await notebookPageRow(page, title)).content).toBe(row.content);
  expect(
    workflowRows(workflowCollector, openCursor, 'content').filter(
      (event) => event.properties?.workflow_action === 'commit'
    )
  ).toEqual([]);
  await nativeWorkflowPrivacy(workflowCollector, [
    root,
    markdownPath,
    title,
    body,
    row.id,
    fingerprint,
  ]);
});

test('provisional title and first body save commit one Markdown authority revision', async ({
  page,
  workspace,
  relaunchElectron,
}) => {
  test.setTimeout(120_000);
  const packageRoot = join(workspace.dir, 'Untitled');
  const metadataPath = join(packageRoot, '.forge', 'notebook.json');
  const markdownPath = join(packageRoot, 'Untitled.md');

  await createNotebook(page, workspace.dir, 'Untitled');
  const editor = page.locator('.ProseMirror');
  await editor.click();

  await page.getByRole('button', { name: 'Heading 1' }).click();
  await expect(editor.locator('h1')).toBeVisible({ timeout: 5_000 });
  await editor.locator('h1').click();
  await page.keyboard.insertText('Provisional authority');
  await page.keyboard.press('Enter');
  await page.keyboard.insertText('First body revision');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');

  await expect
    .poll(() => existsSync(markdownPath) && readFileSync(markdownPath, 'utf8'), {
      timeout: 20_000,
      message: 'the first title/body save never reached canonical Markdown',
    })
    .toContain('First body revision');
  await expect(page.getByText(NOTEBOOK_CONFLICT_MESSAGE, { exact: true })).toHaveCount(0);
  expect(readFileSync(markdownPath, 'utf8')).toContain('# Provisional authority');
  expect(JSON.parse(readFileSync(metadataPath, 'utf8'))).toMatchObject({
    title: 'Provisional authority',
    authority: { path: 'Untitled.md' },
  });

  const relaunchedPage = await relaunchElectron();
  const notebookItem = relaunchedPage.locator(
    '[data-testid="file-tree-item"][data-entry-name="Untitled"]'
  );
  await expect(notebookItem).toBeVisible({ timeout: 30_000 });
  await openVerifiedFileTreeDocument(notebookItem);
  await expect(relaunchedPage.getByRole('tab', { name: /Provisional authority/ })).toBeVisible({
    timeout: 20_000,
  });
  await expect(relaunchedPage.locator('.ProseMirror')).toContainText('First body revision');
  await expect(relaunchedPage.getByText(NOTEBOOK_CONFLICT_MESSAGE, { exact: true })).toHaveCount(0);
});

futureVersionTest(
  'future rich-block versions stay intact and use the compatibility renderer',
  async ({ page, workspace, relaunchElectron }) => {
    const packageRoot = join(workspace.dir, PACKAGE_NAME);
    const metadataPath = join(packageRoot, '.forge', 'notebook.json');
    const markdownPath = join(packageRoot, `${PACKAGE_NAME}.md`);

    await expect
      .poll(() => JSON.parse(readFileSync(metadataPath, 'utf8')).formatVersion, {
        timeout: 30_000,
        message: 'the future-version notebook fixture never migrated to format v2',
      })
      .toBe(2);
    await openNotebook(page);
    const futureTable = () =>
      (
        JSON.parse(
          readFileSync(
            richBlockPayloadPath(packageRoot, (node) => {
              const attrs = node.attrs;
              return (
                node.type === 'embed' &&
                !!attrs &&
                typeof attrs === 'object' &&
                !Array.isArray(attrs) &&
                (attrs as Record<string, unknown>).type === 'table'
              );
            }),
            'utf8'
          )
        ) as { node: { attrs: { version?: number; data?: Record<string, unknown> } } }
      ).node.attrs;

    const editor = page.locator('.ProseMirror');
    await expect(editor.locator('table')).toHaveCount(0);
    const compatibility = editor.getByTestId('embed-version-compatibility');
    await expect(compatibility).toContainText(UNSUPPORTED_CONTENT);
    await expect(compatibility).toContainText(UNSUPPORTED_CONTENT_DETAIL);
    await expect(compatibility).not.toContainText('futureOnlySetting');
    await expect(compatibility).not.toContainText('Future table payload');

    await expect(editor.getByTestId('embed-technical-details')).toHaveCount(0);
    expect(futureTable().version).toBe(2);
    expect(futureTable().data).toMatchObject({
      name: 'Future table payload',
      futureOnlySetting: 'preserved',
    });
    expect(readFileSync(markdownPath, 'utf8')).toContain(
      'DNAForge table block (version 2; this app supports 1)'
    );

    await editor.getByText('Highlighted', { exact: false }).click();
    await page.keyboard.press('End');
    await page.keyboard.type(' FUTURE PAYLOAD SURVIVES');
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
    await expect
      .poll(() => readFileSync(markdownPath, 'utf8'), {
        timeout: 20_000,
        message: 'the adjacent prose edit never reached canonical Markdown',
      })
      .toContain('FUTURE PAYLOAD SURVIVES');
    await expect
      .poll(async () => (await notebookPageRow(page)).content, { timeout: 20_000 })
      .toContain('futureOnlySetting');

    const relaunchedPage = await relaunchElectron();
    await openNotebook(relaunchedPage, 'FUTURE PAYLOAD SURVIVES');
    const relaunchedEditor = relaunchedPage.locator('.ProseMirror');
    await expect(relaunchedEditor.locator('table')).toHaveCount(0);
    const relaunchedCompatibility = relaunchedEditor.getByTestId('embed-version-compatibility');
    await expect(relaunchedCompatibility).toContainText(UNSUPPORTED_CONTENT);
    await expect(relaunchedCompatibility).not.toContainText('futureOnlySetting');
    await expect(relaunchedEditor.getByTestId('embed-technical-details')).toHaveCount(0);
    expect(futureTable().version).toBe(2);
    expect(futureTable().data).toMatchObject({
      name: 'Future table payload',
      futureOnlySetting: 'preserved',
    });
  }
);

extensibleContentTest(
  'unknown rich blocks and unsupported Markdown survive an adjacent edit and restart',
  async ({ page, workspace, relaunchElectron }) => {
    const packageRoot = join(workspace.dir, EXTENSIBLE_PACKAGE_NAME);
    const markdownPath = join(packageRoot, `${EXTENSIBLE_PACKAGE_NAME}.md`);
    const futurePayloadPath = richBlockPayloadPath(packageRoot, (node) => {
      const attrs = node.attrs;
      return (
        node.type === 'embed' &&
        !!attrs &&
        typeof attrs === 'object' &&
        !Array.isArray(attrs) &&
        (attrs as Record<string, unknown>).type === 'future-diagram'
      );
    });
    const originalPayload = readFileSync(futurePayloadPath, 'utf8');

    await openNotebook(page, 'Adjacent prose', EXTENSIBLE_PACKAGE_NAME, EXTENSIBLE_TITLE);
    const editor = page.locator('.ProseMirror');
    const compatibility = editor.getByTestId('embed-version-compatibility');
    await expect(compatibility).toContainText(UNSUPPORTED_CONTENT);
    await expect(compatibility).toContainText(UNSUPPORTED_CONTENT_DETAIL);
    await expect(compatibility).not.toContainText('Future diagram payload');
    await expect(editor.locator('[data-dnaforge-raw-markdown] code')).toHaveText(
      RAW_MARKDOWN_SOURCE
    );

    const adjacentProse = editor.getByText('Adjacent prose', { exact: true });
    await adjacentProse.scrollIntoViewIfNeeded();
    const caretPoint = await adjacentProse.evaluate((paragraph) => {
      const text = paragraph.firstChild;
      const length = text?.textContent?.length ?? 0;
      if (text?.nodeType !== Node.TEXT_NODE || length === 0) {
        throw new Error('Adjacent notebook text geometry is unavailable');
      }
      const range = document.createRange();
      range.setStart(text, length - 1);
      range.setEnd(text, length);
      const glyph = range.getBoundingClientRect();
      const bounds = paragraph.getBoundingClientRect();
      if (glyph.width <= 0 || glyph.height <= 0) {
        throw new Error('Adjacent notebook trailing text is not visible');
      }
      return {
        x: glyph.left - bounds.left + glyph.width * 0.75,
        y: glyph.top - bounds.top + glyph.height / 2,
      };
    });
    const readAdjacentCaret = () =>
      editor.evaluate((element) => {
        const selection = window.getSelection();
        const nativeEditor = (element as TiptapEditorHTMLElement).editor;
        if (!selection || !nativeEditor) {
          throw new Error('Adjacent notebook editor selection is unavailable');
        }
        const anchor = selection.anchorNode;
        const anchorInEditor = anchor ? element.contains(anchor) : false;
        return {
          collapsed: selection.isCollapsed,
          anchorType: anchor?.nodeType,
          anchorOffset: selection.anchorOffset,
          anchorText: anchor?.textContent,
          anchorInEditor,
          activeElementIsEditor: element.ownerDocument.activeElement === element,
          domPosition:
            anchorInEditor && anchor?.nodeType === Node.TEXT_NODE
              ? nativeEditor.view.posAtDOM(anchor, selection.anchorOffset)
              : null,
          model: {
            from: nativeEditor.state.selection.from,
            to: nativeEditor.state.selection.to,
            empty: nativeEditor.state.selection.empty,
            parent: nativeEditor.state.selection.$from.parent.type.name,
            parentText: nativeEditor.state.selection.$from.parent.textContent,
            content: nativeEditor.getJSON(),
          },
        };
      });
    const before = await readAdjacentCaret();
    await adjacentProse.click({ position: caretPoint });
    const after = await readAdjacentCaret();
    await test.info().attach('notebook-unknown-block-caret-placement', {
      body: JSON.stringify({ before, after, caretPoint, placement: 'native_trailing_glyph_click' }),
      contentType: 'application/json',
    });
    await expect
      .poll(() =>
        editor.evaluate((element) => {
          const selection = window.getSelection();
          const anchor = selection?.anchorNode;
          const nativeEditor = (element as TiptapEditorHTMLElement).editor;
          if (
            !nativeEditor ||
            nativeEditor.isDestroyed ||
            !selection ||
            anchor?.nodeType !== Node.TEXT_NODE ||
            !element.contains(anchor)
          )
            return false;
          const position = nativeEditor.view.posAtDOM(anchor, selection.anchorOffset);
          const model = nativeEditor.state.selection;
          return (
            selection?.isCollapsed === true &&
            anchor?.nodeType === Node.TEXT_NODE &&
            anchor.textContent === 'Adjacent prose' &&
            selection.anchorOffset === anchor.textContent.length &&
            element.contains(anchor) &&
            model.empty &&
            model.from === position &&
            model.to === position &&
            model.$from.parent.type.name === 'paragraph' &&
            model.$from.parent.textContent === 'Adjacent prose'
          );
        })
      )
      .toBe(true);
    await page.keyboard.type(' EDITED');
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
    await expect
      .poll(() => readFileSync(markdownPath, 'utf8'), { timeout: 20_000 })
      .toContain('Adjacent prose EDITED');
    expect(readFileSync(futurePayloadPath, 'utf8')).toBe(originalPayload);
    expect(readFileSync(markdownPath, 'utf8')).toContain(RAW_MARKDOWN_SOURCE);

    const relaunchedPage = await relaunchElectron();
    await openNotebook(
      relaunchedPage,
      'Adjacent prose EDITED',
      EXTENSIBLE_PACKAGE_NAME,
      EXTENSIBLE_TITLE
    );
    const relaunchedEditor = relaunchedPage.locator('.ProseMirror');
    await expect(relaunchedEditor.getByTestId('embed-version-compatibility')).toContainText(
      UNSUPPORTED_CONTENT
    );
    await expect(relaunchedEditor.locator('[data-dnaforge-raw-markdown] code')).toHaveText(
      RAW_MARKDOWN_SOURCE
    );
    expect(readFileSync(futurePayloadPath, 'utf8')).toBe(originalPayload);
  }
);

test('the same portable notebook id in two workspaces produces two scoped projections', async ({
  page,
  workspace,
}) => {
  const secondWorkspace = createTestWorkspace({ name: 'notebook-second-workspace' });
  try {
    cpSync(FIXTURE_ROOT, join(secondWorkspace.dir, PACKAGE_NAME), { recursive: true });
    secondWorkspace.git('add .');
    secondWorkspace.git('commit -m "same portable notebook id in second workspace"');

    await expect
      .poll(async () => (await notebookPageRow(page)).id, { timeout: 30_000 })
      .toContain('::');
    await page.evaluate(
      async (paths) => {
        const runtime = window as unknown as {
          __test: { setWorkspaceFoldersForTest: (roots: string[]) => Promise<void> };
        };
        await runtime.__test.setWorkspaceFoldersForTest(paths);
      },
      [workspace.dir, secondWorkspace.dir]
    );

    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const db = (
              window as unknown as {
                electronAPI: {
                  db: { select: (sql: string, params?: unknown[]) => Promise<unknown> };
                };
              }
            ).electronAPI.db;
            return (await db.select(
              `SELECT ce.id AS catalog_id, p.id AS page_id
               FROM catalog_entities ce
               JOIN pages p ON p.id = ce.id
               WHERE ce.type = 'notebook' AND p.title = ?
               ORDER BY ce.id`,
              ['Rich legacy notebook']
            )) as Array<{ catalog_id: string; page_id: string }>;
          }),
        { timeout: 30_000 }
      )
      .toHaveLength(2);

    const projected = await page.evaluate(async () => {
      const db = (
        window as unknown as {
          electronAPI: { db: { select: (sql: string, params?: unknown[]) => Promise<unknown> } };
        }
      ).electronAPI.db;
      return (await db.select(
        `SELECT ce.id AS catalog_id, p.id AS page_id
         FROM catalog_entities ce
         JOIN pages p ON p.id = ce.id
         WHERE ce.type = 'notebook' AND p.title = ?
         ORDER BY ce.id`,
        ['Rich legacy notebook']
      )) as Array<{ catalog_id: string; page_id: string }>;
    });
    expect(projected).toHaveLength(2);
    expect(new Set(projected.map(({ catalog_id }) => catalog_id)).size).toBe(2);
    expect(projected.every(({ catalog_id, page_id }) => catalog_id === page_id)).toBe(true);
    expect(projected.every(({ catalog_id }) => catalog_id.includes('::'))).toBe(true);
  } finally {
    secondWorkspace.cleanup();
  }
});

futureFormatTest(
  'a newer notebook package stays byte-exact and creates no guessed projection',
  async ({ page, workspace }) => {
    const packageRoot = join(workspace.dir, FUTURE_FORMAT_PACKAGE_NAME);
    const metadataPath = join(packageRoot, '.forge', 'notebook.json');
    const markdownPath = join(packageRoot, `${FUTURE_FORMAT_PACKAGE_NAME}.md`);
    const originalMetadata = readFileSync(metadataPath, 'utf8');
    const originalMarkdown = readFileSync(markdownPath, 'utf8');

    await expect(
      page.locator(
        `[data-testid="file-tree-item"][data-entry-name="${FUTURE_FORMAT_PACKAGE_NAME}"]`
      )
    ).toBeVisible({ timeout: 30_000 });
    await reconcileWorkspaceAndWait(page, workspace.dir);
    const projected = await page.evaluate(async (title) => {
      const db = (
        window as unknown as {
          electronAPI: { db: { select: (sql: string, params?: unknown[]) => Promise<unknown> } };
        }
      ).electronAPI.db;
      const pages = (await db.select('SELECT id FROM pages WHERE title = ?', [title])) as unknown[];
      const catalog = (await db.select('SELECT id FROM catalog_entities WHERE name = ?', [
        title,
      ])) as unknown[];
      return { pages: pages.length, catalog: catalog.length };
    }, FUTURE_FORMAT_TITLE);
    expect(projected).toEqual({ pages: 0, catalog: 0 });
    expect(readFileSync(metadataPath, 'utf8')).toBe(originalMetadata);
    expect(readFileSync(markdownPath, 'utf8')).toBe(originalMarkdown);
  }
);

base('notebook content extension preset opens cleanly from its real package', async ({ page }) => {
  const presetFile = join(
    ELECTRON_APPLICATION_ROOT,
    'apps/desktop/src/test/scenarios/notebook-content-extensions.ts'
  );
  const pageId = /^const PAGE_ID\s*=\s*(['"])([A-Za-z0-9_-]+)\1;?$/m.exec(
    readFileSync(presetFile, 'utf8')
  )?.[2];
  if (!pageId) throw new Error(`Missing static notebook PAGE_ID in ${presetFile}`);

  await page.waitForFunction(
    () =>
      typeof (
        window as unknown as {
          __scenarios?: { applyDevScenarioPreset?: unknown };
        }
      ).__scenarios?.applyDevScenarioPreset === 'function'
  );

  const applied = await page.evaluate(async () => {
    const runtime = window as unknown as {
      __scenarios: {
        applyDevScenarioPreset: (id: string) => Promise<void>;
      };
      __test: {
        getPageStore: () => {
          pages: Record<string, unknown>;
          dirtyIds: Set<string>;
        };
      };
      __canvasStore: {
        getState: () => {
          panels: Record<string, { tabs: Array<{ entityId: string }> }>;
        };
      };
      __workspaceStore: {
        getState: () => { folders: Array<{ path: string }> };
      };
    };

    await runtime.__scenarios.applyDevScenarioPreset('notebook-content-extensions');
    const pageState = runtime.__test.getPageStore();
    return {
      pageIds: Object.keys(pageState.pages),
      dirtyIds: [...pageState.dirtyIds],
      tabEntityId: runtime.__canvasStore.getState().panels.main.tabs[0]?.entityId,
      workspaceRoot: runtime.__workspaceStore.getState().folders[0]?.path,
    };
  });

  expect(applied.pageIds).toHaveLength(1);
  expect(applied.pageIds[0]).toMatch(new RegExp(`::${pageId}$`));
  expect(applied.tabEntityId).toBe(applied.pageIds[0]);
  expect(applied.dirtyIds).toEqual([]);
  if (!applied.workspaceRoot) throw new Error('Notebook content extension workspace is missing');

  const editor = page.locator('.ProseMirror');
  await expect(editor.locator('table')).toHaveCount(1);
  await expect(editor.getByTestId('embed-version-compatibility')).toContainText(
    UNSUPPORTED_CONTENT
  );
  await expect(editor.getByTestId('embed-version-compatibility')).toContainText(
    UNSUPPORTED_CONTENT_DETAIL
  );
  await expect(editor.getByTestId('embed-technical-details')).toHaveCount(0);
  await expect(page.getByText(NOTEBOOK_CONFLICT_MESSAGE, { exact: true })).toHaveCount(0);

  await expect(
    page.locator(`[data-page-id="${applied.pageIds[0]}"]`).getByText(/^Saved /)
  ).toBeVisible();
  const settled = await page.evaluate(() => {
    const runtime = window as unknown as {
      __test: {
        getPageStore: () => { dirtyIds: Set<string> };
      };
    };
    return [...runtime.__test.getPageStore().dirtyIds];
  });
  expect(settled).toEqual([]);
  await expect(page.getByText(NOTEBOOK_CONFLICT_MESSAGE, { exact: true })).toHaveCount(0);

  const packageRoot = join(applied.workspaceRoot, 'Notebook-content-extensions');
  const metadata = JSON.parse(
    readFileSync(join(packageRoot, '.forge', 'notebook.json'), 'utf8')
  ) as { authority: { path: string } };
  expect(metadata.authority.path).toBe('Notebook-content-extensions.md');
  expect(existsSync(join(packageRoot, metadata.authority.path))).toBe(true);
  const payloads = readdirSync(join(packageRoot, '.forge', 'blocks')).map((name) =>
    readFileSync(join(packageRoot, '.forge', 'blocks', name), 'utf8')
  );
  expect(payloads.some((payload) => /"id":\s*"table-[0-9]+-/.test(payload))).toBe(false);
});

test('native notebook permission denial preserves the authored revision until a real retry commits', async ({
  page,
  workflowCollector,
}) => {
  test.setTimeout(120_000);
  test.skip(
    process.platform === 'win32',
    'Native permission denial requires POSIX directory modes.'
  );
  const title = 'NOTE963_PRIVATE_DENIED_NOTEBOOK';
  const body = 'NOTE963PRIVATEDENIEDBODY';
  await workflowConsent(page);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const bridge = window.__test as typeof window.__test & {
          analyticsPreidentity: () => { read(): { ready: boolean } };
        };
        return bridge.analyticsPreidentity().read().ready;
      })
    )
    .toBe(true);
  const root = await createNativeWorkflowProject(page, 'NOTE963_PRIVATE_DENIAL_PROJECT');
  await createNotebook(page, root, title);
  await reconcileWorkspaceAndWait(page, root);
  await page.evaluate(
    (workspaceRoot) => window.__test.waitForWorkspaceReconcileIdle(workspaceRoot),
    root
  );
  const markdownPath = join(root, title, `${title}.md`);
  const metadataDirectory = join(root, title, '.forge');
  const mode = statSync(metadataDirectory).mode;
  const original = readFileSync(markdownPath, 'utf8');
  const originalProjection = await notebookPageRow(page, title);
  const editor = page.locator(`[data-page-id="${originalProjection.id}"] .ProseMirror`);
  const tab = page.getByRole('tab', { name: new RegExp(title, 'u') });
  const editCursor = workflowCollector.cursor();
  try {
    chmodSync(metadataDirectory, 0o500);
    await editor.locator('p').last().click();
    await page.keyboard.insertText(body);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
    const refused = await notebookCommitOutcome(
      workflowCollector,
      editCursor,
      'notebook_save_failed'
    );
    expect(refused).toMatchObject({
      action_phase: 'error',
      success: false,
      workflow_status: 'failed',
      error_class: 'write_failed',
      record_write_status: 'unconfirmed',
      record_projection_status: 'not_attempted',
    });
    await expect(editor).toContainText(body);
    await expect(tab.locator('[data-tab-dirty="true"]')).toHaveCount(1);
    expect(readFileSync(markdownPath, 'utf8')).toBe(original);
    expect((await notebookPageRow(page, title)).content).toBe(originalProjection.content);
    const failures = await notebookCommitTerminals(workflowCollector, editCursor);
    expect(failures.every((operation) => operation.action_phase === 'error')).toBe(true);
    const retryCursor = workflowCollector.cursor();
    chmodSync(metadataDirectory, mode);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
    const recovered = await notebookCommitOutcome(
      workflowCollector,
      editCursor,
      'notebook_committed',
      { since: retryCursor }
    );
    expect(recovered).toMatchObject({
      action_phase: 'result',
      success: true,
      workflow_status: 'saved',
      record_write_status: 'written',
      record_projection_status: 'ready',
    });
    expect(failures.map((operation) => operation.action_id)).not.toContain(recovered.action_id);
    expect(failures.map((operation) => operation.artifact_correlation_id)).toContain(
      recovered.artifact_correlation_id
    );
    expect(readFileSync(markdownPath, 'utf8')).toContain(body);
    expect((await notebookPageRow(page, title)).content).toContain(body);
    await expect(tab.locator('[data-tab-dirty="true"]')).toHaveCount(0);
    await nativeWorkflowPrivacy(workflowCollector, [
      root,
      title,
      markdownPath,
      body,
      originalProjection.id,
      original,
      createHash('sha256').update(readFileSync(markdownPath)).digest('hex'),
    ]);
  } finally {
    chmodSync(metadataDirectory, mode);
  }
});

test('newer notebook edits and a second document retain their owners while native replacements are in flight', async ({
  page,
  electronApp,
  workflowCollector,
}) => {
  test.setTimeout(120_000);
  const firstTitle = 'NOTE963_PRIVATE_FIRST_NOTEBOOK';
  const secondTitle = 'NOTE963_PRIVATE_SECOND_NOTEBOOK';
  const firstBody = 'NOTE963PRIVATEFIRSTREVISION';
  const newerBody = 'NOTE963PRIVATENEWERREVISION';
  const otherBody = 'NOTE963PRIVATEOTHERDOCUMENT';
  await workflowConsent(page);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const bridge = window.__test as typeof window.__test & {
          analyticsPreidentity: () => { read(): { ready: boolean } };
        };
        return bridge.analyticsPreidentity().read().ready;
      })
    )
    .toBe(true);
  const root = await createNativeWorkflowProject(page, 'NOTE963_PRIVATE_SWITCH_PROJECT');
  await createNotebook(page, root, firstTitle);
  const firstRow = await notebookPageRow(page, firstTitle);
  await page.evaluate(
    async ({ root, title }) => {
      const create = window.__test?.createNotebookArtifact;
      if (typeof create !== 'function')
        throw new Error('Native notebook project bridge is unavailable');
      await create({
        workspaceRoot: root,
        parentPath: root,
        artifactTitle: title,
        artifactFileName: title,
      });
    },
    { root, title: secondTitle }
  );
  const secondRow = await notebookPageRow(page, secondTitle);
  const firstPath = join(root, firstTitle, `${firstTitle}.md`);
  const secondPath = join(root, secondTitle, `${secondTitle}.md`);
  const firstTab = page.getByRole('tab', { name: new RegExp(firstTitle, 'u') });
  const secondTab = page.getByRole('tab', { name: new RegExp(secondTitle, 'u') });
  const firstEditor = page.locator(`[data-page-id="${firstRow.id}"] .ProseMirror`);
  const secondEditor = page.locator(`[data-page-id="${secondRow.id}"] .ProseMirror`);
  const original = readFileSync(firstPath, 'utf8');
  const editCursor = workflowCollector.cursor();
  try {
    await installNotebookRenameGate(electronApp, firstPath);
    await firstTab.click();
    await expect(firstEditor).toBeVisible();
    await firstEditor.locator('p').last().click();
    await page.keyboard.insertText(firstBody);
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
    const older = await notebookCommitStart(workflowCollector, editCursor);
    await expect
      .poll(() =>
        electronApp.evaluate(() =>
          (globalThis as NotebookRenameGlobal).__notebook963RenameGate?.pending.has(0)
        )
      )
      .toBe(true);
    expect(readFileSync(firstPath, 'utf8')).toBe(original);
    expect((await notebookPageRow(page, firstTitle)).content).toBe(firstRow.content);
    const newerCursor = workflowCollector.cursor();
    await firstEditor.locator('p').last().click();
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowRight' : 'End');
    await page.keyboard.insertText(newerBody);
    const newer = await notebookCommitStart(workflowCollector, newerCursor);
    expect(newer.actionId).not.toBe(older.actionId);
    expect(newer.artifactId).not.toBe(older.artifactId);
    await expect(firstEditor).toContainText(firstBody);
    await expect(firstEditor).toContainText(newerBody);
    await secondTab.click();
    await expect(secondEditor).toBeVisible();
    const otherCursor = workflowCollector.cursor();
    await secondEditor.locator('p').last().click();
    await page.keyboard.insertText(otherBody);
    const other = await notebookCommitStart(workflowCollector, otherCursor);
    expect(new Set([older.actionId, newer.actionId, other.actionId]).size).toBe(3);
    expect(new Set([older.artifactId, newer.artifactId, other.artifactId]).size).toBe(3);
    await releaseNotebookRename(electronApp, 0);
    await expect
      .poll(() =>
        electronApp.evaluate(() =>
          (globalThis as NotebookRenameGlobal).__notebook963RenameGate?.pending.has(1)
        )
      )
      .toBe(true);
    const firstCommit = await notebookCommitOutcome(
      workflowCollector,
      editCursor,
      'notebook_committed',
      { actionId: older.actionId }
    );
    expect(firstCommit.artifact_correlation_id).toBe(older.artifactId);
    expect(readFileSync(firstPath, 'utf8')).toContain(firstBody);
    expect(readFileSync(firstPath, 'utf8')).not.toContain(newerBody);
    expect(readFileSync(firstPath, 'utf8')).not.toContain(otherBody);
    const oldProjection = await notebookPageRow(page, firstTitle);
    expect(oldProjection.content).toContain(firstBody);
    expect(oldProjection.content).not.toContain(newerBody);
    await expect(firstTab.locator('[data-tab-dirty="true"]')).toHaveCount(1);
    expect(
      await page.evaluate((id) => {
        const getPageStore = window.__test?.getPageStore;
        if (typeof getPageStore !== 'function')
          throw new Error('Native notebook state reader is unavailable');
        const state: unknown = getPageStore();
        if (
          !state ||
          typeof state !== 'object' ||
          !('dirtyIds' in state) ||
          !(state.dirtyIds instanceof Set)
        ) {
          throw new Error('Native notebook dirty state is unavailable');
        }
        return state.dirtyIds.has(id);
      }, firstRow.id)
    ).toBe(true);
    expect(
      workflowRows(workflowCollector, editCursor, 'content').filter(
        (event) =>
          event.properties?.action_id === newer.actionId &&
          event.properties.action_phase !== 'start'
      )
    ).toEqual([]);
    expect(
      workflowCollector
        .eventsSince(editCursor)
        .filter(
          (event) =>
            event.event === 'meaningful_activity_completed' &&
            event.properties?.action_id === newer.actionId
        )
    ).toEqual([]);
    await releaseNotebookRename(electronApp, 1);
    const newerCommit = await notebookCommitOutcome(
      workflowCollector,
      editCursor,
      'notebook_committed',
      { actionId: newer.actionId }
    );
    const otherCommit = await notebookCommitOutcome(
      workflowCollector,
      editCursor,
      'notebook_committed',
      { actionId: other.actionId }
    );
    expect(newerCommit.artifact_correlation_id).toBe(newer.artifactId);
    expect(otherCommit.artifact_correlation_id).toBe(other.artifactId);
    for (const operation of [firstCommit, newerCommit, otherCommit]) {
      expect(operation).toMatchObject({
        success: true,
        workflow_status: 'saved',
        record_write_status: 'written',
        record_projection_status: 'ready',
      });
    }
    const firstMaterial = readFileSync(firstPath, 'utf8');
    const secondMaterial = readFileSync(secondPath, 'utf8');
    expect(firstMaterial).toContain(firstBody);
    expect(firstMaterial).toContain(newerBody);
    expect(firstMaterial).not.toContain(otherBody);
    expect(secondMaterial).toContain(otherBody);
    expect(secondMaterial).not.toContain(firstBody);
    expect(secondMaterial).not.toContain(newerBody);
    const finalFirstRow = await notebookPageRow(page, firstTitle);
    const finalSecondRow = await notebookPageRow(page, secondTitle);
    expect(finalFirstRow.id).toBe(firstRow.id);
    expect(finalSecondRow.id).toBe(secondRow.id);
    expect(finalFirstRow.content).toContain(firstBody);
    expect(finalFirstRow.content).toContain(newerBody);
    expect(finalFirstRow.content).not.toContain(otherBody);
    expect(finalSecondRow.content).toContain(otherBody);
    expect(finalSecondRow.content).not.toContain(firstBody);
    await firstTab.click();
    await expect(firstEditor).toContainText(newerBody);
    await secondTab.click();
    await expect(secondEditor).toContainText(otherBody);
    await expect(firstTab.locator('[data-tab-dirty="true"]')).toHaveCount(0);
    await expect(secondTab.locator('[data-tab-dirty="true"]')).toHaveCount(0);
    expect(
      await electronApp.evaluate(
        () => (globalThis as NotebookRenameGlobal).__notebook963RenameGate?.expired
      )
    ).toBe(false);
    await nativeWorkflowPrivacy(workflowCollector, [
      root,
      firstTitle,
      secondTitle,
      firstPath,
      secondPath,
      firstRow.id,
      secondRow.id,
      firstBody,
      newerBody,
      otherBody,
      firstMaterial,
      secondMaterial,
      createHash('sha256').update(firstMaterial).digest('hex'),
      createHash('sha256').update(secondMaterial).digest('hex'),
    ]);
  } finally {
    await restoreNotebookRename(electronApp);
  }
});

for (const resolution of ['save', 'discard'] as const) {
  test(`notebook close keeps a refused Save recoverable through Cancel and ${resolution}`, async ({
    page,
    workspace,
    relaunchElectron,
    workflowCollector,
  }) => {
    const markdownPath = join(workspace.dir, PACKAGE_NAME, `${PACKAGE_NAME}.md`);
    await openNotebook(page);
    const original = readFileSync(markdownPath, 'utf8');
    const originalContent = JSON.parse((await notebookPageRow(page)).content) as JSONContent;
    const originalProjection = await notebookPageRow(page);
    await workflowConsent(page);
    const originalTable = originalContent.content?.find(
      (node) => node.type === 'embed' && node.attrs?.type === 'table'
    );
    expect(originalTable).toBeTruthy();
    const editor = page.locator('.ProseMirror');
    await expect(editor.locator('table')).toBeVisible();
    const highlightedProse = editor.getByText('Highlighted', { exact: true });
    await highlightedProse.scrollIntoViewIfNeeded();
    const caretPoint = await highlightedProse.evaluate((highlight) => {
      const text = highlight.firstChild;
      const length = text?.textContent?.length ?? 0;
      if (text?.nodeType !== Node.TEXT_NODE || length === 0) {
        throw new Error('Highlighted notebook text geometry is unavailable');
      }
      const range = document.createRange();
      range.setStart(text, length - 1);
      range.setEnd(text, length);
      const glyph = range.getBoundingClientRect();
      const bounds = highlight.getBoundingClientRect();
      if (glyph.width <= 0 || glyph.height <= 0) {
        throw new Error('Highlighted notebook trailing text is not visible');
      }
      const x = glyph.left + glyph.width * 0.25;
      const y = glyph.top + glyph.height / 2;
      const hit = highlight.ownerDocument.elementFromPoint(x, y);
      if (!hit || !highlight.contains(hit)) {
        throw new Error('Highlighted notebook trailing text is covered');
      }
      return { x: x - bounds.left, y: y - bounds.top };
    });
    await highlightedProse.click({ position: caretPoint });
    const readCaret = () =>
      editor.evaluate((element) => {
        const selection = window.getSelection();
        const nativeEditor = (element as TiptapEditorHTMLElement).editor;
        if (!(element instanceof HTMLElement) || !selection || !nativeEditor) {
          throw new Error('Notebook editor selection is unavailable');
        }
        const anchor = selection.anchorNode;
        const anchorInEditor = anchor ? element.contains(anchor) : false;
        const model = {
          from: nativeEditor.state.selection.from,
          to: nativeEditor.state.selection.to,
          empty: nativeEditor.state.selection.empty,
          parent: nativeEditor.state.selection.$from.parent.type.name,
          content: nativeEditor.getJSON(),
        };
        return {
          collapsed: selection.isCollapsed,
          anchorType: selection.anchorNode?.nodeType,
          anchorName: selection.anchorNode?.nodeName,
          anchorOffset: selection.anchorOffset,
          anchorText: anchor?.textContent,
          paragraphText: anchor?.parentElement?.closest('p')?.textContent,
          anchorInEditor,
          domPosition:
            anchorInEditor && anchor?.nodeType === Node.TEXT_NODE
              ? nativeEditor.view.posAtDOM(anchor, selection.anchorOffset)
              : null,
          activeElementIsEditor: element.ownerDocument.activeElement === element,
          model,
        };
      });
    await expect.poll(readCaret).toMatchObject({
      collapsed: true,
      anchorName: '#text',
      anchorInEditor: true,
      paragraphText: expect.stringContaining('Highlighted'),
      activeElementIsEditor: true,
      model: { empty: true, parent: 'paragraph' },
    });
    const before = await readCaret();
    await page.keyboard.press('ArrowRight');
    const after = await readCaret();
    await test.info().attach('notebook-close-caret-placement', {
      body: JSON.stringify({
        before,
        after,
        caretPoint,
        placement: 'native_glyph_click_and_keyboard',
      }),
      contentType: 'application/json',
    });
    await expect
      .poll(() =>
        editor.evaluate((element) => {
          const selection = window.getSelection();
          const anchor = selection?.anchorNode;
          const nativeEditor = (element as TiptapEditorHTMLElement).editor;
          if (
            !nativeEditor ||
            nativeEditor.isDestroyed ||
            !selection?.isCollapsed ||
            anchor?.nodeType !== Node.TEXT_NODE ||
            !element.contains(anchor)
          )
            return false;
          const position = nativeEditor.view.posAtDOM(anchor, selection.anchorOffset);
          const model = nativeEditor.state.selection;
          return (
            anchor.parentElement?.closest('p')?.textContent?.includes('Highlighted') === true &&
            model.empty &&
            model.from === position &&
            model.to === position &&
            model.$from.parent.type.name === 'paragraph' &&
            model.$from.parent.textContent.includes('Highlighted')
          );
        })
      )
      .toBe(true);
    const editCursor = workflowCollector.cursor();
    await page.keyboard.type(' LOCAL CLOSE RECOVERY');
    await test.info().attach('notebook-close-after-typing', {
      body: JSON.stringify(
        await editor.evaluate((element) => {
          const nativeEditor = (element as TiptapEditorHTMLElement).editor;
          return nativeEditor
            ? {
                from: nativeEditor.state.selection.from,
                to: nativeEditor.state.selection.to,
                parent: nativeEditor.state.selection.$from.parent.type.name,
                content: nativeEditor.getJSON(),
              }
            : null;
        })
      ),
      contentType: 'application/json',
    });
    await expect(editor.locator('table')).toBeVisible();
    await expect(editor).toContainText('LOCAL CLOSE RECOVERY');
    const external = original.replace('Highlighted', 'EXTERNAL CLOSE AUTHORITY');
    expect(external).not.toBe(original);
    atomicExternalEdit(markdownPath, external);
    const notebookConflict = await reviewNotebookChanges(page);
    await expect(
      notebookConflict.getByText(NOTEBOOK_CONFLICT_MESSAGE, { exact: true })
    ).toBeVisible();
    const tab = page.getByRole('tab', { name: /Rich legacy notebook/u });
    const closeDialog = page.getByRole('dialog', { name: 'Do you want to save changes?' });
    const close = async () => {
      await tab.hover();
      await tab.locator('[data-testid^="tab-close-"]').click();
      await expect(closeDialog).toBeVisible();
    };
    await close();
    const cancelCursor = workflowCollector.cursor();
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(tab).toBeVisible();
    await expect(editor).toContainText('LOCAL CLOSE RECOVERY');
    await workflowCollector.expectNoEvent(
      (event) =>
        event.event === 'workflow_action_observed' &&
        event.properties?.workflow === 'content' &&
        event.properties.workflow_action === 'commit' &&
        event.properties.action_phase === 'cancel',
      { after: cancelCursor, quietMs: 1_000 }
    );
    expect(readFileSync(markdownPath, 'utf8')).toBe(external);
    await close();
    await closeDialog.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(closeDialog).toHaveCount(0);
    await expect(tab).toBeVisible();
    await expect(page.getByText('Unsaved changes', { exact: true })).toBeVisible();
    expect(readFileSync(markdownPath, 'utf8')).toBe(external);
    const refusal = await notebookCommitOutcome(
      workflowCollector,
      editCursor,
      'notebook_save_conflict'
    );
    expect(refusal).toMatchObject({
      action_phase: 'error',
      workflow_status: 'failed',
      success: false,
      record_write_status: 'unconfirmed',
      record_projection_status: 'not_attempted',
    });
    const failedOperations = await notebookCommitTerminals(workflowCollector, editCursor);
    expect(failedOperations.length).toBeGreaterThan(0);
    expect(
      failedOperations.every(
        (operation) =>
          operation.action_phase === 'error' &&
          operation.outcome_kind === 'notebook_save_conflict' &&
          operation.workflow_status === 'failed'
      )
    ).toBe(true);
    expect((await notebookPageRow(page)).content).toBe(originalProjection.content);
    const decisionCursor = workflowCollector.cursor();
    if (resolution === 'save') {
      await reviewNotebookChanges(page);
      await notebookConflict.getByRole('button', { name: 'Keep my edits', exact: true }).click();
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
      await expect.poll(() => readFileSync(markdownPath, 'utf8')).toContain('LOCAL CLOSE RECOVERY');
      await expect(tab.locator('[data-tab-dirty="true"]')).toHaveCount(0);
      const saved = await notebookCommitOutcome(
        workflowCollector,
        editCursor,
        'notebook_committed',
        { since: decisionCursor }
      );
      expect(saved).toMatchObject({
        action_phase: 'result',
        workflow_status: 'saved',
        success: true,
        record_write_status: 'written',
        record_projection_status: 'ready',
      });
      expect(failedOperations.map((operation) => operation.action_id)).not.toContain(
        saved.action_id
      );
      expect(failedOperations.map((operation) => operation.artifact_correlation_id)).toContain(
        saved.artifact_correlation_id
      );
      expect((await notebookPageRow(page)).content).toContain('LOCAL CLOSE RECOVERY');
    } else {
      await close();
      await closeDialog.getByRole('button', { name: "Don't Save", exact: true }).click();
      await expect(tab).toHaveCount(0);
      expect(readFileSync(markdownPath, 'utf8')).toBe(external);
      const discarded = await notebookCommitTerminals(workflowCollector, editCursor);
      expect(discarded.filter((operation) => operation.action_phase === 'result')).toEqual([]);
      expect(
        discarded
          .filter((operation) => operation.action_phase === 'cancel')
          .every((operation) => operation.outcome_kind === 'notebook_discarded')
      ).toBe(true);
    }
    await nativeWorkflowPrivacy(workflowCollector, [
      workspace.dir,
      markdownPath,
      originalProjection.id,
      original,
      external,
      'Rich legacy notebook',
      'LOCAL CLOSE RECOVERY',
      'EXTERNAL CLOSE AUTHORITY',
    ]);
    const restartCursor = workflowCollector.cursor();
    const reopened = await relaunchElectron();
    await openNotebook(
      reopened,
      resolution === 'save' ? 'LOCAL CLOSE RECOVERY' : 'EXTERNAL CLOSE AUTHORITY'
    );
    const row = await notebookPageRow(reopened);
    const content = JSON.parse(row.content) as JSONContent;
    expect(
      content.content?.find((node) => node.type === 'embed' && node.attrs?.type === 'table')
    ).toEqual(
      resolution === 'save'
        ? { ...originalTable, attrs: { ...originalTable!.attrs, version: 1 } }
        : originalTable
    );
    if (resolution === 'discard') {
      await expect(reopened.locator('.ProseMirror')).not.toContainText('LOCAL CLOSE RECOVERY');
      expect(readFileSync(markdownPath, 'utf8')).toBe(external);
      expect(row.content).not.toContain('LOCAL CLOSE RECOVERY');
    } else {
      expect(row.content).toContain('LOCAL CLOSE RECOVERY');
    }
    await workflowCollector.expectNoEvent(
      (event) =>
        event.event === 'workflow_action_observed' &&
        event.properties?.outcome_kind === 'notebook_reopened',
      { after: restartCursor, quietMs: 1_000 }
    );
    await nativeWorkflowPrivacy(workflowCollector, [
      workspace.dir,
      markdownPath,
      row.id,
      readFileSync(markdownPath, 'utf8'),
      'LOCAL CLOSE RECOVERY',
      'EXTERNAL CLOSE AUTHORITY',
    ]);
  });
}
