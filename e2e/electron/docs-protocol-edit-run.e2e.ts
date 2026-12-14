// @electron-lane linux
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { Page } from '@playwright/test';

import { expect, test as base } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';

const LOCAL_PROTOCOL = 'Protocols/Release local protocol/.forge/protocol.json';
const EXTERNAL_PROTOCOL = 'Protocols/External protocol/.forge/protocol.json';
const COMPLETED_RUN = 'Protocol Runs/Completed imported run/.forge/protocol-run.json';
const IN_PROGRESS_RUN = 'Protocol Runs/In progress run/.forge/protocol-run.json';

function richText(text: string) {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

function protocol(title: string) {
  return {
    schema: 'dnaforge.protocol.v1',
    kind: 'protocol',
    id: `protocol-${title.toLowerCase().replaceAll(' ', '-')}`,
    title,
    editable: true,
    overview: richText('Original overview'),
    steps: [
      { id: 'step-1', ordinal: 1, title: 'Prepare', content: richText('Original first step') },
      {
        id: 'step-2',
        ordinal: 2,
        title: 'Original second step',
        content: richText('Remove this step'),
      },
    ],
    inputs: [],
    outputs: [],
    links: [],
    version: {
      sourceVersionId: 'local-v1',
      pinnedVersionHash: `sha256:${'a'.repeat(64)}`,
      immutable: false,
      importedAt: '2026-09-14T00:00:00.000Z',
    },
    provenance: {
      immutableSource: false,
      provider: 'dnaforge',
      capturedAt: '2026-09-14T00:00:00.000Z',
    },
  };
}

function run(title: string, inProgress: boolean) {
  return {
    schema: 'dnaforge.protocol-run.v1',
    kind: 'protocol_run',
    id: `run-${title.toLowerCase().replaceAll(' ', '-')}`,
    title,
    status: inProgress ? 'in_progress' : 'completed',
    immutable: !inProgress,
    protocol: {
      sourceId: 'protocol-source',
      destinationId: 'protocol-local',
      name: 'PCR verification',
      pinnedVersionId: 'local-v1',
      pinnedVersionHash: `sha256:${'b'.repeat(64)}`,
    },
    inputs: [{ key: 'template', label: 'Template', value: { type: 'record', label: 'pTemplate' } }],
    outputs: [],
    measurements: [],
    tables: [],
    links: [],
    startedAt: '2026-09-14T00:00:00.000Z',
    completedAt: inProgress ? null : '2026-09-14T01:00:00.000Z',
    amendments: [],
    provenance: {
      immutableSource: !inProgress,
      provider: inProgress ? 'dnaforge' : 'benchling',
      capturedAt: '2026-09-14T00:00:00.000Z',
    },
  };
}

function writeJson(root: string, relativePath: string, value: unknown): void {
  const path = join(root, relativePath);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);
}

function atomicWriteJson(path: string, value: unknown): void {
  const temporary = `${path}.next`;
  writeFileSync(temporary, `${JSON.stringify(value, null, 2)}\n`);
  renameSync(temporary, path);
}

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({ name: 'docs-protocol-edit-run' });
    writeJson(workspace.dir, LOCAL_PROTOCOL, protocol('Release local protocol'));
    writeJson(workspace.dir, EXTERNAL_PROTOCOL, protocol('External protocol'));
    writeJson(workspace.dir, COMPLETED_RUN, run('Completed imported run', false));
    writeJson(workspace.dir, IN_PROGRESS_RUN, run('In progress run', true));
    workspace.git('add .');
    workspace.git('commit -m "protocol guide fixtures"');
    await use(workspace);
    workspace.cleanup();
  },
});

async function openDocument(
  page: Page,
  label: string,
  parent: 'Protocols' | 'Protocol Runs' = 'Protocols'
): Promise<void> {
  const parentItem = page
    .locator(`[data-testid="file-tree-item"][data-entry-name=${JSON.stringify(parent)}]`)
    .first();
  await expect(parentItem).toBeVisible({ timeout: 20_000 });
  if ((await parentItem.getAttribute('aria-expanded')) !== 'true') await parentItem.click();
  const item = page.locator('[data-testid="file-tree-item"]', { hasText: label }).first();
  await expect(item).toBeVisible({ timeout: 20_000 });
  await item.dblclick();
  await expect(page.getByTestId('scientific-document-tab')).toBeVisible({ timeout: 20_000 });
}

