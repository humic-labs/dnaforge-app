// @electron-lane linux

import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import type { ElectronApplication, Page, TestInfo } from '@playwright/test';
import type { JSONContent } from '@tiptap/core';
import { serializeGenBank } from '@waypoint/sequence-utils';
import { test, expect } from './electron-fixtures';
import { createTestWorkspace } from './fixtures/git-workspace';
import { buildSequencePackageDocument } from '../../apps/desktop/src/db/sequence-package';
import { SEQUENCE_PACKAGE_FORMAT_VERSION } from '../../apps/desktop/src/db/sequence-package-contract';
import { prepareEntityReferenceRow } from '../../apps/desktop/src/shared/entity-reference-ipc';
import { parseWorkspaceIdentity } from '../../packages/core/domain-services/src/scientific-documents';
import { workspaceScopeKey } from '../../apps/desktop/src/shared/workspace-scoped-identity';
import { scopedProjectionId } from '../../apps/desktop/src/shared/workspace-scoped-identity';
import { readCanonicalNotebookPackage } from '../../apps/desktop/src/db/notebook-package-migration';
import { notebookPayloadPathsFromMarkdown } from '../../apps/desktop/src/db/notebook-markdown-codec';

process.env.DNAFORGE_E2E_RECORD_VIDEO_DIR ??= join(
  process.cwd(),
  'test-results/automatic-entity-migration-video'
);

const bases = 'ACGTACGTACGT';
const pdb =
  'HEADER    MIGRATION SOURCE\nATOM      1  CA  ALA A   1      11.104  13.207   2.100  1.00 20.00           C\nEND\n';
const genbank = (name: string) =>
  serializeGenBank({
    id: name,
    name,
    sequence: bases,
    length: bases.length,
    circular: false,
    annotations: [],
  });
const hash = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const git = (root: string, ...args: string[]) =>
  execFileSync(
    'git',
    [
      '-C',
      root,
      '-c',
      'user.name=Migration acceptance',
      '-c',
      'user.email=migration@example.invalid',
      '--literal-pathspecs',
      ...args,
    ],
    { encoding: 'utf8' }
  );

async function screenshot(page: Page, info: TestInfo, name: string) {
  expect(page.video(), 'native journey records the complete window').not.toBeNull();
  await info.attach(name, {
    body: await page.screenshot({ fullPage: true }),
    contentType: 'image/png',
  });
}

function observe(page: Page, errors: string[] = []) {
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (
      message.type() === 'error' &&
      /migrat|reconcil|scientific|file.document|notebook|compute/iu.test(message.text())
    )
      errors.push(message.text());
  });
  return errors;
}

async function mount(page: Page, root: string) {
  await page.evaluate(async (root) => {
    await window.__test.mountFolderInPlace(root);
    await window.__test.waitForWorkspaceReconcileIdle(root);
  }, root);
  await expect(
    page.locator(`[data-workspace-root-path=${JSON.stringify(root)}]`).first()
  ).toBeVisible();
}

async function owner(page: Page, root: string) {
  const [row] = await page.evaluate(
    (root) =>
      window.electronAPI.db.select<{ id: number; repo_uuid: string | null }>(
        'SELECT id,repo_uuid FROM workspaces WHERE path=?',
        [root]
      ),
    root
  );
  if (!row) throw new Error('The actual mounted project has no native owner.');
  return parseWorkspaceIdentity(workspaceScopeKey(row.repo_uuid, row.id));
}

async function submit(
  page: Page,
  root: string,
  identity: ReturnType<typeof parseWorkspaceIdentity>,
  request: Record<string, unknown>
) {
  const result = await page.evaluate(
    (input) =>
      window.electronAPI.scientificObjects.submit(
        input as Parameters<typeof window.electronAPI.scientificObjects.submit>[0]
      ),
    {
      workspaceRoot: root,
      request: { ...request, workspace: identity },
    }
  );
  expect(result.delivery).toMatchObject({ kind: 'complete' });
  return result;
}

async function catalog(
  page: Page,
  root: string,
  identity: ReturnType<typeof parseWorkspaceIdentity>
) {
  return page.evaluate((input) => window.electronAPI.scientificObjects.catalog(input), {
    workspaceRoot: root,
    request: { workspace: identity },
  });
}

async function nativeStatements(
  app: ElectronApplication,
  statements: Array<{ sql: string; params?: Array<string | number | null> }>
) {
  return app.evaluate(({ app }, statements) => {
    const runtime = process as typeof process & { getBuiltinModule(name: string): unknown };
    const modules = runtime.getBuiltinModule('module') as typeof import('node:module');
    const path = runtime.getBuiltinModule('path') as typeof import('node:path');
    const requireFromApp = modules.createRequire(path.join(app.getAppPath(), 'package.json'));
    const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
    const db = new Database(path.join(app.getPath('userData'), 'dnaforge.db'), {
      fileMustExist: true,
    });
    try {
      db.pragma('busy_timeout=5000');
      return db.transaction(() =>
        statements.map(({ sql, params }) => db.prepare(sql).run(...(params ?? [])).changes)
      )();
    } finally {
      db.close();
    }
  }, statements);
}

function inventory(root: string): Record<string, string> {
  const result: Record<string, string> = {};
  const walk = (directory: string, prefix = '') => {
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        result[`${path}/`] = 'directory';
        walk(join(directory, entry.name), path);
      } else if (entry.isFile()) result[path] = hash(readFileSync(join(directory, entry.name)));
      else throw new Error(`Unexpected fixture source: ${path}`);
    }
  };
  walk(root);
  return result;
}

