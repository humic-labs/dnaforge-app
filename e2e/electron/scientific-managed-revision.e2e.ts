// @electron-lane linux
import { waitForScientificSequenceIdentity } from './helpers/scientific-sequence-identity';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { parseWorkspaceIdentity } from '../../packages/core/domain-services/src/scientific-documents';
import { workspaceScopeKey } from '../../apps/desktop/src/shared/workspace-scoped-identity';
import {
  parseSequencePackageDocument,
  fromPackageRelative,
  sequencePackagePaths,
} from '../../apps/desktop/src/db/sequence-package';
import { SEQUENCE_PACKAGE_FORMAT_VERSION } from '../../apps/desktop/src/db/sequence-package-contract';
import { scientificIdentityPath } from '../../packages/core/scientific-objects/src/workspace';
import { expect, fileTreeItemByName } from './electron-fixtures';
import { standaloneGenBankTest as test } from './fixtures/standalone-genbank';
import { openRootAddPicker } from './helpers/explorer-add-picker';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { callStdioTool, getApiUrl, waitForSidecar } from './helpers/accepted-assembly-mcp';
import { waitForWorkspaceReconciliation } from './helpers/renderer-workspace-mount';

test('ordinary managed sequence Save accepts matching package metadata and edit history before publishing owned Git paths', async ({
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
  const owner = await waitForScientificSequenceIdentity(page, workspace.dir, workspace.gbFile);
  const identity = parseWorkspaceIdentity(workspaceScopeKey(owner.repo_uuid, owner.id));
  const source = readFileSync(workspace.gbFile, 'utf8');
  const enrolled = await page.evaluate(
    (input) => window.electronAPI.scientificObjects.submit(input),
    {
      workspaceRoot: workspace.dir,
      request: {
        workspace: identity,
        operationId: 'enroll-managed-sequence-save',
        expectedHead: null,
        source: {
          kind: 'documents' as const,
          entries: [
            {
              resourceId: owner.documentId,
              path: basename(workspace.gbFile),
              representation: { format: 'genbank-v1', text: source },
            },
          ],
        },
      },
    }
  );
  expect(enrolled.delivery).toMatchObject({ kind: 'complete' });
  const name = 'Managed sequence edit';
  const picker = await openRootAddPicker(page, workspace.dir);
  await picker.getByRole('menuitem', { name: 'DNA sequences', exact: true }).click();
  await page
    .getByRole('menu', { name: 'DNA sequences actions' })
    .getByRole('menuitem', { name: 'Create', exact: true })
    .click();
  const input = page.getByTestId('file-tree-rename-input');
  await input.fill(name);
  await input.press('Enter');
  await expect(input).toHaveCount(0, { timeout: 20_000 });
  const paths = sequencePackagePaths(join(workspace.dir, name), { productFile: `${name}.gb` });
  const metadataName = `${name} metadata`;
  await page.getByTestId('toolbar-metadata').click();
  const drawer = page.getByTestId('sequence-metadata-drawer');
  await expect(drawer).toBeVisible();
  await drawer.getByTestId('sequence-metadata-rename-button').click();
  const nameEditor = drawer.getByRole('textbox', { name: 'Name' });
  await nameEditor.fill(metadataName);
  await nameEditor.press('Enter');
  await expect
    .poll(() => parseSequencePackageDocument(readFileSync(paths.metaPath, 'utf8')).name)
    .toBe(metadataName);
  await drawer.getByRole('button', { name: 'Close metadata' }).click();
  await page.evaluate(waitForWorkspaceReconciliation, workspace.dir);
  const beforeText = readFileSync(paths.productPath, 'utf8');
  const beforeMetadataText = readFileSync(paths.metaPath, 'utf8');
  const metadata = parseSequencePackageDocument(beforeMetadataText);
  const before = await page.evaluate((input) => window.electronAPI.scientificObjects.list(input), {
    workspaceRoot: workspace.dir,
    request: { workspace: identity },
  });
  const revision = before.entries.find((entry) => entry.resourceId === metadata.id);
  if (!revision) throw new Error('Missing accepted managed sequence.');
  await expect(
    page.getByRole('note', { name: 'Empty DNA sequence. Start typing to add bases.' })
  ).toBeVisible();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  const canvas = page.locator('[data-testid="sequence-viewer-container"] canvas').first();
  await canvas.click({ position: { x: 100, y: 50 }, force: true });
  await page.evaluate((id) => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.__test!.getSequenceStore().dispatchEdit(id, { type: 'SET_CURSOR', position: 0 });
  }, metadata.id);
  const bases = 'AATGCCGTTA';
  await page.keyboard.type(bases);
  await expect
    .poll(() =>
      page.evaluate((id) => window.__test!.getSequenceStore().sequences[id]?.sequence, metadata.id)
    )
    .toBe(bases);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
  await expect
    .poll(() =>
      page.evaluate((id) => window.__test!.getSequenceStore().dirtyPaths[id] === true, metadata.id)
    )
    .toBe(false);
  const afterText = readFileSync(paths.productPath, 'utf8');
  const afterMetadataText = readFileSync(paths.metaPath, 'utf8');
  expect(parseGenBankFull(afterText).sequence).toBe(bases);
  expect(parseSequencePackageDocument(afterMetadataText)).toMatchObject({
    formatVersion: SEQUENCE_PACKAGE_FORMAT_VERSION,
    id: metadata.id,
    product: {
      file: `${name}.gb`,
      genBankChecksum: `sha256:${createHash('sha256').update(afterText).digest('hex')}`,
    },
  });
  const savedMetadata = parseSequencePackageDocument(afterMetadataText);
  expect(metadata.versionHistory.revisions.map((item) => item.kind)).toEqual([
    'adopted',
    'metadata-update',
  ]);
  expect(savedMetadata.versionHistory.revisions).toHaveLength(
    metadata.versionHistory.revisions.length + 1
  );
  expect(savedMetadata.versionHistory.revisions.slice(0, -1)).toEqual(
    metadata.versionHistory.revisions
  );
  const adopted = savedMetadata.versionHistory.revisions[0];
  const saved = savedMetadata.versionHistory.revisions.at(-1)!;
  expect(saved).toMatchObject({ kind: 'sequence-save', state: { name: metadataName } });
  expect(readFileSync(fromPackageRelative(adopted.productSnapshot.path, paths.root), 'utf8')).toBe(
    beforeText
  );
  expect(readFileSync(fromPackageRelative(saved.productSnapshot.path, paths.root), 'utf8')).toBe(
    afterText
  );
  const current = await page.evaluate((input) => window.electronAPI.scientificObjects.list(input), {
    workspaceRoot: workspace.dir,
    request: { workspace: identity },
  });
  expect(current.head).not.toBe(before.head);
  expect(current.entries.find((entry) => entry.resourceId === metadata.id)?.document).toMatchObject(
    {
      kind: 'sequence',
      bases,
    }
  );
  const historical = await page.evaluate(
    (input) => window.electronAPI.scientificObjects.read(input),
    {
      workspaceRoot: workspace.dir,
      request: { workspace: identity, resourceId: metadata.id, revisionId: revision.revisionId },
    }
  );
  expect(historical?.representation?.text).toBe(beforeText);
  const events = await page.evaluate(
    (id) =>
      window.electronAPI.db.select<{ payload: string }>(
        "SELECT payload FROM catalog_entity_events WHERE entity_id = ? AND event_type = 'sequence_edit_transition_v1'",
        [id]
      ),
    metadata.id
  );
  expect(events).toHaveLength(1);
  expect(JSON.parse(events[0].payload)).toMatchObject({
    transition: {
      beforeLength: 0,
      afterLength: bases.length,
      operations: [{ kind: 'insert', at: 0, length: bases.length }],
    },
  });
  expect(workspace.git(`show 'HEAD:${name}/.forge/plasmid.json'`)).toBe(
    afterMetadataText.trimEnd()
  );
  expect(workspace.git(`show 'HEAD:${name}/${name}.gb'`)).toBe(afterText.trimEnd());
  expect(workspace.git(`show HEAD:${scientificIdentityPath}`)).toContain(metadata.id);
  expect(workspace.git('status --porcelain')).toBe('');

  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await canvas.click({ position: { x: 100, y: 50 }, force: true });
  await page.evaluate(
    ({ id, position }) => {
      (document.activeElement as HTMLElement | null)?.blur();
      window.__test!.getSequenceStore().dispatchEdit(id, { type: 'SET_CURSOR', position });
    },
    { id: metadata.id, position: bases.length }
  );
  const nextBases = bases + 'GG';
  await page.keyboard.type('GG');
  await expect
    .poll(() =>
      page.evaluate((id) => window.__test!.getSequenceStore().sequences[id]?.sequence, metadata.id)
    )
    .toBe(nextBases);
  writeFileSync(paths.metaPath, 'external unsubmitted package edit\n');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
  await expect(
    page.getByText(/This Save was accepted; file delivery remains pending/iu).last()
  ).toBeVisible();
  const pending = await page.evaluate((input) => window.electronAPI.scientificObjects.list(input), {
    workspaceRoot: workspace.dir,
    request: { workspace: identity },
  });
  expect(pending.head).not.toBe(current.head);
  const pendingSequence = pending.entries.find((entry) => entry.resourceId === metadata.id);
  expect(pendingSequence?.document).toMatchObject({ bases: nextBases });
  expect(
    await page.evaluate(
      (id) => window.__test!.getSequenceStore().dirtyPaths[id] === true,
      metadata.id
    )
  ).toBe(true);
  expect(readFileSync(paths.metaPath, 'utf8')).toBe('external unsubmitted package edit\n');
  writeFileSync(paths.metaPath, afterMetadataText);
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
  await expect
    .poll(() =>
      page.evaluate((id) => window.__test!.getSequenceStore().dirtyPaths[id] === true, metadata.id)
    )
    .toBe(false);
  const delivered = await page.evaluate(
    (input) => window.electronAPI.scientificObjects.list(input),
    {
      workspaceRoot: workspace.dir,
      request: { workspace: identity },
    }
  );
  expect(delivered.head).toBe(pending.head);
  expect(delivered.entries.find((entry) => entry.resourceId === metadata.id)?.revisionId).toBe(
    pendingSequence?.revisionId
  );
  const finalText = readFileSync(paths.productPath, 'utf8'),
    finalMetadataText = readFileSync(paths.metaPath, 'utf8');
  expect(parseGenBankFull(finalText).sequence).toBe(nextBases);
  expect(parseSequencePackageDocument(finalMetadataText).product.genBankChecksum).toBe(
    `sha256:${createHash('sha256').update(finalText).digest('hex')}`
  );
  expect(
    await page.evaluate(
      (id) =>
        window.electronAPI.db.select<{ n: number }>(
          "SELECT COUNT(*) AS n FROM catalog_entity_events WHERE entity_id = ? AND event_type = 'sequence_edit_transition_v1'",
          [id]
        ),
      metadata.id
    )
  ).toEqual([{ n: 2 }]);
  expect(workspace.git(`show 'HEAD:${name}/.forge/plasmid.json'`)).toBe(
    finalMetadataText.trimEnd()
  );
  expect(workspace.git(`show 'HEAD:${name}/${name}.gb'`)).toBe(finalText.trimEnd());
  expect(
    workspace.git("ls-tree -r --name-only HEAD '.dnaforge/history/sequence-edits'").split('\n')
  ).toHaveLength(2);
  expect(workspace.git('status --porcelain')).toBe('');

  writeFileSync(paths.productPath, beforeText);
  const reopened = await relaunchElectron();
  observe(reopened);
  await fileTreeItemByName(reopened, metadataName).dblclick();
  await expect(reopened.getByTestId('sequence-viewer-container')).toBeVisible();
  await expect
    .poll(() =>
      reopened.evaluate(
        (id) => window.__test!.getSequenceStore().sequences[id]?.sequence,
        metadata.id
      )
    )
    .toBe(nextBases);
  expect(readFileSync(paths.productPath, 'utf8')).toBe(beforeText);
  const previous = await reopened.evaluate(
    (input) => window.electronAPI.scientificObjects.read(input),
    {
      workspaceRoot: workspace.dir,
      request: {
        workspace: identity,
        resourceId: metadata.id,
        revisionId: current.entries.find((entry) => entry.resourceId === metadata.id)?.revisionId,
      },
    }
  );
  expect(previous?.representation?.text).toBe(afterText);
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(source);
  expect(errors).toEqual([]);
});

