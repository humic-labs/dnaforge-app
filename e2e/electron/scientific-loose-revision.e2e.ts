// @electron-lane linux
import { waitForScientificSequenceIdentity } from './helpers/scientific-sequence-identity';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { parseWorkspaceIdentity } from '../../packages/core/domain-services/src/scientific-documents';
import { workspaceScopeKey } from '../../apps/desktop/src/shared/workspace-scoped-identity';
import { expect, resolveSequenceDocumentId, fileTreeItemByName } from './electron-fixtures';
import { standaloneGenBankTest as test } from './fixtures/standalone-genbank';
import { dblclickOpenableFileTreeRow } from './helpers/openable-workspace-sequence';

test('ordinary sequence Save accepts the version and edit history together and reopens exact earlier bytes', async ({
  page,
  workspace,
  relaunchElectron,
}) => {
  const errors: string[] = [];
  const observe = (window: typeof page) => {
    window.on('pageerror', (error) => errors.push(error.message));
    window.on('console', (message) => {
      if (
        message.type() === 'error' &&
        /scientific|sequence.*save|reconcile/iu.test(message.text())
      )
        errors.push(message.text());
    });
  };
  observe(page);
  const row = await waitForScientificSequenceIdentity(page, workspace.dir, workspace.gbFile);
  const identity = parseWorkspaceIdentity(workspaceScopeKey(row.repo_uuid, row.id));
  const original = readFileSync(workspace.gbFile, 'utf8');
  const bases = parseGenBankFull(original).sequence;
  const imported = await page.evaluate(
    (input) => window.electronAPI.scientificObjects.submit(input),
    {
      workspaceRoot: workspace.dir,
      request: {
        workspace: identity,
        operationId: 'enroll-sequence-save',
        expectedHead: null,
        source: {
          kind: 'documents' as const,
          entries: [
            {
              resourceId: row.documentId,
              path: basename(workspace.gbFile),
              representation: { format: 'genbank-v1', text: original },
            },
          ],
        },
      },
    }
  );
  expect(imported.delivery).toMatchObject({ kind: 'complete' });
  const accepted = await page.evaluate(
    (input) => window.electronAPI.scientificObjects.list(input),
    {
      workspaceRoot: workspace.dir,
      request: { workspace: identity },
    }
  );
  const before = accepted.entries.find((entry) => entry.resourceId === row.documentId)!;

  await dblclickOpenableFileTreeRow(fileTreeItemByName(page, basename(workspace.gbFile)));
  const documentId = await resolveSequenceDocumentId(page, workspace.gbFile);
  expect(documentId).toBe(row.documentId);
  const canvas = page.locator('[data-testid="sequence-viewer-container"] canvas').first();
  await expect(canvas).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate((id) => window.__test!.getSequenceStore().sequences[id]?.sequence, documentId)
    )
    .toBe(bases);
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await canvas.click({ position: { x: 100, y: 50 }, force: true });
  await page.evaluate((id) => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.__test!.getSequenceStore().dispatchEdit(id, { type: 'SET_CURSOR', position: 0 });
  }, documentId);
  await page.keyboard.type('AA');
  await expect
    .poll(() =>
      page.evaluate((id) => window.__test!.getSequenceStore().sequences[id]?.sequence, documentId)
    )
    .toBe('AA' + bases);
  await page.getByTestId('edit-mode-save-btn').click();
  await expect
    .poll(() =>
      page.evaluate((id) => window.__test!.getSequenceStore().dirtyPaths[id] === true, documentId)
    )
    .toBe(false);
  const current = await page.evaluate((input) => window.electronAPI.scientificObjects.list(input), {
    workspaceRoot: workspace.dir,
    request: { workspace: identity },
  });
  expect(current.head).not.toBe(accepted.head);
  expect(current.entries.find((entry) => entry.resourceId === documentId)?.document).toMatchObject({
    bases: 'AA' + bases,
  });
  expect(parseGenBankFull(readFileSync(workspace.gbFile, 'utf8')).sequence).toBe('AA' + bases);
  const events = await page.evaluate(
    (id) =>
      window.electronAPI.db.select<{ payload: string }>(
        "SELECT payload FROM catalog_entity_events WHERE entity_id = ? AND event_type = 'sequence_edit_transition_v1'",
        [id]
      ),
    documentId
  );
  expect(events).toHaveLength(1);
  expect(JSON.parse(events[0].payload)).toMatchObject({
    transition: {
      beforeLength: bases.length,
      afterLength: bases.length + 2,
      operations: [{ kind: 'insert', at: 0, length: 2 }],
    },
  });
  expect(events[0].payload).not.toContain(bases);

  writeFileSync(workspace.gbFile, original);
  const reopened = await relaunchElectron();
  observe(reopened);
  const historical = await reopened.evaluate(
    (input) => window.electronAPI.scientificObjects.read(input),
    {
      workspaceRoot: workspace.dir,
      request: {
        workspace: identity,
        resourceId: documentId,
        revisionId: before.revisionId,
      },
    }
  );
  expect(historical?.representation?.text).toBe(original);
  expect(
    (
      await reopened.evaluate((input) => window.electronAPI.scientificObjects.list(input), {
        workspaceRoot: workspace.dir,
        request: { workspace: identity },
      })
    ).head
  ).toBe(current.head);
  await dblclickOpenableFileTreeRow(fileTreeItemByName(reopened, basename(workspace.gbFile)));
  await expect(reopened.getByTestId('sequence-viewer-container')).toBeVisible();
  await expect
    .poll(() =>
      reopened.evaluate(
        (id) => window.__test!.getSequenceStore().sequences[id]?.sequence,
        documentId
      )
    )
    .toBe('AA' + bases);
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(original);
  expect(
    await reopened.evaluate(
      (id) => window.__test!.getSequenceStore().acceptedRevisions[id].resourceRevisionId,
      documentId
    )
  ).toBe(current.entries.find((entry) => entry.resourceId === documentId)?.revisionId);
  expect(errors).toEqual([]);
});
