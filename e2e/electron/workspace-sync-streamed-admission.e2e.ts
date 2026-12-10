// @electron-lane linux
import { randomUUID } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Page } from '@playwright/test';

import { expect, test as nativeTest } from './electron-fixtures';
import { startNativePolicyFixture } from './helpers/native-policy-fixture';
import { createNativeWorkflowProject } from './helpers/native-workflow-telemetry';

async function createPreviewProject(page: Page, name: string) {
  const root = await createNativeWorkflowProject(page, name);
  const rows = await page.evaluate(
    (path) =>
      window.electronAPI.db.select<Array<{ repo_uuid: string | null }>>(
        'SELECT repo_uuid FROM workspaces WHERE path = ?',
        [path]
      ),
    root
  );
  const workspaceUuid = rows.length === 1 ? rows[0]?.repo_uuid : null;
  if (!workspaceUuid) throw new Error('The native project has no unique workspace UUID.');
  return { root, workspaceUuid };
}

const test = nativeTest.extend<{
  policyFixture: Awaited<ReturnType<typeof startNativePolicyFixture>>;
}>({
  policyFixture: [
    async ({ userDataProfile }, use) => {
      if (!userDataProfile.path) throw new Error('Native policy fixture requires an owned profile');
      const fixture = await startNativePolicyFixture();
      const previous = process.env.WAYPOINT_WEB_BASE_URL;
      process.env.WAYPOINT_WEB_BASE_URL = fixture.origin;
      try {
        await use(fixture);
      } finally {
        if (previous === undefined) delete process.env.WAYPOINT_WEB_BASE_URL;
        else process.env.WAYPOINT_WEB_BASE_URL = previous;
        await fixture.close();
      }
    },
    { auto: true },
  ],
});

test('native backup preview includes private notes and images without changing their bytes', async ({
  page,
  policyFixture,
}) => {
  const rendererErrors: string[] = [];
  page.on('pageerror', (error) => rendererErrors.push(error.message));
  await policyFixture.signIn(page);
  const { root, workspaceUuid } = await createPreviewProject(page, 'Synthetic backup preview');
  const notes = Buffer.from('\uFEFFProject notes\n\u03b1\u03b2\u03b3\n', 'utf8');
  const image = await readFile(join(__dirname, '../../test-fixtures/images/sample.png'));
  const resources = [
    { relativePath: 'notes.txt', bytes: notes },
    { relativePath: 'preview.png', bytes: image },
  ];
  for (const resource of resources) {
    await writeFile(join(root, resource.relativePath), resource.bytes);
  }
  await writeFile(join(root, 'raw-reads.fastq'), '@read\nACGT\n+\nIIII\n');

  const preview = await page.evaluate(
    (uuid) => window.electronAPI.cloudSync.previewUpload(uuid),
    workspaceUuid
  );

  expect(preview, JSON.stringify(preview)).toMatchObject({
    ok: true,
    workspaceUuid,
    includedFiles: expect.arrayContaining(
      resources.map(({ relativePath, bytes }) => ({
        relativePath,
        name: relativePath,
        kind: 'workspace-resource',
        sizeBytes: bytes.byteLength,
      }))
    ),
    excludedSummary: { fileTooLargeCount: 0, privateRawDataCount: 1 },
  });
  expect(preview).not.toMatchObject({
    includedFiles: expect.arrayContaining([
      expect.objectContaining({ relativePath: 'raw-reads.fastq' }),
    ]),
  });
  for (const resource of resources) {
    const actual = await page.evaluate(
      async ({ path, maxBytes }) =>
        Array.from(await window.electronAPI.fs.readFileBounded(path, maxBytes)),
      { path: join(root, resource.relativePath), maxBytes: resource.bytes.byteLength }
    );
    expect(Buffer.from(actual)).toEqual(resource.bytes);
  }
  expect(rendererErrors).toEqual([]);
});

test('native backup preview admits a single 50 MiB streamed sequence and excludes raw reads', async ({
  page,
  policyFixture,
}) => {
  const rendererErrors: string[] = [];
  page.on('pageerror', (error) => rendererErrors.push(error.message));
  await policyFixture.signIn(page);
  const { root, workspaceUuid } = await createPreviewProject(page, 'Synthetic streamed backup');
  const fileName = 'single-large.fasta';
  const fileBytes = 50 * 1024 * 1024;
  const sequence = Buffer.alloc(fileBytes, 'A');
  sequence.write('>single-large\n', 0, 'ascii');
  sequence[sequence.length - 1] = 10;
  await writeFile(join(root, fileName), sequence);
  await writeFile(join(root, 'raw-reads.fastq'), '@read\nACGT\n+\nIIII\n');
  const preview = await page.evaluate(
    (uuid) => window.electronAPI.cloudSync.previewUpload(uuid),
    workspaceUuid
  );

  expect(preview, JSON.stringify(preview)).toMatchObject({
    ok: true,
    workspaceUuid,
    includedFiles: expect.arrayContaining([
      expect.objectContaining({ relativePath: fileName, sizeBytes: fileBytes }),
    ]),
    excludedSummary: { fileTooLargeCount: 0, privateRawDataCount: 1 },
    limits: {
      maxFileBytes: policyFixture.initialPolicy.maxFileBytes,
      maxBundleBytes: policyFixture.initialPolicy.maxProjectBytes,
      maxFiles: policyFixture.initialPolicy.maxFiles,
    },
  });
  expect(preview).not.toMatchObject({
    includedFiles: expect.arrayContaining([
      expect.objectContaining({ relativePath: 'raw-reads.fastq' }),
    ]),
  });
  policyFixture.setPolicy({
    ...policyFixture.initialPolicy,
    revision: 2,
    maxFileBytes: fileBytes - 1,
  });
  const reduced = await page.evaluate(
    (uuid) => window.electronAPI.cloudSync.previewUpload(uuid),
    workspaceUuid
  );
  expect(reduced, JSON.stringify(reduced)).toMatchObject({
    ok: true,
    excludedSummary: { fileTooLargeCount: 1, privateRawDataCount: 1 },
    limits: { maxFileBytes: fileBytes - 1 },
  });
  expect(reduced).not.toMatchObject({
    includedFiles: expect.arrayContaining([expect.objectContaining({ relativePath: fileName })]),
  });
  expect(policyFixture.requests).toEqual([
    {
      path: '/api/desktop-sync/account/storage-policy',
      authenticated: true,
      revision: 1,
      fileSelectionVersion: 1,
    },
    {
      path: '/api/desktop-sync/account/storage-policy',
      authenticated: true,
      revision: 2,
      fileSelectionVersion: 1,
    },
  ]);
  expect(rendererErrors).toEqual([]);
});

test('native backup preview refuses signed-out callers without requesting a policy', async ({
  page,
  policyFixture,
}) => {
  const preview = await page.evaluate(
    (uuid) => window.electronAPI.cloudSync.previewUpload(uuid),
    randomUUID()
  );
  expect(preview).toEqual({
    ok: false,
    code: 'INVALID_REQUEST',
    message: 'Sign in to preview cloud sync.',
  });
  expect(policyFixture.requests).toEqual([]);
});