test('edit protocol structure, save, restart, and reopen the same local package', async ({
  page,
  workspace,
  relaunchElectron,
}) => {
  test.setTimeout(150_000);
  await openDocument(page, 'Release local protocol');
  await page.getByLabel('Document title').fill('Reviewed protocol');
  await page.getByLabel('Protocol overview').fill('Prepare and record the local sample.');
  await page.getByLabel('Step 1 title').fill('Prepare sample');
  await page.getByLabel('Step 1 content').fill('Mix the sample gently.');
  await page.getByRole('button', { name: 'Add step' }).click();
  await page.getByLabel('Step 3 title').fill('Record result');
  await page.getByLabel('Step 3 content').fill('Record the sample label and observation.');
  await page.getByRole('button', { name: 'Move step 3 up' }).click();
  await expect(page.getByLabel('Step 2 title')).toHaveValue('Record result');
  await expect(page.getByLabel('Step 3 title')).toHaveValue('Original second step');
  await page.getByRole('button', { name: 'Delete step 3' }).click();
  await expect(page.getByText('Unsaved', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();

  const saved = JSON.parse(readFileSync(join(workspace.dir, LOCAL_PROTOCOL), 'utf8'));
  expect(saved.title).toBe('Reviewed protocol');
  expect(saved.steps.map((step: { title: string }) => step.title)).toEqual([
    'Prepare sample',
    'Record result',
  ]);

  const relaunched = await relaunchElectron();
  await openDocument(relaunched, 'Release local protocol');
  await expect(relaunched.getByLabel('Document title')).toHaveValue('Reviewed protocol');
  await expect(relaunched.getByLabel('Protocol overview')).toHaveValue(
    'Prepare and record the local sample.'
  );
  await expect(relaunched.getByLabel('Step 2 content')).toHaveValue(
    'Record the sample label and observation.'
  );
  await expect(relaunched.getByText('Unsaved', { exact: true })).toHaveCount(0);
});

test('completed and in-progress protocol runs expose the documented controls', async ({
  page,
  workspace,
}) => {
  await openDocument(page, 'Completed imported run', 'Protocol Runs');
  await expect(page.getByText('Completed imported run · immutable')).toBeVisible();
  await expect(page.getByLabel('Document title')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Add amendment' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Close protocol-run.json' }).click();

  await openDocument(page, 'In progress run', 'Protocol Runs');
  await page.getByLabel('Amendment path').fill('/measurements/temperature');
  await page.getByLabel('Amendment reason').fill('Correct the recorded temperature');
  await page.getByLabel('Amendment value').fill('37 C');
  await page.getByRole('button', { name: 'Add amendment' }).click();
  await expect(page.getByText('Correct the recorded temperature')).toBeVisible();
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(page.getByText('Saved', { exact: true })).toBeVisible();
  const saved = JSON.parse(readFileSync(join(workspace.dir, IN_PROGRESS_RUN), 'utf8'));
  expect(saved.amendments).toEqual([
    expect.objectContaining({
      path: '/measurements/temperature',
      reason: 'Correct the recorded temperature',
      value: { type: 'text', value: '37 C' },
    }),
  ]);
});

test('clean external edits reload and dirty local edits remain when kept', async ({
  page,
  workspace,
}) => {
  await openDocument(page, 'External protocol');
  const path = join(workspace.dir, EXTERNAL_PROTOCOL);
  const cleanRevision = protocol('External protocol');
  cleanRevision.steps[0].content = richText('Agent revised the instructions.');
  atomicWriteJson(path, cleanRevision);
  await expect(page.getByLabel('Step 1 content')).toHaveValue('Agent revised the instructions.', {
    timeout: 15_000,
  });
  await expect(page.getByText('Unsaved', { exact: true })).toHaveCount(0);

  await page.getByLabel('Step 1 content').fill('My unsaved revision.');
  const secondExternalRevision = protocol('External protocol');
  secondExternalRevision.steps[0].content = richText('A second external revision.');
  atomicWriteJson(path, secondExternalRevision);
  const notice = page.getByTestId('scientific-document-external-change');
  await expect(notice).toContainText('changed on disk while you have unsaved edits', {
    timeout: 15_000,
  });
  await page.getByRole('button', { name: 'Keep my edits' }).click();
  await expect(notice).toHaveCount(0);
  await expect(page.getByLabel('Step 1 content')).toHaveValue('My unsaved revision.');
});
