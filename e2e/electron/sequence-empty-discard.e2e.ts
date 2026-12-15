// @electron-lane macos-gpu
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import type { CatalogFileBindingRow } from '../../apps/desktop/src/shared/catalog-binding';
import { getRuntimeSourceFingerprint } from '../../apps/desktop/src/main/build-source-fingerprint';
import { currentFixtureSequenceBinding } from './helpers/sequence-save-fixture';
import { gitDiffSha256 } from './helpers/git-diff-sha256';
import { ELECTRON_APPLICATION_ROOT } from './helpers/electron-application-paths';
import { test as electronTest, expect, fileTreeItemByName } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';

const EMPTY_GENBANK = `LOCUS       empty_sequence               0 bp    DNA     linear
DEFINITION  Empty sequence editing regression.
FEATURES             Location/Qualifiers
ORIGIN
//
`;

const test = electronTest.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'empty-sequence-discard' });
    writeFileSync(workspace.gbFile, EMPTY_GENBANK);
    workspace.git('add .');
    workspace.git('commit -m "Empty sequence fixture"');
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

test('failed Save retains an empty-sequence draft; dirty close prompts and Discard restores a clean empty entry', async ({
  page,
  workspace,
}, info) => {
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  const binding = await currentFixtureSequenceBinding(page, workspace.dir, workspace.gbFile);
  const documentId = binding.entity_id;
  const editor = page.getByTestId('sequence-loaded');
  await expect(editor).toHaveAttribute('data-document-id', documentId);
  const tabId = await page.evaluate(
    (id) =>
      window
        .__test!.getCanvasState()
        .panels.flatMap((panel) => panel.tabs)
        .find((tab) => tab.type === 'sequence' && tab.entityId === id)?.id ?? null,
    documentId
  );
  if (!tabId) throw new Error('The opened sequence document has no tab.');
  const tab = page.getByTestId(`tab-${tabId}`);
  const repo = resolve('.');
  const captureSource = async () => ({
    root: repo,
    commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim(),
    diffSha256: await gitDiffSha256(repo),
    recipeSha256: createHash('sha256')
      .update(readFileSync(resolve(repo, 'e2e/electron/sequence-empty-discard.e2e.ts')))
      .digest('hex'),
    buildSourceFingerprint: getRuntimeSourceFingerprint(ELECTRON_APPLICATION_ROOT, 'test'),
  });
  const source = await captureSource();
  let bindingRemoval: CatalogFileBindingRow | null = null;
  let reopenedDocumentId: string | null = null;
  const capture = async (stage: string) => {
    expect(await captureSource()).toEqual(source);
    const state = await page.evaluate((id) => {
      const store = window.__test!.getSequenceStore();
      return {
        documentId: id,
        sequence: store.sequences[id]?.sequence ?? null,
        savedSequence: store.savedSequences[id]?.sequence ?? null,
        dirty: store.isDirty(id),
        editModeBarCount: document.querySelectorAll('[data-testid="edit-mode-bar"]').length,
        theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
        devicePixelRatio: window.devicePixelRatio,
        viewport: { width: window.innerWidth, height: window.innerHeight },
      };
    }, documentId);
    const imagePath = info.outputPath(`${stage}.png`);
    const image = await page.screenshot({
      path: imagePath,
      animations: 'disabled',
      scale: 'device',
    });
    expect(await captureSource()).toEqual(source);
    const receiptPath = info.outputPath(`${stage}.json`);
    writeFileSync(
      receiptPath,
      JSON.stringify(
        {
          source,
          stage,
          state,
          bindingRemoval,
          reopenedDocumentId,
          fileSha256: createHash('sha256').update(readFileSync(workspace.gbFile)).digest('hex'),
          image: `${stage}.png`,
          sha256: createHash('sha256').update(image).digest('hex'),
          capturedAt: new Date().toISOString(),
        },
        null,
        2
      ) + '\n'
    );
    await info.attach(`${stage}-image`, { path: imagePath, contentType: 'image/png' });
    await info.attach(`${stage}-receipt`, { path: receiptPath, contentType: 'application/json' });
  };
  const canvas = page.getByTestId('sequence-canvas-interactive');
  await canvas.click({ position: { x: 100, y: 50 }, force: true });
  await page.keyboard.type('ACGT');
  await expect
    .poll(() =>
      page.evaluate((id) => window.__test!.getSequenceStore().sequences[id]?.sequence, documentId)
    )
    .toBe('ACGT');

  await capture('bound-dirty-before-fault');
  bindingRemoval = await page.evaluate(
    (path) =>
      window.electronAPI.db.setCatalogFileState(path, 'missing', 'native-save-recovery-fixture'),
    binding.path
  );
  expect(bindingRemoval?.entity_id).toBe(documentId);
  expect(bindingRemoval?.status).toBe('missing');
  await capture('current-binding-removed');
  await page.getByTestId('edit-mode-save-btn').click();
  const errorToast = page.getByTestId('toast-error').filter({ hasText: "Couldn't save" });
  await expect(errorToast).toContainText('Try saving again, or discard your changes.');
  await expect(errorToast).not.toContainText('fs:saveSequenceDocument');
  await expect(errorToast).not.toContainText('catalog');
  await expect(errorToast).not.toContainText(workspace.dir);
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(EMPTY_GENBANK);
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await capture('failed-save-retained-draft');
  await tab.hover();
  await page.getByTestId(`tab-close-${tabId}`).click();
  await expect(page.getByRole('button', { name: "Don't Save", exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await capture('dirty-close-canceled');
  await page.getByTestId('edit-mode-discard-btn').click();
  await capture('discard-observed');
  await expect(page.getByTestId('edit-mode-bar')).toHaveCount(0);
  await expect(errorToast).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(
        (id) => ({
          sequence: window.__test!.getSequenceStore().sequences[id]?.sequence,
          dirty: window.__test!.getSequenceStore().isDirty(id),
        }),
        documentId
      )
    )
    .toEqual({ sequence: '', dirty: false });
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(EMPTY_GENBANK);
  await capture('discard-empty-baseline-confirmed');
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await canvas.click({ position: { x: 100, y: 50 }, force: true });
  await page.keyboard.type('A');
  await page.getByTestId('edit-mode-discard-btn').click();
  await capture('second-discard-observed');
  await expect(page.getByTestId('edit-mode-bar')).toHaveCount(0);
  await expect
    .poll(() =>
      page.evaluate(
        (id) => ({
          sequence: window.__test!.getSequenceStore().sequences[id]?.sequence,
          dirty: window.__test!.getSequenceStore().isDirty(id),
        }),
        documentId
      )
    )
    .toEqual({ sequence: '', dirty: false });
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(EMPTY_GENBANK);
  await capture('second-discard-empty-baseline-confirmed');
  await tab.hover();
  await page.getByTestId(`tab-close-${tabId}`).click();
  await expect(page.getByTestId('sequence-loaded')).toHaveCount(0);
  await expect(page.getByRole('button', { name: "Don't Save", exact: true })).toHaveCount(0);
  await capture('clean-close');
  await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
  await expect(editor).toHaveAttribute('data-document-id', documentId);
  reopenedDocumentId = await editor.getAttribute('data-document-id');
  await capture('reopen-observed');
  expect(reopenedDocumentId).toBe(documentId);
  await expect
    .poll(() =>
      page.evaluate(
        (id) => ({
          sequence: window.__test!.getSequenceStore().sequences[id]?.sequence,
          dirty: window.__test!.getSequenceStore().isDirty(id),
        }),
        documentId
      )
    )
    .toEqual({ sequence: '', dirty: false });
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(EMPTY_GENBANK);
  await capture('reopened-empty-confirmed');
});
