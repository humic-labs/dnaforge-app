// @electron-lane macos-gpu
import { chmodSync, existsSync, readFileSync, writeFileSync, rmSync, statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, basename, dirname, relative } from 'node:path';
import { execFileSync } from 'node:child_process';
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import {
  parseSequencePackageDocument,
  sequencePackageMetaPaths,
} from '../../apps/desktop/src/db/sequence-package';
import type { CatalogFileBindingRow } from '../../apps/desktop/src/shared/catalog-binding';
import { sequenceDisplayName } from '../../apps/desktop/src/shared/sequence-presentation';
import { assertCanvasHasContentEventually } from '../helpers/canvas-pixel-assertions';
import {
  currentFixtureSequenceBinding,
  enterFixtureSequenceEditMode,
} from './helpers/sequence-save-fixture';

test('@tripwire saved sequence survives real Git failure; Retry history commits once and reopens the captured revision', async ({
  page,
  workspace,
}) => {
  const opened = await page.evaluate(
    async (path) => window.__test!.openFileAndGetDocument(path),
    workspace.gbFile
  );
  if (!opened) throw new Error('Native sequence did not open');
  const documentId = opened.documentId;
  await expect(page.getByTestId('sequence-loaded')).toHaveAttribute('data-document-id', documentId);
  await assertCanvasHasContentEventually(page, 'sequence-viewer-container', {
    canvasSelector: 'canvas[data-testid="sequence-canvas-main"]',
  });
  await page.getByTestId('sequence-edit-button').click();
  const canvas = page.getByTestId('sequence-canvas-interactive');
  await canvas.click({ position: { x: 100, y: 50 }, force: true });
  await page.keyboard.type('AATT');
  const captured = await page.evaluate(
    (id) => window.__test!.getSequenceStore().captureForSave(id),
    documentId
  );
  if (!captured) throw new Error('No edited native capture');
  const original = readFileSync(workspace.gbFile, 'utf8');
  const log = () =>
    execFileSync('git', ['log', '--format=%H'], { cwd: workspace.dir, encoding: 'utf8' })
      .trim()
      .split('\n');
  const before = log();
  const configuredAuthor = execFileSync('git', ['show', '-s', '--format=%an <%ae>'], {
    cwd: workspace.dir,
    encoding: 'utf8',
  }).trim();
  const events = () =>
    page.evaluate(
      async (id) =>
        window.electronAPI.db.select(
          "SELECT id FROM catalog_entity_events WHERE entity_id=? AND event_type='sequence_edit_transition_v1'",
          [id]
        ),
      documentId
    );
  const lock = join(workspace.dir, '.git', 'index.lock');
  writeFileSync(lock, '', { flag: 'wx' });
  try {
    await page.getByTestId('edit-mode-save-btn').click();
    await expect(page.getByTestId('sequence-history-recovery')).toContainText(
      'Sequence saved. Its Git history needs a retry.'
    );
    await expect(page.getByTestId('edit-mode-bar')).toHaveCount(0);
    expect(log()).toEqual(before);
    const saved = readFileSync(workspace.gbFile, 'utf8');
    expect(saved).not.toBe(original);
    expect(
      await page.evaluate((id) => window.__test!.getSequenceStore().isDirty(id), documentId)
    ).toBe(false);
    const receipts = await events();
    expect(receipts).toHaveLength(1);
    await page
      .getByRole('button', {
        name: `Close ${sequenceDisplayName(basename(workspace.gbFile))}`,
        exact: true,
      })
      .click();
    await expect(page.getByTestId('sequence-loaded')).toHaveCount(0);
    await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
    await expect(page.getByTestId('sequence-loaded')).toHaveAttribute(
      'data-document-id',
      documentId
    );
    await expect(page.getByTestId('sequence-history-retry')).toBeVisible();
    rmSync(lock);
    await page.getByTestId('sequence-history-retry').click();
    try {
      await expect(page.getByTestId('sequence-history-recovery')).toHaveCount(0);
    } catch (error) {
      const state = await page.evaluate(async (id) => {
        const store = window.__test!.getSequenceStore();
        const shell = window.electronAPI.shell;
        const gitReadLifecycle =
          'getGitReadLifecycleSnapshot' in shell &&
          typeof shell.getGitReadLifecycleSnapshot === 'function'
            ? await shell.getGitReadLifecycleSnapshot()
            : { status: 'unavailable' };
        return {
          documentId: id,
          recoveryText:
            document.querySelector('[data-testid="sequence-history-recovery"]')?.textContent ??
            null,
          retryDisabled:
            document
              .querySelector('[data-testid="sequence-history-retry"]')
              ?.hasAttribute('disabled') ?? null,
          loadedSequence: store.getSequence(id)?.sequence,
          dirty: store.isDirty(id),
          gitReadLifecycle,
        };
      }, documentId);
      await test.info().attach('history-retry-failure-state.json', {
        body: Buffer.from(
          JSON.stringify(
            {
              state,
              beforeCommits: before,
              currentCommits: log(),
              savedSha256: createHash('sha256').update(saved).digest('hex'),
              currentSha256: createHash('sha256')
                .update(readFileSync(workspace.gbFile))
                .digest('hex'),
              gitIndexSha256: createHash('sha256')
                .update(readFileSync(join(workspace.dir, '.git', 'index')))
                .digest('hex'),
            },
            null,
            2
          )
        ),
        contentType: 'application/json',
      });
      throw error;
    }
    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(saved);
    const [retryCommit, ...priorHistory] = log();
    expect(priorHistory).toEqual(before);
    expect(
      execFileSync('git', ['show', '-s', '--format=%an <%ae>', retryCommit], {
        cwd: workspace.dir,
        encoding: 'utf8',
      }).trim()
    ).toBe(configuredAuthor);
    expect(await events()).toEqual(receipts);
    expect(
      execFileSync('git', ['show', `${retryCommit}:${relative(workspace.dir, workspace.gbFile)}`], {
        cwd: workspace.dir,
        encoding: 'utf8',
      })
    ).toBe(saved);
    await page
      .getByRole('button', {
        name: `Close ${sequenceDisplayName(basename(workspace.gbFile))}`,
        exact: true,
      })
      .click();
    await expect(page.getByTestId('sequence-loaded')).toHaveCount(0);
    await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
    try {
      await expect(page.getByTestId('sequence-loaded')).toHaveAttribute(
        'data-document-id',
        documentId
      );
    } catch (error) {
      const state = await page.evaluate(
        async (id) => ({
          panels: window.__test!.getCanvasStore().panels,
          sequence: window.__test!.getSequenceStore().getSequence(id),
          files: await window.electronAPI.db.select(
            'SELECT entity_id, path, status FROM catalog_entity_files WHERE entity_id=?',
            [id]
          ),
        }),
        documentId
      );
      await test.info().attach('native-reopen-state.json', {
        body: Buffer.from(JSON.stringify(state, null, 2)),
        contentType: 'application/json',
      });
      throw error;
    }
    expect(
      await page.evaluate(
        (id) => window.__test!.getSequenceStore().getSequence(id)?.sequence,
        documentId
      )
    ).toBe(captured.sequence.sequence);
    const committedSubject = execFileSync('git', ['show', '-s', '--format=%s', retryCommit], {
      cwd: workspace.dir,
      encoding: 'utf8',
    }).trim();
    expect(committedSubject).toContain('Auto-save');
    await page.getByTestId('toolbar-git-history').click();
    const productDirectory = dirname(workspace.gbFile);
    if (productDirectory !== workspace.dir) {
      const marker = sequencePackageMetaPaths(productDirectory).find(existsSync);
      if (!marker) throw new Error('The saved document has no published package marker');
      const published = parseSequencePackageDocument(readFileSync(marker, 'utf8'));
      expect(published.id).toBe(documentId);
      const revision = published.versionHistory.revisions.find(
        (row) => row.id === published.versionHistory.headId
      );
      expect(revision?.kind).toBe('sequence-save');
      if (!revision) throw new Error('The saved document has no current revision');
      expect(readFileSync(join(productDirectory, revision.productSnapshot.path), 'utf8')).toBe(
        saved
      );
      await expect(page.getByTestId(`history-revision-${revision.id}`)).toContainText(
        'Sequence saved'
      );
    } else {
      await expect(page.getByText('Auto-save', { exact: false }).first()).toBeVisible();
    }
    expect(log()).toEqual([retryCommit, ...before]);
  } finally {
    rmSync(lock, { force: true });
  }
});

