// @electron-lane linux
import { pngAttachment } from '../helpers/test-attachments';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import { test, expect } from './electron-fixtures';
import { openLimsRegistry, xlsxBuffer } from './lims-shared';
import {
  installOpenDialogQueue,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';

const connectionSchema = z.object({
  id: z.string().uuid(),
  importSetId: z.string(),
  revision: z.string(),
  pending: z
    .object({ revision: z.string(), snapshotRelativePath: z.string() })
    .passthrough()
    .nullable(),
  source: z.object({ path: z.string(), sheetName: z.string(), keyColumn: z.string() }),
  checkpoints: z.array(
    z.object({
      key: z.string(),
      entityId: z.string(),
      artifactRelativePath: z.string(),
    })
  ),
});

function workbook(rows: string[][]) {
  return xlsxBuffer([
    { name: 'Primers', rows: [['Stable ID', 'Name', 'Sequence', 'Notes'], ...rows] },
    { name: 'Unselected', rows: [['Private'], ['unselected-workbook-value']] },
  ]);
}

test('Excel rows retain identity across background pulls and renderer restart', async ({
  page,
  electronApp,
  workspace,
}, testInfo) => {
  const sourcesRoot = join(homedir(), '.waypoint-test');
  await mkdir(sourcesRoot, { recursive: true });
  const sourceDirectory = await mkdtemp(join(sourcesRoot, 'excel-master-'));
  const master = join(sourceDirectory, 'master.xlsx');
  const bases = 'GTAAAACGACGGCCAGT';
  const initial = workbook([
    ['001', 'Excel Forward A', bases, 'first row'],
    ['002', 'Excel Forward B', bases, 'second row'],
  ]);
  await writeFile(master, initial);
  await installOpenDialogQueue(electronApp, [[master]]);
  try {
    await openLimsRegistry(page);
    await page.getByTestId('sheet-sync-open').click();
    const googleStatus = await page.evaluate(async () => {
      const status = await window.electronAPI.googleSheets.status();
      return { configured: status.configured, fields: Object.keys(status).sort() };
    });
    expect(typeof googleStatus.configured).toBe('boolean');
    expect(googleStatus.fields).toEqual([
      'accounts',
      'configured',
      'connection',
      'ownerKey',
      'unreadableAccounts',
    ]);

    await page.getByLabel('Spreadsheet project').selectOption(workspace.dir);
    await page.getByTestId('sheet-sync-choose-file').click();
    await expect(page.getByText('2 records ready', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Spreadsheet unique ID column')).toHaveValue('Stable ID');
    await page.getByTestId('sheet-sync-connect').click();
    await expect(page.getByTestId('sheet-sync-connection-status')).toContainText('2 created');

    const connectionDirectory = join(workspace.dir, '.waypoint', 'sheet-sync');
    const names = (await readdir(connectionDirectory)).filter((name) => name.endsWith('.json'));
    expect(names).toHaveLength(1);
    const connectionPath = join(connectionDirectory, names[0]);
    const readConnection = async () =>
      connectionSchema.parse(JSON.parse(await readFile(connectionPath, 'utf8')));
    const first = await readConnection();
    expect(first.pending).toBeNull();
    expect(first.source).toEqual({ path: master, sheetName: 'Primers', keyColumn: 'Stable ID' });
    expect(first.checkpoints.map((row) => row.key).sort()).toEqual(['001', '002']);
    expect(new Set(first.checkpoints.map((row) => row.entityId)).size).toBe(2);
    for (const checkpoint of first.checkpoints) {
      expect(checkpoint.artifactRelativePath).toMatch(/^spreadsheets\/.+\.primer\.json$/);
      expect(
        await readFile(join(workspace.dir, checkpoint.artifactRelativePath), 'utf8')
      ).toContain(bases);
    }
    expect(await readFile(master)).toEqual(initial);
    await page.getByRole('button', { name: 'Close spreadsheet sync' }).click();
    await page.getByTestId('files-button').click();
    await expect(page.getByTestId('lims-panel')).not.toBeVisible();

    const changed = workbook([
      ['002', 'Excel Forward B', bases, 'second row'],
      ['001', 'Excel Renamed A', `/5Phos/${bases}`, 'changed source note'],
    ]);
    await writeFile(join(sourceDirectory, 'replacement.xlsx'), changed);
    await rename(join(sourceDirectory, 'replacement.xlsx'), master);
    await expect
      .poll(
        async () =>
          page.evaluate(async () => {
            const rows = await window.electronAPI.lims.queryEntities({
              kind: 'oligo',
              nameLike: 'Excel',
            });
            return rows
              .map((row) => ({ id: row.id, name: row.name }))
              .sort((a, b) => a.name.localeCompare(b.name));
          }),
        { message: 'Source changes apply with the Registry panel closed' }
      )
      .toEqual([
        {
          id: first.checkpoints.find((row) => row.key === '002')?.entityId,
          name: 'Excel Forward B',
        },
        {
          id: first.checkpoints.find((row) => row.key === '001')?.entityId,
          name: 'Excel Renamed A',
        },
      ]);
    await expect
      .poll(async () => {
        const current = await readConnection();
        return current.pending === null && current.revision !== first.revision;
      })
      .toBe(true);
    const changedConnection = await readConnection();
    expect(changedConnection.checkpoints).toEqual(first.checkpoints);
    const firstArtifact = first.checkpoints.find((row) => row.key === '001');
    expect(firstArtifact).toBeDefined();
    if (!firstArtifact) throw new Error('Missing first Excel row checkpoint');
    await expect
      .poll(() => readFile(join(workspace.dir, firstArtifact.artifactRelativePath), 'utf8'))
      .toContain('/5Phos/');
    expect(await readFile(master)).toEqual(changed);

    await page.reload();
    await page.getByTestId('files-button').waitFor();
    const afterRestart = workbook([
      ['001', 'Excel After Restart', `/5Phos/${bases}`, 'restart note'],
    ]);
    await writeFile(join(sourceDirectory, 'replacement.xlsx'), afterRestart);
    await rename(join(sourceDirectory, 'replacement.xlsx'), master);
    await expect
      .poll(
        async () =>
          page.evaluate(async () => {
            const rows = await window.electronAPI.lims.queryEntities({
              kind: 'oligo',
              nameLike: 'Excel',
            });
            return rows
              .map((row) => ({ id: row.id, name: row.name }))
              .sort((a, b) => a.name.localeCompare(b.name));
          }),
        { message: 'Restart restores the granted watcher and missing source rows are retained' }
      )
      .toEqual([
        { id: firstArtifact.entityId, name: 'Excel After Restart' },
        {
          id: first.checkpoints.find((row) => row.key === '002')?.entityId,
          name: 'Excel Forward B',
        },
      ]);
    await openLimsRegistry(page);
    await page.getByTestId('sheet-sync-open').click();
    await expect(page.getByTestId('sheet-sync-connection-status')).toContainText(
      '1 removed rows retained'
    );
    await expect
      .poll(() =>
        execFileSync('git', ['show', `HEAD:.waypoint/sheet-sync/${first.id}.json`], {
          cwd: workspace.dir,
          encoding: 'utf8',
        })
      )
      .toContain('Excel After Restart');
    expect(await readFile(master)).toEqual(afterRestart);
    const tracked = execFileSync('git', ['ls-files'], { cwd: workspace.dir, encoding: 'utf8' });
    expect(tracked).not.toContain('master.xlsx');
    const snapshots = await readdir(join(connectionDirectory, 'snapshots'));
    for (const snapshot of snapshots) {
      expect(
        await readFile(join(connectionDirectory, 'snapshots', snapshot), 'utf8')
      ).not.toContain('unselected-workbook-value');
    }
    await testInfo.attach('excel-sync-connected.png', pngAttachment(await page.screenshot()));
  } finally {
    await restoreOpenDialog(electronApp);
  }
});
