// @electron-lane linux
import { jsonAttachment } from '../helpers/test-attachments';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  serializeSequenceForInPlaceSave,
  parseGenBankFull,
  type AnnotatedSequence,
} from '@waypoint/sequence-utils';
import { test, expect } from './electron-fixtures';
import { setWorkspaceSyncRoleFixture } from './helpers/native-fixture-sql';

function sequence(id: string, bases: string): AnnotatedSequence {
  return {
    id,
    name: 'Viewer sequence save',
    sequence: bases,
    length: bases.length,
    circular: false,
    annotations: [],
  };
}

test('native sequence save refuses viewers and honors offline editor promotion', async ({
  page,
  electronApp,
}, info) => {
  const name = 'viewer-save-authority.gb';
  const managed = await page.evaluate(async (projectName) => {
    const project = await window.electronAPI.workspace.createEmptyWorkspace({ name: projectName });
    return { repoPath: project.rootPath };
  }, 'Shared viewer sequence save');
  const imported = await page.evaluate(
    (input) => window.electronAPI.workspace.importSequenceFromContent(input),
    {
      targetRoot: managed.repoPath,
      relativePath: name,
      content: serializeSequenceForInPlaceSave(sequence('fixture', 'AACC'), name),
      collisionPolicy: 'refuse' as const,
    }
  );
  if (imported.kind !== 'imported')
    throw new Error(`Native sequence fixture import refused: ${JSON.stringify(imported)}`);
  expect(imported.packageRoots).toHaveLength(1);
  const path = imported.packageProductPaths[0];
  const packageRoot = imported.packageRoots[0];
  await page.evaluate(async (root) => {
    await window.__test.openWorkspaceFolder(root);
    const bridge = window.__test as typeof window.__test & {
      reconcileWorkspaceRootForTest(root: string): Promise<unknown>;
    };
    await bridge.reconcileWorkspaceRootForTest(root);
  }, managed.repoPath);
  const binding = await page.evaluate(async (path) => {
    const rows = await window.electronAPI.db.select<Array<{ id: string; workspaceId: number }>>(
      `
      SELECT e.id, f.workspace_id AS workspaceId FROM catalog_entities e
      JOIN catalog_entity_files f ON f.entity_id=e.id
      WHERE f.path=? AND f.status='current' AND e.type='sequence' AND e.status='active'`,
      [path]
    );
    if (rows.length !== 1)
      throw new Error('Fixture requires one actual native sequence catalog owner.');
    return rows[0];
  }, packageRoot);
  const [owner] = await page.evaluate(
    (root) =>
      window.electronAPI.db.select<Array<{ id: number }>>(
        'SELECT id FROM workspaces WHERE path=?',
        [root]
      ),
    managed.repoPath
  );
  expect(owner?.id).toBe(binding.workspaceId);
  await setWorkspaceSyncRoleFixture(electronApp, {
    workspaceRoot: managed.repoPath,
    role: 'viewer',
    sharedWithOthers: true,
  });
  const draft = {
    documentId: binding.id,
    sourcePath: path,
    capture: {
      sequence: sequence(binding.id, 'AATTCC'),
      draftBaseline: { sequence: 'AACC', length: 4, circular: false },
      draftSequence: 'AATTCC',
      insertedRanges: [{ start: 2, end: 4 }],
      deletedRanges: [],
      substitutedRanges: [],
      draftLineageId: randomUUID(),
    },
  };
  const before = readFileSync(path, 'utf8');
  type CatalogEvent = {
    id: string;
    event_type: string;
    actor: string;
    summary: string | null;
    payload: string | null;
  };
  const isCatalogReconcileRegistration = (event: CatalogEvent) =>
    event.event_type === 'entity_registered' &&
    event.actor === 'system' &&
    event.summary === 'Catalog entity registration reconciled' &&
    event.payload === null;
  const events = async () =>
    (
      await page.evaluate(
        (id) =>
          window.electronAPI.db.select<CatalogEvent[]>(
            'SELECT * FROM catalog_entity_events WHERE entity_id=? ORDER BY id',
            [id]
          ),
        binding.id
      )
    ).filter((event) => !isCatalogReconcileRegistration(event));
  const beforeEvents = await events();
  const denied = await page.evaluate(async (input) => {
    try {
      return { kind: 'returned', value: await window.electronAPI.fs.saveSequenceDocument(input) };
    } catch (error) {
      return { kind: 'refused', message: String(error) };
    }
  }, draft);
  expect(denied).toMatchObject({
    kind: 'refused',
    message: expect.stringContaining('This shared project is view only.'),
  });
  expect(readFileSync(path, 'utf8')).toBe(before);
  expect(await events()).toEqual(beforeEvents);
  await setWorkspaceSyncRoleFixture(electronApp, {
    workspaceRoot: managed.repoPath,
    role: 'editor',
  });
  const accepted = await page.evaluate(
    (input) => window.electronAPI.fs.saveSequenceDocument(input),
    draft
  );
  expect(accepted).toMatchObject({ status: 'saved', lineage: 'recorded' });
  expect(parseGenBankFull(readFileSync(path, 'utf8')).sequence).toBe('AATTCC');
  const savedEvents = await events();
  expect(savedEvents).toHaveLength(beforeEvents.length + 1);
  expect(
    savedEvents.filter((event) => !beforeEvents.some((prior) => prior.id === event.id))
  ).toEqual([
    expect.objectContaining({ event_type: 'sequence_edit_transition_v1', actor: 'user' }),
  ]);
  await info.attach(
    'viewer-sequence-save-authority',
    jsonAttachment(
      {
        denied,
        accepted,
        scope:
          'synthetic persisted role; actual native sequence save IPC, owner and lineage; no Cloud authorization or release claim',
      },
      2
    )
  );
});
