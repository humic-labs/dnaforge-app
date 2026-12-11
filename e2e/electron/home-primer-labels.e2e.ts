// @electron-lane linux
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';
import { openLimsRegistry, xlsxBuffer } from './lims-shared';
import {
  installOpenDialogQueue,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';

test('Home retains readable spreadsheet primer names and opens the same saved artifact after reload', async ({
  page,
  electronApp,
  workspace,
}, testInfo) => {
  const sourcesRoot = join(homedir(), '.waypoint-test');
  await mkdir(sourcesRoot, { recursive: true });
  const directory = await mkdtemp(join(sourcesRoot, 'home-primer-labels-'));
  const master = join(directory, 'master.xlsx');
  const sequence = 'GTAAAACGACGGCCAGT';
  const names = ['Spreadsheet Forward A', 'Spreadsheet Forward B'];
  await writeFile(
    master,
    xlsxBuffer([
      {
        name: 'Primers',
        rows: [
          ['Stable ID', 'Name', 'Sequence'],
          ['001', names[0], sequence],
          ['002', names[1], sequence],
        ],
      },
    ])
  );
  await installOpenDialogQueue(electronApp, [[master]]);
  try {
    await openLimsRegistry(page);
    await page.getByTestId('sheet-sync-open').click();
    await page.getByLabel('Spreadsheet project').selectOption(workspace.dir);
    await page.getByTestId('sheet-sync-choose-file').click();
    await expect(page.getByText('2 records ready', { exact: true })).toBeVisible();
    await page.getByTestId('sheet-sync-connect').click();
    const status = page.getByTestId('sheet-sync-connection-status');
    await status.waitFor({ state: 'visible', timeout: 15000 }).catch(() => undefined);
    await testInfo.attach('sheet-sync-after-connect', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await testInfo.attach('sheet-sync-after-connect-state', {
      body: JSON.stringify({
        errors: await page.getByTestId('sheet-sync-error').allTextContents(),
        connections: await readdir(join(workspace.dir, '.waypoint', 'sheet-sync')).catch(
          (error: unknown) => String(error)
        ),
        history: workspace.git('log --oneline -5'),
        status: workspace.git('status --porcelain'),
      }),
      contentType: 'application/json',
    });
    await expect(status).toContainText('2 created');
    const syncDirectory = join(workspace.dir, '.waypoint', 'sheet-sync');
    const connections = (await readdir(syncDirectory)).filter((name) => name.endsWith('.json'));
    expect(connections).toHaveLength(1);
    const connection = JSON.parse(await readFile(join(syncDirectory, connections[0]), 'utf8'));
    const checkpoint = connection.checkpoints.find((row: { key: string }) => row.key === '001');
    expect(checkpoint).toBeDefined();
    const artifact = join(workspace.dir, checkpoint.artifactRelativePath);
    const original = await readFile(artifact, 'utf8');
    expect(original).toContain(names[0]);
    expect(original).toContain(sequence);
    expect(checkpoint.artifactRelativePath).toMatch(/sheet-[0-9a-f]{8}-/i);
    await page.getByRole('button', { name: 'Close spreadsheet sync' }).click();
    expect(workspace.git(`show HEAD:${checkpoint.artifactRelativePath}`)).toBe(original.trim());
    await page.getByTestId('home-button').click();
    const list = page.getByTestId('home-recently-edited-list');
    for (const name of names) await expect(list.getByText(name, { exact: true })).toBeVisible();
    await expect(list).not.toContainText(/sheet-[0-9a-f]{8}-/i);
    await page.reload();
    await page.getByTestId('home-button').click();
    for (const name of names) await expect(list.getByText(name, { exact: true })).toBeVisible();
    await expect(list).not.toContainText(/sheet-[0-9a-f]{8}-/i);
    await testInfo.attach('home-readable-primer-names', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await list.getByText(names[0], { exact: true }).click();
    await expect(page.getByTestId('primer-creation-tab')).toBeVisible();
    await expect(page.getByTestId('primer-sequence-input')).toHaveAttribute(
      'data-oligo-notation',
      sequence
    );
    expect(await readFile(artifact, 'utf8')).toBe(original);
  } finally {
    await restoreOpenDialog(electronApp);
    await rm(directory, { recursive: true, force: true });
  }
});
