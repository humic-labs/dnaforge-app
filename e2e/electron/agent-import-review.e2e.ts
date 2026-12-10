// @electron-lane linux

import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { userMessage } from '../../packages/core/user-messages/src/index';
import { parseImportSetManifest } from '../../apps/desktop/src/shared/registry-artifacts/import-set-core';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';
import { dropSequenceFile, openImportWizard } from './lims-shared';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import type { ImportReviewInspection } from '../../apps/desktop/src/shared/import-review';

test.use({ sidecarOwnership: 'electron' });

test('a saved native protein import closes its review when Registry refresh fails', async ({
  page,
  electronApp,
  workspace,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const source = 'Name,Sequence,Organism\nRefresh-safe protein,ACDEFGHIK,Escherichia coli';
  await openImportWizard(page, 'protein');
  await dropSequenceFile(page, {
    name: 'refresh-safe-protein.csv',
    content: source,
    expectRecord: false,
  });
  const wizard = page.getByTestId('lims-import-wizard');
  await expect(wizard).toHaveAttribute('data-review-id', /^import-review:/);
  const id = (await wizard.getAttribute('data-review-id'))!;
  await page.getByTestId('lims-import-next').click();
  await page.getByTestId(`lims-import-destination-folder-${workspace.dir}`).click();
  await electronApp.evaluate(({ ipcMain }) => {
    type Handler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown;
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, Handler> })
      ._invokeHandlers;
    const call = handlers.get('importReview:call');
    const query = handlers.get('lims:queryRegistrySummaries');
    if (!call || !query) throw new Error('Native retained import handlers are unavailable');
    let applied = false;
    const fault = {
      hits: 0,
      restore() {
        ipcMain.removeHandler('importReview:call');
        ipcMain.handle('importReview:call', call);
        ipcMain.removeHandler('lims:queryRegistrySummaries');
        ipcMain.handle('lims:queryRegistrySummaries', query);
      },
    };
    (
      globalThis as typeof globalThis & { __e2e3243ImportRefreshFault?: typeof fault }
    ).__e2e3243ImportRefreshFault = fault;
    ipcMain.removeHandler('importReview:call');
    ipcMain.handle('importReview:call', async (event, ...args: unknown[]) => {
      const result = await call(event, ...args);
      const request = args[0] as { kind?: string; command?: { kind?: string } };
      if (request.kind === 'execute' && request.command?.kind === 'apply') applied = true;
      return result;
    });
    ipcMain.removeHandler('lims:queryRegistrySummaries');
    ipcMain.handle('lims:queryRegistrySummaries', (event, ...args: unknown[]) => {
      if (applied) {
        fault.hits += 1;
        throw new Error('Injected post-import Registry refresh failure');
      }
      return query(event, ...args);
    });
  });
  try {
    await page.getByTestId('lims-import-apply').click();
    await expect(
      page
        .getByTestId('lims-message')
        .and(page.getByText(userMessage('registry.refreshFailed'), { exact: true }))
    ).toBeVisible();
    await expect(wizard).toHaveCount(0);
    const document = await page.evaluate(
      (reviewId) => window.electronAPI.importReview.snapshot(reviewId),
      id
    );
    expect(document).toMatchObject({
      phase: 'applied',
      receipt: { imported: 1, failed: 0 },
    });
    const artifact = JSON.parse(
      readFileSync(join(workspace.dir, document.receipt!.artifactPaths[0]), 'utf8')
    );
    expect(artifact).toMatchObject({
      name: 'Refresh-safe protein',
      fields: { sequence: { mode: 'inline', aminoAcids: 'ACDEFGHIK' } },
    });
    expect(document.receipt?.importSet?.manifestRelativePath).toEqual(expect.any(String));
    const manifest = parseImportSetManifest(
      readFileSync(join(workspace.dir, document.receipt!.importSet!.manifestRelativePath), 'utf8')
    );
    expect(manifest.source.snapshotRelativePath).toEqual(expect.any(String));
    expect(readFileSync(join(workspace.dir, manifest.source.snapshotRelativePath!), 'utf8')).toBe(
      source
    );
    expect(existsSync(join(workspace.dir, 'refresh-safe-protein.csv'))).toBe(false);
    expect(errors).toEqual([]);
    await test.info().attach('saved-native-import-after-refresh-failure', {
      body: Buffer.from(JSON.stringify(document)),
      contentType: 'application/json',
    });
  } finally {
    const hits = await electronApp.evaluate(() => {
      const fault = (
        globalThis as typeof globalThis & {
          __e2e3243ImportRefreshFault?: { hits: number; restore(): void };
        }
      ).__e2e3243ImportRefreshFault;
      if (!fault) throw new Error('Native Registry refresh fault is unavailable');
      fault.restore();
      return fault.hits;
    });
    expect(hits).toBeGreaterThan(0);
  }
});