test('ordinary Save retains a missing-binding draft and recovers the same captured document', async ({
  page,
  workspace,
}) => {
  const opened = await page.evaluate(
    async (path) => window.__test!.openFileAndGetDocument(path),
    workspace.gbFile
  );
  if (!opened) throw new Error('Native sequence did not open');
  const id = opened.documentId;
  await expect(page.getByTestId('sequence-loaded')).toHaveAttribute('data-document-id', id);
  const binding = await currentFixtureSequenceBinding(page, workspace.dir, workspace.gbFile);
  expect(binding.entity_id).toBe(id);
  const original = readFileSync(workspace.gbFile, 'utf8');
  await enterFixtureSequenceEditMode(page, id);
  await page
    .getByTestId('sequence-canvas-interactive')
    .click({ position: { x: 100, y: 50 }, force: true });
  await page.keyboard.type('TTAA');
  const capture = await page.evaluate(
    (id) => window.__test!.getSequenceStore().captureForSave(id),
    id
  );
  const bindings = await page.evaluate(
    async ({ id, path }) => {
      const original = await window.electronAPI.db.select<CatalogFileBindingRow[]>(
        "SELECT * FROM catalog_entity_files WHERE entity_id=? AND path=? AND status='current'",
        [id, path]
      );
      const missing = await window.electronAPI.db.setCatalogFileState(
        path,
        'missing',
        'native-save-recovery-fixture'
      );
      if (original.length !== 1 || missing?.entity_id !== id || missing.status !== 'missing')
        throw new Error('The intended current file binding was not removed.');
      return original;
    },
    { id, path: binding.path }
  );
  await page.getByTestId('edit-mode-save-btn').click();
  await expect(page.getByTestId('toast-error').filter({ hasText: "Couldn't save" })).toBeVisible();
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(original);
  expect(await page.evaluate((id) => window.__test!.getSequenceStore().isDirty(id), id)).toBe(true);
  await page.evaluate(
    async ({ bindings, workspaceRoot }) => {
      for (const binding of bindings) {
        const restored = await window.electronAPI.db.bindCatalogEntityFile({
          entityId: binding.entity_id,
          path: binding.path,
          workspaceRoot,
          fileKind: binding.file_kind,
          contentHash: binding.content_hash,
          status: binding.status,
        });
        if (restored.id !== binding.id || restored.status !== binding.status)
          throw new Error('The captured file binding was not restored.');
      }
    },
    { bindings, workspaceRoot: workspace.dir }
  );
  await page.getByTestId('edit-mode-save-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).toHaveCount(0);
  expect(
    await page.evaluate((id) => window.__test!.getSequenceStore().getSequence(id)?.sequence, id)
  ).toBe(capture?.sequence.sequence);
  expect(await page.evaluate((id) => window.__test!.getSequenceStore().isDirty(id), id)).toBe(
    false
  );
  await page
    .getByRole('button', {
      name: `Close ${sequenceDisplayName(basename(workspace.gbFile))}`,
      exact: true,
    })
    .click();
  await expect(page.getByTestId('sequence-loaded')).toHaveCount(0);
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  await expect(page.getByTestId('sequence-loaded')).toHaveAttribute('data-document-id', id);
  expect(
    await page.evaluate((id) => window.__test!.getSequenceStore().getSequence(id)?.sequence, id)
  ).toBe(capture?.sequence.sequence);
});

test('native write denial leaves ordinary edits recoverable without a partial write', async ({
  page,
  workspace,
}) => {
  const opened = await page.evaluate(
    async (path) => window.__test!.openFileAndGetDocument(path),
    workspace.gbFile
  );
  if (!opened) throw new Error('Native sequence did not open');
  await expect(page.getByTestId('sequence-loaded')).toHaveAttribute(
    'data-document-id',
    opened.documentId
  );
  const original = readFileSync(workspace.gbFile, 'utf8');
  await enterFixtureSequenceEditMode(page, opened.documentId);
  await page
    .getByTestId('sequence-canvas-interactive')
    .click({ position: { x: 100, y: 50 }, force: true });
  await page.keyboard.type('AATT');
  const save = page.getByTestId('edit-mode-save-btn');
  await expect(save).toBeEnabled();
  const productDirectory = dirname(workspace.gbFile);
  const mode = statSync(productDirectory).mode & 0o7777;
  chmodSync(productDirectory, mode & ~0o222);
  try {
    await save.click();
    await expect(
      page.getByTestId('toast-error').filter({ hasText: "Couldn't save" })
    ).toContainText('Check its write permission.');
    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(original);
    expect(
      await page.evaluate((id) => window.__test!.getSequenceStore().isDirty(id), opened.documentId)
    ).toBe(true);
  } finally {
    chmodSync(productDirectory, mode);
  }
  await page.getByTestId('edit-mode-save-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).toHaveCount(0);
  expect(readFileSync(workspace.gbFile, 'utf8')).not.toBe(original);
});
