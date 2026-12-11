// @electron-lane linux
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test, expect } from './electron-fixtures';
import { setWorkspaceSyncRoleFixture } from './helpers/native-fixture-sql';
import {
  parseSequencePackageDocument,
  sequencePackagePaths,
} from '../../apps/desktop/src/db/sequence-package';
import { jsonAttachment } from '../helpers/test-attachments';

const sha = (content: string) => `sha256:${createHash('sha256').update(content).digest('hex')}`;

test('native package metadata attachments and restore refuse viewers while previews remain readable', async ({
  page,
  electronApp,
}, info) => {
  test.setTimeout(120_000);
  const managed = await page.evaluate(async (projectName) => {
    const project = await window.electronAPI.workspace.createEmptyWorkspace({ name: projectName });
    return { repoPath: project.rootPath };
  }, 'Shared viewer package publications');
  const imported = await page.evaluate(
    (targetRoot) =>
      window.electronAPI.workspace.importSequenceFromContent({
        targetRoot,
        relativePath: 'publication.fna',
        content: '>publication\nAACCGGTTAACCGGTT\n',
        collisionPolicy: 'refuse',
      }),
    managed.repoPath
  );
  if (imported.kind !== 'imported')
    throw new Error(`Native package fixture import refused: ${JSON.stringify(imported)}`);
  expect(imported.packageRoots).toHaveLength(1);
  const packageRoot = imported.packageRoots[0];
  const markerPath = sequencePackagePaths(packageRoot).metaPath;
  const read = () => readFileSync(markerPath, 'utf8');
  const initial = parseSequencePackageDocument(read());
  const productPath = sequencePackagePaths(packageRoot, {
    productFile: initial.product.file,
  }).productPath;
  const product = readFileSync(productPath, 'utf8');
  await page.evaluate(async (root) => {
    await window.__test.openWorkspaceFolder(root);
    const bridge = window.__test as typeof window.__test & {
      reconcileWorkspaceRootForTest(root: string): Promise<unknown>;
    };
    await bridge.reconcileWorkspaceRootForTest(root);
  }, managed.repoPath);
  const catalogOwners = await page.evaluate(
    (path) =>
      window.electronAPI.db.select<Array<{ id: string }>>(
        `SELECT e.id FROM catalog_entities e
       JOIN catalog_entity_files f ON f.entity_id=e.id
       WHERE f.path=? AND f.status='current' AND e.type='sequence' AND e.status='active'`,
        [path]
      ),
    packageRoot
  );
  expect(catalogOwners).toEqual([{ id: initial.id }]);
  await setWorkspaceSyncRoleFixture(electronApp, {
    workspaceRoot: managed.repoPath,
    role: 'viewer',
    sharedWithOthers: true,
  });
  const role = (access: 'viewer' | 'editor') =>
    setWorkspaceSyncRoleFixture(electronApp, { workspaceRoot: managed.repoPath, role: access });
  const metadata = {
    document: { kind: 'managed-sequence' as const, packageId: initial.id, packageRoot },
    expectedMarkerSha256: sha(read()),
    operationId: randomUUID(),
    proposed: { name: 'Promoted metadata', entity: initial.entity },
  };
  const before = read();
  const metadataDenial = await page.evaluate(async (input) => {
    try {
      return {
        kind: 'accepted',
        value: await window.electronAPI.fs.publishSequenceMetadataRevision(input),
      };
    } catch (error) {
      return { kind: 'refused', message: String(error) };
    }
  }, metadata);
  expect(metadataDenial).toMatchObject({
    kind: 'refused',
    message: expect.stringContaining('This shared project is view only.'),
  });
  expect(read()).toBe(before);
  expect(readFileSync(productPath, 'utf8')).toBe(product);
  await role('editor');
  const metadataAccepted = await page.evaluate(
    (input) => window.electronAPI.fs.publishSequenceMetadataRevision(input),
    metadata
  );
  expect(metadataAccepted.revisionId).toBeTruthy();
  expect(parseSequencePackageDocument(read()).name).toBe('Promoted metadata');
  await role('viewer');
  const attachment = {
    workspaceRoot: managed.repoPath,
    packageRoot,
    packageId: initial.id,
    expectedMarkerSha256: sha(read()),
    expectedProductSha256: sha(readFileSync(productPath, 'utf8')),
    operationId: randomUUID(),
    mutation: {
      kind: 'attach' as const,
      attachmentId: randomUUID(),
      memberId: randomUUID(),
      fileName: 'permission-notes.txt',
      createdAt: new Date().toISOString(),
    },
  };
  const attachmentBefore = read();
  const attachmentDenial = await page.evaluate(async (input) => {
    try {
      return {
        kind: 'accepted',
        value: await window.electronAPI.fs.publishSequenceUserAttachmentMutation({
          ...input,
          mutation: { ...input.mutation, content: new Uint8Array([65, 67, 71, 84]) },
        }),
      };
    } catch (error) {
      return { kind: 'refused', message: String(error) };
    }
  }, attachment);
  expect(attachmentDenial).toMatchObject({
    kind: 'refused',
    message: expect.stringContaining('This shared project is view only.'),
  });
  expect(read()).toBe(attachmentBefore);
  expect(readFileSync(productPath, 'utf8')).toBe(product);
  await role('editor');
  const attachmentAccepted = await page.evaluate(
    (input) =>
      window.electronAPI.fs.publishSequenceUserAttachmentMutation({
        ...input,
        mutation: { ...input.mutation, content: new Uint8Array([65, 67, 71, 84]) },
      }),
    attachment
  );
  expect(attachmentAccepted.revisionId).toBeTruthy();
  expect(parseSequencePackageDocument(read()).userAttachments).toHaveProperty(
    attachment.mutation.attachmentId
  );
  await role('viewer');
  const current = parseSequencePackageDocument(read());
  const originalRevision = current.versionHistory.revisions.find(
    (revision) => revision.parentId === null
  );
  if (!originalRevision) throw new Error('Restore fixture requires its actual root revision.');
  const restore = {
    workspaceRoot: managed.repoPath,
    packageRoot,
    packageId: initial.id,
    selections: [{ itemId: 'name', revisionId: originalRevision.id }],
  };
  const preview = await page.evaluate(
    (input) => window.electronAPI.fs.previewSequenceRestore(input),
    restore
  );
  expect(preview.blockers).toEqual([]);
  expect(preview.changedItems).toContain('name');
  const apply = {
    ...restore,
    previewFingerprint: preview.previewFingerprint,
    operationId: randomUUID(),
  };
  const restoreBefore = read();
  const restoreDenial = await page.evaluate(async (input) => {
    try {
      return { kind: 'accepted', value: await window.electronAPI.fs.applySequenceRestore(input) };
    } catch (error) {
      return { kind: 'refused', message: String(error) };
    }
  }, apply);
  expect(restoreDenial).toMatchObject({
    kind: 'refused',
    message: expect.stringContaining('This shared project is view only.'),
  });
  expect(read()).toBe(restoreBefore);
  expect(readFileSync(productPath, 'utf8')).toBe(product);
  await role('editor');
  const restoreAccepted = await page.evaluate(
    (input) => window.electronAPI.fs.applySequenceRestore(input),
    apply
  );
  expect(restoreAccepted.revisionId).toBeTruthy();
  expect(parseSequencePackageDocument(read()).name).toBe(initial.name);
  expect(readFileSync(productPath, 'utf8')).toBe(product);
  await info.attach(
    'viewer-package-publications',
    jsonAttachment(
      {
        metadataDenial,
        metadataAccepted,
        attachmentDenial,
        attachmentAccepted,
        restoreDenial,
        restoreAccepted,
        scope:
          'synthetic persisted roles; actual native metadata, attachment, preview and restore publishers; accepted-assembly gate has separate real-IPC unit coverage; no Cloud authorization or release claim',
      },
      2
    )
  );
});