test('human and agent share retained import decisions and canonical apply without a mounted wizard', async ({
  page,
  workspace,
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const client = new Client({ name: 'e2e3215-import-review-proof', version: '1.0.0' });
  await client.connect(await createElectronMcpStdioTransport(page));
  const request = (operation: Record<string, unknown>) =>
    client.callTool({ name: 'import_review', arguments: { project: workspace.dir, operation } });
  const call = async (operation: Record<string, unknown>) => {
    const response = await request(operation);
    expect(response.isError, JSON.stringify(response)).not.toBe(true);
    expect(response.structuredContent).toMatchObject({ ok: true });
    return (response.structuredContent as { result: ImportReviewInspection }).result;
  };
  try {
    await openImportWizard(page, 'strain');
    await dropSequenceFile(page, {
      name: 'human-reviewed.csv',
      content: 'Name,Genotype\nShared kept strain,deltaA\nShared rejected strain,deltaB',
      expectRecord: false,
    });
    const wizard = page.getByTestId('lims-import-wizard');
    await expect(wizard).toHaveAttribute('data-review-id', /^import-review:/);
    const id = (await wizard.getAttribute('data-review-id'))!;
    await page.getByTestId('lims-import-next').click();
    await expect(page.getByTestId('lims-import-step-destination')).toHaveAttribute(
      'data-active',
      'true'
    );
    await page.locator('[data-testid^="lims-import-destination-folder-"]').first().click();
    let current!: ImportReviewInspection;
    let lastInspection: unknown = null;
    try {
      await expect
        .poll(async () => {
          const response = await request({ kind: 'execute', id, command: { kind: 'inspect' } });
          lastInspection = response;
          if (response.isError) return false;
          current = (response.structuredContent as { result: ImportReviewInspection }).result;
          return current.workspaceRoot === workspace.dir;
        })
        .toBe(true);
    } catch (error) {
      const retained = await page
        .evaluate(async (reviewId) => {
          const document = await window.electronAPI.importReview.snapshot(reviewId);
          return { workspaceRoot: document.workspaceRoot, destinationDir: document.destinationDir };
        }, id)
        .catch((reason: unknown) => String(reason));
      throw new Error(
        `The agent never observed the human destination. Retained review: ${JSON.stringify(
          retained
        )}. Last agent inspect response: ${JSON.stringify(lastInspection)}`,
        { cause: error }
      );
    }
    const rejected = current.records.find(
      (record) => record.entityDraft.name === 'Shared rejected strain'
    )!;
    current = await call({
      kind: 'execute',
      id,
      expectedRevision: current.revision,
      command: { kind: 'set-records-accepted', recordIds: [rejected.id], accepted: false },
    });
    await expect(page.getByTestId('lims-import-apply')).toHaveText('Add 1 strain');
    await page.getByTestId('lims-import-apply').click();
    await expect(wizard).toHaveCount(0);
    current = await call({ kind: 'execute', id, command: { kind: 'inspect' } });
    expect(current).toMatchObject({
      phase: 'applied',
      receipt: { imported: 1, skipped: 1, failed: 0 },
    });
    const saved = JSON.parse(
      readFileSync(join(workspace.dir, current.receipt!.artifactPaths[0]), 'utf8')
    );
    expect(saved.name).toBe('Shared kept strain');
    expect(saved.fields.genotypeCanonical).toBe('deltaA');
    expect(readFileSync(join(workspace.dir, 'human-reviewed.csv'), 'utf8')).toContain(
      'Shared rejected strain'
    );

    for (const source of [
      {
        fileName: 'native-primer.csv',
        text: 'Name,Sequence\nHeadless DNA primer,ACGTACGTACGTACGTACGT',
        forcedKind: 'oligo',
      },
      {
        fileName: 'native-rna.tsv',
        text: 'Name\tSequence\nHeadless RNA primer\tACGUACGUACGUACGUACGU',
        forcedKind: 'rna_oligo',
      },
      {
        fileName: 'native-protein.faa',
        text: '>Headless protein\nMKWVTFISLLFLFSSAYS',
        forcedKind: 'protein',
      },
    ]) {
      const prepared = await call({ kind: 'prepare', destination: '.', source });
      expect(prepared.canApply).toBe(true);
      const apply = {
        kind: 'execute',
        id: prepared.id,
        expectedRevision: prepared.revision,
        command: { kind: 'apply', requestId: `once-${source.forcedKind}` },
      };
      const applied = await call(apply);
      expect(applied).toMatchObject({ phase: 'applied', receipt: { imported: 1, failed: 0 } });
      expect(await call(apply)).toEqual(applied);
      expect(
        readFileSync(join(workspace.dir, applied.receipt!.artifactPaths[0]), 'utf8')
      ).toContain('Headless');
      await expect(wizard).toHaveCount(0);
    }

    const sourcePath = join(workspace.dir, 'source-revision.csv');
    writeFileSync(sourcePath, 'Name,Genotype\nOriginal reviewed strain,deltaX');
    const prepared = await call({
      kind: 'prepare',
      destination: '.',
      source: { fileName: 'source-revision.csv', sourcePath, forcedKind: 'strain' },
    });
    const firstPage = await call({
      kind: 'execute',
      id: prepared.id,
      command: { kind: 'inspect', limit: 1 },
    });
    expect(firstPage.records).toHaveLength(1);
    writeFileSync(sourcePath, 'Name,Genotype\nOutside changed strain,deltaY');
    const changed = await request({
      kind: 'execute',
      id: prepared.id,
      expectedRevision: prepared.revision,
      command: { kind: 'apply', requestId: 'changed-source' },
    });
    expect(changed.isError).toBe(true);
    expect(JSON.stringify(changed)).toContain('IMPORT_SOURCE_CHANGED');
    expect(
      (await call({ kind: 'execute', id: prepared.id, command: { kind: 'inspect' } })).phase
    ).toBe('review');
    expect(readFileSync(sourcePath, 'utf8')).toContain('Outside changed strain');
    expect(errors).toEqual([]);
  } finally {
    await client.close();
  }
});