test('accepted package attachments, retained evidence and item Restore use their native owners and reopen together', async ({
  page,
  workspace,
  relaunchElectron,
}) => {
  test.setTimeout(120_000);
  const owner = await waitForScientificSequenceIdentity(page, workspace.dir, workspace.gbFile);
  const identity = parseWorkspaceIdentity(workspaceScopeKey(owner.repo_uuid, owner.id));
  const enrolled = await page.evaluate(
    (input) => window.electronAPI.scientificObjects.submit(input),
    {
      workspaceRoot: workspace.dir,
      request: {
        workspace: identity,
        operationId: 'enroll-native-package-history',
        expectedHead: null,
        source: {
          kind: 'documents' as const,
          entries: [
            {
              resourceId: owner.documentId,
              path: basename(workspace.gbFile),
              representation: {
                format: 'genbank-v1',
                text: readFileSync(workspace.gbFile, 'utf8'),
              },
            },
          ],
        },
      },
    }
  );
  expect(enrolled.delivery).toMatchObject({ kind: 'complete' });
  const name = 'Accepted package history';
  const picker = await openRootAddPicker(page, workspace.dir);
  await picker.getByRole('menuitem', { name: 'DNA sequences', exact: true }).click();
  await page
    .getByRole('menu', { name: 'DNA sequences actions' })
    .getByRole('menuitem', { name: 'Create', exact: true })
    .click();
  const input = page.getByTestId('file-tree-rename-input');
  await input.fill(name);
  await input.press('Enter');
  await expect(input).toHaveCount(0, { timeout: 20_000 });
  const packageRoot = join(workspace.dir, name);
  const paths = sequencePackagePaths(packageRoot, { productFile: name + '.gb' });
  const original = readFileSync(paths.productPath, 'utf8');
  const initial = parseSequencePackageDocument(readFileSync(paths.metaPath, 'utf8'));
  const canvas = page.locator('[data-testid="sequence-viewer-container"] canvas').first();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await canvas.click({ position: { x: 100, y: 50 }, force: true });
  await page.evaluate((id) => {
    (document.activeElement as HTMLElement | null)?.blur();
    window.__test!.getSequenceStore().dispatchEdit(id, { type: 'SET_CURSOR', position: 0 });
  }, initial.id);
  await page.keyboard.type('AATGCCGTTA');
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+s' : 'Control+s');
  await expect
    .poll(() =>
      page.evaluate((id) => window.__test!.getSequenceStore().dirtyPaths[id] === true, initial.id)
    )
    .toBe(false);
  const saved = parseSequencePackageDocument(readFileSync(paths.metaPath, 'utf8'));
  expect(saved.versionHistory.revisions).toHaveLength(2);
  const originalRevision = saved.versionHistory.revisions[0];
  const product = readFileSync(paths.productPath, 'utf8');
  const bytes = Buffer.from([0, 255, 71, 80, 75]);
  writeFileSync(join(workspace.dir, 'agent-input.bin'), bytes);
  await waitForSidecar(await getApiUrl(page));
  const client = new Client({ name: 'e2e3243-native-package-proof', version: '0.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  let attachmentId = '';
  try {
    const sourcePath = basename(workspace.dir) + '/agent-input.bin';
    const preview = await callStdioTool<Record<string, unknown>>(
      client,
      'preview_sequence_user_attachment_mutation',
      { documentId: initial.id, kind: 'attach', sourcePath }
    );
    const { ok: _ok, ...reviewed } = preview;
    attachmentId = String(reviewed.attachmentId);
    const args = { ...reviewed, sourcePath };
    const applied = await callStdioTool(client, 'apply_sequence_user_attachment_mutation', args);
    expect(applied).toMatchObject({ ok: true, durableStage: 'package-revision-published' });
    const retried = await callStdioTool(client, 'apply_sequence_user_attachment_mutation', args);
    expect(retried).toMatchObject({ ok: true, alreadyPublished: true });
  } finally {
    await client.close();
  }
  const attached = parseSequencePackageDocument(readFileSync(paths.metaPath, 'utf8'));
  expect(attached.versionHistory.revisions).toHaveLength(3);
  const attachment = attached.userAttachments[attachmentId];
  const member = attached.members.find((candidate) => candidate.id === attachment.memberId)!;
  const attachmentPath = fromPackageRelative(member.path, packageRoot);
  expect(readFileSync(attachmentPath)).toEqual(bytes);
  expect(readFileSync(paths.productPath, 'utf8')).toBe(product);
  await page.getByTestId('toolbar-git-history').click();
  const history = page.getByTestId('sequence-package-history');
  const attachmentRow = history.getByTestId('attachment-' + attachmentId);
  await expect(attachmentRow).toBeVisible();
  await attachmentRow.getByRole('button', { name: 'Detach' }).click();
  await history.getByRole('button', { name: 'Confirm attachment change' }).click();
  await expect
    .poll(
      () =>
        parseSequencePackageDocument(readFileSync(paths.metaPath, 'utf8')).userAttachments[
          attachmentId
        ]
    )
    .toBeUndefined();
  await history
    .getByRole('combobox', { name: 'Choose source for Attachment ' + attachmentId })
    .click();
  await page
    .getByTestId('restore-source-options-user-attachment:' + attachmentId)
    .getByRole('option', { name: /Attachment updated/ })
    .last()
    .click();
  await history.getByRole('button', { name: 'Preview Restore' }).click();
  await expect(history.getByTestId('restore-preview')).toContainText('1 item will change');
  await history.getByRole('button', { name: 'Restore as new version' }).click();
  await expect
    .poll(
      () =>
        parseSequencePackageDocument(readFileSync(paths.metaPath, 'utf8')).userAttachments[
          attachmentId
        ]?.sha256
    )
    .toBe(attachment.sha256);
  const queryPath = join(packageRoot, 'contents', 'review-read.fasta');
  writeFileSync(queryPath, '>read\nAATGCCGTTA\n');
  const evidence = {
    workspaceRoot: workspace.dir,
    packageRoot,
    packageId: initial.id,
    sourcePath: paths.productPath,
    sessionId: 'accepted-review',
    runId: 'accepted-retained-run',
    session: {
      name: 'Accepted retained review',
      mode: 'one-per-clone' as const,
      createdAt: '2026-10-11T05:00:00Z',
    },
    queries: [{ id: 'read', label: 'Review read', path: queryPath }],
  };

  const retained = await page.evaluate(
    (request) => window.electronAPI.fs.prepareSequenceEvidenceRun(request),
    evidence
  );
  expect(readFileSync(retained.referenceReadPath, 'utf8')).toBe(product);
  await page.evaluate((request) => window.electronAPI.fs.failSequenceEvidenceRun(request), {
    ...evidence,
    status: 'interrupted' as const,
  });
  expect(
    parseSequencePackageDocument(readFileSync(paths.metaPath, 'utf8')).evidenceRuns?.[0].status
  ).toBe('interrupted');
  await history
    .getByRole('combobox', { name: 'Choose source for Complete sequence product snapshot' })
    .click();
  await page
    .getByTestId('restore-source-options-product')
    .getByRole('option', { name: /Earlier saved sequence/ })
    .click();
  await history.getByRole('button', { name: 'Preview Restore' }).click();
  await expect(history.getByTestId('restore-preview')).toContainText('1 item will change');
  await history.getByRole('button', { name: 'Restore as new version' }).click();
  await expect.poll(() => readFileSync(paths.productPath, 'utf8')).toBe(original);
  expect(readFileSync(attachmentPath)).toEqual(bytes);
  expect(
    readFileSync(fromPackageRelative(originalRevision.productSnapshot.path, packageRoot), 'utf8')
  ).toBe(original);
  const current = await page.evaluate(
    (request) => window.electronAPI.scientificObjects.list(request),
    { workspaceRoot: workspace.dir, request: { workspace: identity } }
  );
  const acceptedProduct = current.entries.find((entry) => entry.resourceId === initial.id)!;
  expect(acceptedProduct.document).toMatchObject({ bases: '' });
  const savedMarker = readFileSync(paths.metaPath, 'utf8');
  const savedPackage = parseSequencePackageDocument(savedMarker);
  expect(savedPackage.versionHistory.revisions).toHaveLength(6);
  expect(savedPackage.versionHistory.revisions.at(-1)?.sources?.product?.revisionId).toBe(
    originalRevision.id
  );
  const events = await page.evaluate(
    (id) =>
      window.electronAPI.db.select<{ payload: string }>(
        "SELECT payload FROM catalog_entity_events WHERE entity_id = ? AND event_type = 'sequence_edit_transition_v1'",
        [id]
      ),
    initial.id
  );
  expect(events).toHaveLength(2);
  const reopened = await relaunchElectron();
  await fileTreeItemByName(reopened, name).dblclick();
  await expect(reopened.getByTestId('sequence-viewer-container')).toBeVisible();
  expect(readFileSync(paths.metaPath, 'utf8')).toBe(savedMarker);
  const afterRestart = await reopened.evaluate(
    (request) => window.electronAPI.scientificObjects.list(request),
    { workspaceRoot: workspace.dir, request: { workspace: identity } }
  );
  expect(afterRestart.head).toBe(current.head);
  expect(afterRestart.entries.find((entry) => entry.resourceId === initial.id)?.revisionId).toBe(
    acceptedProduct.revisionId
  );
  expect(readFileSync(attachmentPath)).toEqual(bytes);
});