function notebookMentions(node: JSONContent): JSONContent[] {
  return [
    ...(node.type === 'mention' ? [node] : []),
    ...(node.content ?? []).flatMap(notebookMentions),
  ];
}

function diagnosticError(error: unknown) {
  return error instanceof Error
    ? { name: error.name, message: error.message, stack: error.stack }
    : { value: String(error) };
}

async function boundedDiagnostic<T>(operation: () => Promise<T>, timeoutMs = 5000) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      Promise.resolve()
        .then(operation)
        .then(
          (value) => ({ kind: 'result' as const, value }),
          (error: unknown) => ({ kind: 'error' as const, error: diagnosticError(error) })
        ),
      new Promise<{ kind: 'timeout'; timeoutMs: number }>((resolve) => {
        timer = setTimeout(() => resolve({ kind: 'timeout', timeoutMs }), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function diagnosticTree(root: string) {
  const entries: Array<Record<string, unknown>> = [];
  const errors: Array<Record<string, unknown>> = [];
  const visit = (path: string) => {
    if (entries.length >= 2500) return;
    try {
      const stat = lstatSync(path);
      if (stat.isSymbolicLink()) {
        entries.push({ path, kind: 'symbolic-link' });
      } else if (stat.isDirectory()) {
        entries.push({ path, kind: 'directory' });
        if (path !== root && path.endsWith('/.git')) return;
        for (const name of readdirSync(path).sort()) visit(join(path, name));
      } else if (stat.isFile()) {
        const bytes = stat.size <= 2_000_000 ? readFileSync(path) : null;
        entries.push({
          path,
          kind: 'file',
          size: stat.size,
          sha256: bytes ? hash(bytes) : null,
          ...(/\.(?:json|md|legacy)$/iu.test(path) && bytes
            ? { text: bytes.toString('utf8') }
            : {}),
        });
      } else entries.push({ path, kind: 'other' });
    } catch (error) {
      errors.push({ path, error: diagnosticError(error) });
    }
  };
  visit(root);
  return { root, entries, errors, truncated: entries.length >= 2500, gitMembersOmitted: true };
}

interface FailureDiagnosticInput {
  root: string;
  notebookId?: string;
  notebookTitle?: string;
  primerIds?: string[];
}

async function captureAutomaticMigrationFailure(
  app: ElectronApplication,
  page: Page,
  info: TestInfo,
  label: string,
  original: unknown,
  input: FailureDiagnosticInput
) {
  await info.attach(`${label}-ORIGINAL-automatic-assertion`, {
    body: JSON.stringify({ automaticAssertionFailed: true, error: diagnosticError(original) }),
    contentType: 'application/json',
  });
  const image = await boundedDiagnostic(async () => {
    await screenshot(page, info, `${label}-ORIGINAL-failure-before-any-intervention`);
    return 'attached';
  });
  const [renderer, native] = await Promise.all([
    boundedDiagnostic(() =>
      page.evaluate(() => {
        const runtime = window as unknown as {
          __test?: { getWorkspaceRootPaths?(): string[] };
          __workspaceStore?: {
            getState(): { folders: Array<{ path: string; name?: string; pinned?: boolean }> };
          };
        };
        const folders = runtime.__workspaceStore?.getState().folders ?? [];
        const visibleToasts = [...document.querySelectorAll('[data-testid="toast-stack-item"]')]
          .filter((node) => {
            const box = node.getBoundingClientRect();
            return box.width > 0 && box.height > 0;
          })
          .map((node) => node.textContent);
        return {
          mountedRootPaths: runtime.__test?.getWorkspaceRootPaths?.() ?? null,
          displayedFolders: folders.map(({ path, name, pinned }) => ({ path, name, pinned })),
          rendererWritableRootCandidates: folders
            .filter((folder) => !folder.pinned)
            .map((folder) => folder.path),
          nativeObservedEnrollmentReadback:
            'No readonly observed-roots IPC exists; no enrollment writer invoked for diagnostics.',
          availableMigrationAndReconcileHooks: Object.keys(runtime.__test ?? {}).filter((key) =>
            /migrat|reconcil/iu.test(key)
          ),
          visibleToasts,
        };
      })
    ),
    boundedDiagnostic(() =>
      app.evaluate(({ app }, input) => {
        const runtime = process as typeof process & { getBuiltinModule(name: string): unknown };
        const modules = runtime.getBuiltinModule('module') as typeof import('node:module');
        const path = runtime.getBuiltinModule('path') as typeof import('node:path');
        const fs = runtime.getBuiltinModule('fs') as typeof import('node:fs');
        const requireFromApp = modules.createRequire(path.join(app.getAppPath(), 'package.json'));
        const Database = requireFromApp('better-sqlite3') as typeof import('better-sqlite3');
        const profile = fs.realpathSync(app.getPath('userData'));
        const db = new Database(path.join(profile, 'dnaforge.db'), {
          readonly: true,
          fileMustExist: true,
        });
        const query = (
          sql: string,
          params: Array<string | number | null> = []
        ): { rows?: unknown[]; error?: string } => {
          try {
            return { rows: db.prepare(sql).all(...params) };
          } catch (error) {
            return { error: error instanceof Error ? error.message : String(error) };
          }
        };
        const notebookWorkingCopyFiles: Array<Record<string, unknown>> = [];
        const readNotebookCopies = (directory: string) => {
          try {
            for (const name of fs.readdirSync(directory).sort()) {
              if (notebookWorkingCopyFiles.length >= 1000) return;
              const file = path.join(directory, name);
              const stat = fs.lstatSync(file);
              if (stat.isSymbolicLink())
                notebookWorkingCopyFiles.push({ path: file, kind: 'symbolic-link' });
              else if (stat.isDirectory()) readNotebookCopies(file);
              else if (stat.isFile())
                notebookWorkingCopyFiles.push({
                  path: file,
                  size: stat.size,
                  modifiedAt: stat.mtimeMs,
                  ...(name.endsWith('.json') && stat.size <= 2_000_000
                    ? { text: fs.readFileSync(file, 'utf8') }
                    : {}),
                });
            }
          } catch (error) {
            notebookWorkingCopyFiles.push({
              path: directory,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        };
        readNotebookCopies(path.join(profile, 'notebook-working-copies'));
        try {
          const selectedWorkspaces = `SELECT id FROM workspaces WHERE path=? OR name='Recovered primers'`;
          const ids = input.primerIds ?? [];
          const placeholders = ids.map(() => '?').join(',') || 'NULL';
          return {
            profile,
            registeredWorkspaces: query('SELECT * FROM workspaces ORDER BY id'),
            registeredWritableRoots: query(
              "SELECT id,path,repo_uuid FROM workspaces WHERE access_mode='writable' AND archived_at IS NULL AND trashed_at IS NULL ORDER BY id"
            ),
            selectedPages: query('SELECT * FROM pages WHERE id=? OR id LIKE ? OR title=?', [
              input.notebookId ?? '',
              `%::${input.notebookId ?? '__absent__'}`,
              input.notebookTitle ?? '',
            ]),
            selectedCatalog: query(
              `SELECT * FROM catalog_entities WHERE workspace_id IN (${selectedWorkspaces}) OR id IN (${placeholders}) OR id=? OR id LIKE ? ORDER BY id`,
              [input.root, ...ids, input.notebookId ?? '', `%::${input.notebookId ?? '__absent__'}`]
            ),
            selectedCurrentAndMissingBindings: query(
              `SELECT * FROM catalog_entity_files WHERE workspace_id IN (${selectedWorkspaces}) OR entity_id IN (${placeholders}) OR entity_id=? OR entity_id LIKE ? ORDER BY entity_id,path`,
              [input.root, ...ids, input.notebookId ?? '', `%::${input.notebookId ?? '__absent__'}`]
            ),
            primerSourceRows: query(
              `SELECT * FROM primers WHERE id IN (${placeholders}) ORDER BY id`,
              ids
            ),
            primerRegistryRows: query(
              `SELECT * FROM lims_entity WHERE id IN (${placeholders}) ORDER BY id`,
              ids
            ),
            primerRecoverySettings: query(
              "SELECT key,value FROM settings WHERE key='primer_legacy_library_recovery_v1' OR key LIKE 'primer%recovery%' ORDER BY key"
            ),
            selectedComputeJob: query('SELECT * FROM compute_jobs WHERE id=?', [
              'automatic-compute-job',
            ]),
            notebookWorkingCopyFiles,
            legacyDraftTransferReceipts: [
              'file-document-drafts',
              'sequence-working-copies',
              'notebook-working-copies',
            ].map((directory) => {
              const file = path.join(profile, directory, 'legacy-migration-v1.json');
              try {
                const stat = fs.lstatSync(file);
                return {
                  path: file,
                  present: true,
                  modifiedAt: stat.mtimeMs,
                  text: fs.readFileSync(file, 'utf8'),
                };
              } catch (error) {
                return {
                  path: file,
                  present: false,
                  error: error instanceof Error ? error.message : String(error),
                };
              }
            }),
          };
        } finally {
          db.close();
        }
      }, input)
    ),
  ]);
  const recoveredRoots =
    native.kind === 'result'
      ? ((native.value.registeredWorkspaces.rows ?? []) as Array<{ name?: string; path?: string }>)
          .filter((row) => row.name === 'Recovered primers' && row.path)
          .map((row) => row.path!)
      : [];
  await info.attach(`${label}-ORIGINAL-readonly-runtime-state`, {
    body: JSON.stringify({
      image,
      renderer,
      native,
      filesystem: [...new Set([input.root, ...recoveredRoots])].map(diagnosticTree),
    }),
    contentType: 'application/json',
  });
  return image.kind === 'result';
}

test('managed arrivals preserve accepted identities, tombstones, saved links, history, staged bytes and a renderer draft', async ({
  page,
  relaunchElectron,
}, info) => {
  test.setTimeout(180_000);
  const errors = observe(page);
  const created = await page.evaluate(() =>
    window.electronAPI.workspace.createEmptyWorkspace({
      name: 'Automatic migration managed project',
    })
  );
  const root = created.rootPath;
  await mount(page, root);
  const identity = await owner(page, root);
  await submit(page, root, identity, {
    operationId: 'migration-enroll',
    expectedHead: null,
    source: {
      kind: 'documents',
      entries: [
        {
          resourceId: 'migration-seed',
          path: 'seed.json',
          document: {
            formatVersion: 1,
            kind: 'primer',
            name: 'Seed',
            molecule: 'DNA',
            bases: 'ACGT',
            modifications: [],
            fields: {},
          },
        },
      ],
    },
  });
  for (const name of ['Accepted', 'Deleted']) {
    const text = genbank(name);
    await submit(page, root, identity, {
      operationId: `migration-create-${name}`,
      expectedHead: (await catalog(page, root, identity)).head,
      source: {
        kind: 'native-artifact',
        expectedRevisionId: null,
        entry: {
          resourceId: `migration-${name}`,
          path: `${name}/${name}.gb`,
          representation: { format: 'genbank-v1', text },
          sequencePackageText: JSON.stringify(
            buildSequencePackageDocument({
              id: `migration-${name}`,
              name,
              product: {
                file: `${name}.gb`,
                topology: 'linear',
                genBankChecksum: `sha256:${hash(text)}`,
              },
            })
          ),
        },
      },
    });
  }
  await submit(page, root, identity, {
    operationId: 'migration-delete',
    expectedHead: (await catalog(page, root, identity)).head,
    source: { kind: 'delete', sourcePath: 'Deleted' },
  });
  const reference = prepareEntityReferenceRow({
    entityType: 'sequence',
    displayLabel: 'Preserved accepted sequence',
    source: 'ai',
    locator: 'entity://sequence/migration-Accepted',
    data: { documentId: 'migration-Accepted' },
    workspaceScope: String(identity),
    workspaceRootPath: root,
  });
  const savedReference = await page.evaluate(
    (row) => window.electronAPI.db.createEntityReference(row),
    reference
  );
  const before = await catalog(page, root, identity);
  const acceptedPaths = ['Accepted/Accepted.gb', 'Accepted/.forge/plasmid.json'];
  const acceptedBytes = acceptedPaths.map((path) => readFileSync(join(root, path), 'utf8'));
  writeFileSync(join(root, 'dirty.py'), 'print("original")\n');
  writeFileSync(join(root, 'staged.txt'), 'original staged file');
  git(root, 'add', '-A');
  git(root, 'commit', '--allow-empty', '-m', 'Historical migration fixture');
  const priorHead = git(root, 'rev-parse', 'HEAD').trim();
  writeFileSync(join(root, 'staged.txt'), 'staged edit');
  git(root, 'add', '--', 'staged.txt');
  writeFileSync(join(root, 'staged.txt'), 'later working edit');
  const staged = git(root, 'ls-files', '--stage', '--', 'staged.txt');
  const stagedContent = git(root, 'show', ':staged.txt');
  await page.evaluate((root) => window.__test.reconcileWorkspaceRootForTest(root), root);
  await page.evaluate(() => window.__workspaceStore.getState().bumpFileTreeRefresh());
  const rootRow = page.locator(
    `[data-workspace-root-path=${JSON.stringify(root)}] > div > button[role="treeitem"]`
  );
  await expect(rootRow).toBeVisible();
  if ((await rootRow.getAttribute('aria-expanded')) !== 'true') await rootRow.click();
  await expect(rootRow).toHaveAttribute('aria-expanded', 'true');
  const draftRow = page
    .locator(
      `[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(join(root, 'dirty.py'))}]`
    )
    .first();
  await expect(draftRow).toBeVisible();
  await draftRow.dblclick();
  const editor = page.getByTestId('code-editor-content');
  await expect(editor).toBeVisible();
  await editor.click();
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.insertText('# unsaved renderer draft');
  await screenshot(page, info, 'managed-before-arriving-files');
  mkdirSync(join(root, 'Deleted'), { recursive: true });
  writeFileSync(join(root, 'Deleted/Deleted.gb'), genbank('Deleted'));
  writeFileSync(join(root, 'Arriving.gb'), genbank('Arriving'));
  writeFileSync(join(root, 'Arriving.pdb'), pdb);
  await expect
    .poll(() => existsSync(join(root, 'Arriving/Arriving.gb')), { timeout: 30_000 })
    .toBe(true);
  await expect
    .poll(() => existsSync(join(root, 'Arriving.dnaforge-molecular.json')), { timeout: 30_000 })
    .toBe(true);
  expect(existsSync(join(root, 'Arriving.gb'))).toBe(false);
  expect(existsSync(join(root, 'Arriving.pdb'))).toBe(false);
  expect(await catalog(page, root, identity)).toEqual(before);
  for (const [index, path] of acceptedPaths.entries())
    expect(readFileSync(join(root, path), 'utf8')).toBe(acceptedBytes[index]);
  expect(readFileSync(join(root, 'Deleted/Deleted.gb'), 'utf8')).toBe(genbank('Deleted'));
  expect(existsSync(join(root, 'Deleted/Deleted/Deleted.gb'))).toBe(false);
  expect(git(root, 'ls-files', '--stage', '--', 'staged.txt')).toBe(staged);
  expect(git(root, 'show', ':staged.txt')).toBe(stagedContent);
  expect(git(root, 'show', 'HEAD:staged.txt')).toBe('original staged file');
  expect(git(root, 'cat-file', '-t', priorHead).trim()).toBe('commit');
  const draft = await page.evaluate(
    (path) =>
      window.electronAPI.fs.fileDocument({ target: { path }, operation: { kind: 'inspect' } }),
    join(root, 'dirty.py')
  );
  expect(draft.dirty).toBe(true);
  expect(draft.text).toContain('# unsaved renderer draft');
  expect(readFileSync(join(root, 'dirty.py'), 'utf8')).toBe('print("original")\n');
  await page.evaluate(
    (draft) =>
      window.electronAPI.fs.fileDocument({
        target: { documentId: draft.documentId },
        expectedRevision: draft.revision,
        operation: { kind: 'save' },
      }),
    draft
  );
  const product = readFileSync(join(root, 'Arriving/.forge/plasmid.json'), 'utf8');
  const molecular = readFileSync(join(root, 'Arriving.dnaforge-molecular.json'), 'utf8');
  await screenshot(page, info, 'managed-after-automatic-conversion');
  const restarted = await relaunchElectron(root, 'window');
  page = restarted.page;
  observe(page, errors);
  await page.evaluate((root) => window.__test.waitForWorkspaceReconcileIdle(root), root);
  expect(readFileSync(join(root, 'Arriving/.forge/plasmid.json'), 'utf8')).toBe(product);
  expect(readFileSync(join(root, 'Arriving.dnaforge-molecular.json'), 'utf8')).toBe(molecular);
  expect(await catalog(page, root, identity)).toEqual(before);
  expect(
    (
      await page.evaluate(
        (id) => window.electronAPI.db.select('SELECT * FROM entity_references WHERE id=?', [id]),
        reference.id
      )
    )[0]
  ).toEqual(savedReference);
  expect(git(root, 'ls-files', '--stage', '--', 'staged.txt')).toBe(staged);
  await screenshot(page, info, 'managed-final-after-restart');
  expect(errors).toEqual([]);
  await info.attach('accepted-identities-and-history', {
    body: JSON.stringify({
      root,
      accepted: before,
      reference: savedReference,
      priorHead,
      product: JSON.parse(product).id,
      molecular: JSON.parse(molecular).id,
    }),
    contentType: 'application/json',
  });
});

test('Open Folder in Place converts a plain local directory and leaves readonly source untouched without creating Git', async ({
  page,
  workspace,
}, info) => {
  test.setTimeout(120_000);
  const errors = observe(page);
  const root = mkdtempSync(join(dirname(workspace.dir), 'automatic-local-'));
  const readonly = mkdtempSync(join(dirname(workspace.dir), 'automatic-readonly-'));
  try {
    for (const path of [root, readonly]) {
      writeFileSync(join(path, 'Local.gb'), genbank('Local'));
      writeFileSync(join(path, 'Local.pdb'), pdb);
    }
    await screenshot(page, info, 'local-before-opening-original-directory');
    await mount(page, root);
    await expect.poll(() => existsSync(join(root, 'Local/Local.gb'))).toBe(true);
    await expect.poll(() => existsSync(join(root, 'Local.dnaforge-molecular.json'))).toBe(true);
    expect(existsSync(join(root, '.git'))).toBe(false);
    const source = inventory(readonly);
    await page.evaluate(
      (path) => window.electronAPI.workspace.resolveProjectRoot({ path, access: 'reference' }),
      readonly
    );
    await mount(page, readonly);
    expect(inventory(readonly)).toEqual(source);
    await expect(
      page.evaluate(
        (repoPath) =>
          (
            window.electronAPI.workspace as unknown as {
              migrateLegacyProjectFiles(input: { repoPath: string }): Promise<unknown>;
            }
          ).migrateLegacyProjectFiles({ repoPath }),
        readonly
      )
    ).rejects.toThrow(/writ|reference|read.?only|access/iu);
    expect(inventory(readonly)).toEqual(source);
    expect(existsSync(join(readonly, '.git'))).toBe(false);
    await screenshot(page, info, 'local-final-with-readonly-source-retained');
    expect(errors).toEqual([]);
  } finally {
    rmSync(root, { recursive: true, force: true });
    rmSync(readonly, { recursive: true, force: true });
  }
});

test('old sequence packages and flat notebooks upgrade automatically before native authoring while archives and links survive restart', async ({
  electronApp,
  page,
  relaunchElectron,
}, info) => {
  test.setTimeout(180_000);
  const errors = observe(page);
  const legacy = createTestWorkspace({ name: 'automatic-old-packages', empty: true });
  const root = legacy.dir;
  const packageRoot = join(root, 'Legacy sequence');
  const product = genbank('Legacy');
  const packageId = 'automatic-legacy-sequence';
  const title = 'Legacy migration notebook';
  const notebookId = 'automatic-legacy-notebook';
  const legacyNotebook = JSON.stringify({
    schema: 'waypoint.notebook.v1',
    kind: 'notebook',
    id: notebookId,
    title,
    content: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Preserved migration prose. ' },
            {
              type: 'text',
              text: 'Legacy linked sequence',
              marks: [{ type: 'link', attrs: { href: `entity://sequence/${packageId}` } }],
            },
          ],
        },
      ],
    },
    updatedAt: '2026-07-15T00:00:00.000Z',
    storage: { type: 'database', table: 'pages', id: notebookId },
  });
  mkdirSync(join(packageRoot, '.forge'), { recursive: true });
  writeFileSync(join(packageRoot, 'Legacy.gb'), product);
  const oldMarker = JSON.stringify({
    ...buildSequencePackageDocument({
      id: packageId,
      name: 'Legacy sequence',
      product: {
        file: 'Legacy.gb',
        topology: 'linear',
        genBankChecksum: `sha256:${hash(product)}`,
      },
    }),
    formatVersion: 8,
    supplierData: { preserve: ['native identity', 17] },
  });
  writeFileSync(join(packageRoot, '.forge/plasmid.json'), oldMarker);
  const oldNotebookPath = join(root, `${title}.wpnote.json`);
  writeFileSync(oldNotebookPath, legacyNotebook);
  legacy.git('add -A');
  legacy.git('commit -m "Retain old package and notebook source"');
  const sourceHead = legacy.git('rev-parse HEAD').trim();
  try {
    await screenshot(page, info, 'old-formats-before-mount');
    await mount(page, root);
    const markerPath = join(packageRoot, '.forge/plasmid.json');
    await expect
      .poll(() => JSON.parse(readFileSync(markerPath, 'utf8')).formatVersion)
      .toBe(SEQUENCE_PACKAGE_FORMAT_VERSION);
    expect(JSON.parse(readFileSync(markerPath, 'utf8'))).toMatchObject({
      id: packageId,
      supplierData: { preserve: ['native identity', 17] },
    });
    expect(readFileSync(join(packageRoot, 'Legacy.gb'), 'utf8')).toBe(product);
    const upgradeRoot = join(root, '.dnaforge-sequence-upgrades');
    const archives = readdirSync(upgradeRoot, { recursive: true }).filter((path) =>
      path.endsWith('original.json')
    );
    expect(
      archives.some((path) => readFileSync(join(upgradeRoot, path), 'utf8') === oldMarker)
    ).toBe(true);
    const markdown = join(root, title, `${title}.md`);
    try {
      await expect.poll(() => existsSync(markdown)).toBe(true);
    } catch (original) {
      try {
        await captureAutomaticMigrationFailure(electronApp, page, info, 'notebook', original, {
          root,
          notebookId,
          notebookTitle: title,
        });
      } catch (error) {
        await info
          .attach('notebook-diagnostic-capture-error', {
            body: JSON.stringify(diagnosticError(error)),
            contentType: 'application/json',
          })
          .catch(() => undefined);
      }
      throw original;
    }
    const notebookMarker = join(root, title, '.forge/notebook.json');
    expect(JSON.parse(readFileSync(notebookMarker, 'utf8')).id).toBe(notebookId);
    const notebookOwners = await page.evaluate(
      (root) =>
        window.electronAPI.db.select<Array<{ id: string }>>(
          "SELECT e.id FROM catalog_entities e JOIN workspaces w ON w.id=e.workspace_id WHERE w.path=? AND e.type='notebook' AND e.status='active' ORDER BY e.id",
          [root]
        ),
      root
    );
    const [notebookWorkspace] = await page.evaluate(
      (root) =>
        window.electronAPI.db.select<Array<{ id: number; repo_uuid: string | null }>>(
          'SELECT id,repo_uuid FROM workspaces WHERE path=?',
          [root]
        ),
      root
    );
    expect(notebookOwners).toEqual([
      {
        id: scopedProjectionId(
          workspaceScopeKey(notebookWorkspace.repo_uuid, notebookWorkspace.id),
          notebookId
        ),
      },
    ]);
    expect(readFileSync(`${oldNotebookPath}.legacy`, 'utf8')).toBe(legacyNotebook);
    expect(existsSync(oldNotebookPath)).toBe(false);
    expect(readFileSync(markdown, 'utf8')).toContain('Preserved migration prose.');
    const readNotebook = () =>
      readCanonicalNotebookPackage(
        {
          exists: async (path) => existsSync(path),
          readTextFile: async (path) => readFileSync(path, 'utf8'),
        },
        join(root, title)
      );
    const nativeNotebook = await readNotebook();
    expect(nativeNotebook.metadata.id).toBe(notebookId);
    expect(nativeNotebook.parsed.id).toBe(notebookId);
    expect(notebookMentions(nativeNotebook.parsed.content)).toEqual([
      expect.objectContaining({
        type: 'mention',
        attrs: expect.objectContaining({
          entityType: 'reference',
          referenceUri: `entity://sequence/${packageId}`,
          label: 'Legacy linked sequence',
        }),
      }),
    ]);
    const notebookPayloads = notebookPayloadPathsFromMarkdown(nativeNotebook.markdown);
    expect(notebookPayloads).toHaveLength(1);
    const payloadBytes = notebookPayloads.map((path) =>
      readFileSync(join(root, title, path), 'utf8')
    );
    const inspection = await page.evaluate(
      (documentId) =>
        window.electronAPI.fs.fileDocument({
          target: { documentId },
          operation: {
            kind: 'inspect',
            offset: 0,
            limit: 2000,
            rowOffset: 0,
            rowLimit: 20,
            columnOffset: 0,
            columnLimit: 20,
          },
        }),
      packageId
    );
    expect(inspection.documentId).toBe(packageId);
    expect(inspection.readOnly).toBe(false);
    const edited = await page.evaluate(
      (document) =>
        window.electronAPI.fs.fileDocument({
          target: { documentId: document.documentId },
          expectedRevision: document.revision,
          operation: {
            kind: 'sequence',
            command: { kind: 'replace-bases', start: 0, end: 0, bases: 'A', expectedBases: '' },
          },
        }),
      inspection
    );
    expect(edited.dirty).toBe(true);
    await page.evaluate(
      (document) =>
        window.electronAPI.fs.fileDocument({
          target: { documentId: document.documentId },
          expectedRevision: document.revision,
          operation: { kind: 'discard' },
        }),
      edited
    );
    expect(readFileSync(join(packageRoot, 'Legacy.gb'), 'utf8')).toBe(product);
    const note = page.getByTestId('file-tree-item').filter({ hasText: title }).first();
    await expect(note).toBeVisible();
    await note.dblclick();
    await expect(
      page.locator('.ProseMirror').filter({ hasText: 'Preserved migration prose.' }).first()
    ).toHaveAttribute('contenteditable', 'true');
    await screenshot(page, info, 'old-formats-after-automatic-upgrade');
    const marker = readFileSync(markerPath, 'utf8');
    const noteBytes = readFileSync(markdown, 'utf8');
    const restarted = await relaunchElectron(root, 'window');
    page = restarted.page;
    observe(page, errors);
    await page.evaluate((root) => window.__test.waitForWorkspaceReconcileIdle(root), root);
    expect(readFileSync(markerPath, 'utf8')).toBe(marker);
    expect(readFileSync(markdown, 'utf8')).toBe(noteBytes);
    expect(readFileSync(`${oldNotebookPath}.legacy`, 'utf8')).toBe(legacyNotebook);
    expect(JSON.parse(readFileSync(notebookMarker, 'utf8')).id).toBe(notebookId);
    const restartedNotebook = await readNotebook();
    expect(restartedNotebook.metadata.id).toBe(notebookId);
    expect(restartedNotebook.parsed.content).toEqual(nativeNotebook.parsed.content);
    expect(notebookPayloadPathsFromMarkdown(restartedNotebook.markdown)).toEqual(notebookPayloads);
    expect(notebookPayloads.map((path) => readFileSync(join(root, title, path), 'utf8'))).toEqual(
      payloadBytes
    );
    expect(
      await page.evaluate(
        (root) =>
          window.electronAPI.db.select<Array<{ id: string }>>(
            "SELECT e.id FROM catalog_entities e JOIN workspaces w ON w.id=e.workspace_id WHERE w.path=? AND e.type='notebook' AND e.status='active' ORDER BY e.id",
            [root]
          ),
        root
      )
    ).toEqual(notebookOwners);
    expect(legacy.git(`cat-file -t ${sourceHead}`).trim()).toBe('commit');
    await screenshot(page, info, 'old-formats-final-after-restart');
    expect(errors).toEqual([]);
  } finally {
    legacy.cleanup();
  }
});

test('startup migrates global legacy primers and imported compute results through their existing owners without manual recovery actions', async ({
  electronApp,
  page,
  relaunchElectron,
  userDataProfile,
}, info) => {
  test.setTimeout(180_000);
  const errors = observe(page);
  const rootInfo = await page.evaluate(() =>
    window.electronAPI.workspace.createEmptyWorkspace({ name: 'Legacy compute owner' })
  );
  const root = rootInfo.rootPath;
  await mount(page, root);
  const source = join(root, 'compute/boltz/legacy-run');
  mkdirSync(join(source, 'empty'), { recursive: true });
  writeFileSync(join(source, 'model.pdb'), pdb);
  writeFileSync(join(source, 'sequence.gb'), genbank('Compute'));
  writeFileSync(join(source, 'data.bin'), Buffer.from([255, 0, 128]));
  writeFileSync(join(source, '.receipt'), 'retained provider receipt');
  git(root, 'add', '-A');
  git(root, 'commit', '--allow-empty', '-m', 'Historical compute source');
  const originalCompute = inventory(source);
  const primerRows = Array.from({ length: 3 }, (_, index) => ({
    id: `automatic-legacy-primer-${index}`,
    name: `Existing primer ${index}`,
    sequence: 'ACGTTGCAAGTCCTGATCGA',
    notes: 'Original notes',
    vendor: 'Original supplier',
    stock_location: 'Original freezer',
  }));
  const statements = primerRows.map((row) => ({
    sql: 'INSERT INTO primers(id,name,sequence,length,origin,notes,vendor,stock_location,workspace_id,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,NULL,?,?)',
    params: [
      row.id,
      row.name,
      row.sequence,
      row.sequence.length,
      'import',
      row.notes,
      row.vendor,
      row.stock_location,
      1600000000000,
      1600000010000,
    ],
  }));
  statements.push({
    sql: 'INSERT INTO compute_jobs(id,provider,tool_id,settings_hash,settings_json,provider_job_ref,state,workspace_root,imported_paths_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
    params: [
      'automatic-compute-job',
      'boltz',
      'boltz-2',
      'a'.repeat(64),
      '{}',
      'legacy-run',
      'imported',
      root,
      JSON.stringify([join(source, 'model.pdb'), join(source, 'sequence.gb')]),
      1,
      1,
    ],
  });
  await nativeStatements(electronApp, statements);
  const removedReceipts = await electronApp.evaluate(({ app }, expectedProfile) => {
    const runtime = process as typeof process & { getBuiltinModule(name: string): unknown };
    const fs = runtime.getBuiltinModule('fs') as typeof import('node:fs');
    const path = runtime.getBuiltinModule('path') as typeof import('node:path');
    const profile = fs.realpathSync(app.getPath('userData'));
    if (profile !== fs.realpathSync(expectedProfile))
      throw new Error('Legacy fixture profile ownership changed.');
    return ['file-document-drafts', 'sequence-working-copies', 'notebook-working-copies'].map(
      (directory) => {
        const file = path.join(profile, directory, 'legacy-migration-v1.json');
        try {
          fs.unlinkSync(file);
          return { directory, removed: true };
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
          return { directory, removed: false };
        }
      }
    );
  }, userDataProfile.path);
  await info.attach('old-profile-draft-transfer-receipts', {
    body: JSON.stringify(removedReceipts),
    contentType: 'application/json',
  });
  await screenshot(page, info, 'historical-rows-before-startup');
  await info.attach('historical-primer-and-compute-input', {
    body: JSON.stringify({ primerRows, originalCompute }),
    contentType: 'application/json',
  });
  let reopened = await relaunchElectron(undefined, 'window');
  page = reopened.page;
  observe(page, errors);
  const primerFiles = async () =>
    page.evaluate(
      (ids) =>
        window.electronAPI.db.select<Array<{ entity_id: string; path: string }>>(
          `SELECT entity_id,path FROM catalog_entity_files WHERE status='current' AND entity_id IN (${ids.map(() => '?').join(',')}) ORDER BY entity_id`,
          ids
        ),
      primerRows.map((row) => row.id)
    );
  try {
    await expect.poll(async () => (await primerFiles()).length, { timeout: 60_000 }).toBe(3);
  } catch (original) {
    let captured = false;
    try {
      captured = await captureAutomaticMigrationFailure(
        reopened.app,
        page,
        info,
        'primers',
        original,
        {
          root,
          primerIds: primerRows.map((row) => row.id),
        }
      );
    } catch (error) {
      await info
        .attach('primers-diagnostic-capture-error', {
          body: JSON.stringify(diagnosticError(error)),
          contentType: 'application/json',
        })
        .catch(() => undefined);
    }
    if (captured) {
      const unscored = await boundedDiagnostic(() =>
        page.evaluate(() => window.electronAPI.workspace.recoverLegacyPrimerLibrary())
      );
      await info
        .attach('UNSCORED-manual-primer-owner-probe-AFTER-original-automatic-FAIL', {
          body: JSON.stringify({
            scoredAcceptance: false,
            automaticAssertionFailed: true,
            originalFailure: diagnosticError(original),
            action:
              'One diagnostic recoverLegacyPrimerLibrary call after original state capture; original assertion is always rethrown.',
            result: unscored,
          }),
          contentType: 'application/json',
        })
        .catch(() => undefined);
    }
    throw original;
  }
  const files = await primerFiles();
  const primerBytes = files.map((file) => readFileSync(file.path, 'utf8'));
  for (const [index, file] of files.entries()) {
    const artifact = JSON.parse(primerBytes[index]);
    const original = primerRows.find((row) => row.id === file.entity_id)!;
    expect(artifact).toMatchObject({
      id: original.id,
      name: original.name,
      sequence: { bases: original.sequence },
      inventory: { vendor: original.vendor, stockLocation: original.stock_location },
      recovery: { source: 'legacy' },
    });
  }
  const [journal] = await page.evaluate(() =>
    window.electronAPI.db.select<Array<{ value: string }>>(
      'SELECT value FROM settings WHERE key=?',
      ['primer_legacy_library_recovery_v1']
    )
  );
  const receipt = JSON.parse(journal.value) as {
    sourceHash: string;
    workspace: { root: string; uuid: string };
  };
  const retainedPrimers = JSON.parse(
    readFileSync(
      join(
        receipt.workspace.root,
        `.forge/recovery/legacy-primer-library-source-${receipt.sourceHash}.json`
      ),
      'utf8'
    )
  ) as { rows: Array<Record<string, unknown>> };
  for (const original of primerRows)
    expect(retainedPrimers.rows.find((row) => row.id === original.id)).toMatchObject(original);
  const paths = async () => {
    const [row] = await page.evaluate(() =>
      window.electronAPI.db.select<Array<{ imported_paths_json: string }>>(
        'SELECT imported_paths_json FROM compute_jobs WHERE id=?',
        ['automatic-compute-job']
      )
    );
    return JSON.parse(row.imported_paths_json) as string[];
  };
  try {
    await expect
      .poll(async () => (await paths()).some((path) => path.includes('Recovered compute ')), {
        timeout: 60_000,
      })
      .toBe(true);
  } catch (original) {
    try {
      await captureAutomaticMigrationFailure(reopened.app, page, info, 'compute', original, {
        root,
        primerIds: primerRows.map((row) => row.id),
      });
    } catch (error) {
      await info
        .attach('compute-diagnostic-capture-error', {
          body: JSON.stringify(diagnosticError(error)),
          contentType: 'application/json',
        })
        .catch(() => undefined);
    }
    throw original;
  }
  const imported = await paths();
  const outputRoot = imported[0]
    .split('/')
    .slice(0, imported[0].split('/').findIndex((part) => part.startsWith('Recovered compute ')) + 1)
    .join('/');
  const output = inventory(outputRoot);
  expect(Object.keys(output).some((path) => path.endsWith('.dnaforge-molecular.json'))).toBe(true);
  expect(Object.keys(output).some((path) => path.endsWith('.forge/plasmid.json'))).toBe(true);
  expect(inventory(source)).toEqual(originalCompute);
  await expect(
    page.getByRole('button', { name: 'Save library primers as files', exact: true })
  ).toHaveCount(0);
  await screenshot(page, info, 'startup-after-automatic-primer-and-compute-migration');
  reopened = await relaunchElectron(undefined, 'window');
  page = reopened.page;
  observe(page, errors);
  await expect.poll(async () => (await primerFiles()).length).toBe(3);
  expect(await paths()).toEqual(imported);
  expect(inventory(outputRoot)).toEqual(output);
  expect(inventory(source)).toEqual(originalCompute);
  for (const [index, file] of files.entries())
    expect(readFileSync(file.path, 'utf8')).toBe(primerBytes[index]);
  expect(
    await page.evaluate(() =>
      window.electronAPI.db.select<Array<{ repo_uuid: string }>>(
        "SELECT repo_uuid FROM workspaces WHERE name='Recovered primers'"
      )
    )
  ).toEqual([{ repo_uuid: receipt.workspace.uuid }]);
  await screenshot(page, info, 'startup-final-after-second-restart');
  expect(errors).toEqual([]);
  await info.attach('automatic-startup-final-identities', {
    body: JSON.stringify({
      primerFiles: files,
      recoveredPrimerWorkspace: receipt.workspace,
      computePaths: imported,
      output,
      originalCompute,
    }),
    contentType: 'application/json',
  });
});
