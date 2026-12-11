// @electron-lane linux
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename, relative, sep } from 'node:path';
import { test, expect, fileTreeItemByName, finishElectronBrowserTrace } from './electron-fixtures';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { recordedAnnotationReceipt } from './helpers/annotation-recorded-receipt';

test.use({ sidecarOwnership: 'electron' });

interface SettlementTestBridge {
  pauseNativeDocumentSettlementForTest(): void;
  getPausedNativeDocumentActionForTest(): string | null;
  releaseNativeDocumentSettlementForTest(): void;
}

test('restarting the same profile observes a saved native action after writer death without replay', async ({
  page,
  workspace,
  electronApp,
  relaunchElectron,
}) => {
  test.setTimeout(120_000);
  const clients: Client[] = [];
  const connect = async (target: typeof page) => {
    await expect
      .poll(() => target.evaluate(() => window.electronAPI.config.getSidecarStatus()), {
        timeout: 45_000,
      })
      .toBe('ready');
    const client = new Client({ name: 'e2e2728-native-recovery', version: '0.0.0' });
    clients.push(client);
    await client.connect(await createElectronMcpStdioTransport(target));
    return async (name: string, args: Record<string, unknown>) => {
      const response = await client.callTool({ name, arguments: args });
      expect(response.isError, JSON.stringify(response)).not.toBe(true);
      if (!response.structuredContent) throw new Error(`Missing structured response from ${name}.`);
      return response.structuredContent;
    };
  };
  const git = (...args: string[]) =>
    execFileSync('git', ['-C', workspace.dir, ...args], { encoding: 'utf8' });
  try {
    const call = await connect(page);
    await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
    const document = await page.evaluate(() => {
      const id = window.__test?.getLoadedSequences().activeDocumentId;
      const sequence = id ? window.__test?.getSequenceStore().sequences[id] : undefined;
      if (!id || !sequence) throw new Error('The real fixture document is not loaded.');
      return { id, request: { sequence: sequence.sequence, linear: !sequence.circular } };
    });
    const marker = 'E2E2728_native_restart_saved';
    const catalog = await call('operations.discover', {});
    const imported = await call('operations.annotation.import_recorded', {
      subject: { scope_id: catalog.scope_id, subject_id: document.id },
      receipt: await recordedAnnotationReceipt({
        request: document.request,
        features: [
          {
            name: marker,
            type: 'misc_feature',
            start: 50,
            end: 150,
            strand: 1,
            identity: 100,
            coverage: 100,
            fragment: false,
            ref_start: 1,
            ref_end: 101,
            ref_length: 101,
            db_source: 'nucleotide',
          },
        ],
      }),
    });
    await page.getByTestId('jobs-button').click();
    await page
      .getByTestId(`job-row-${imported.id}`)
      .getByRole('button', { name: 'Open result', exact: true })
      .click();
    const apply = page.getByRole('button', { name: 'Apply (1)', exact: true });
    await expect(apply).toBeEnabled();
    await electronApp.evaluate(() =>
      (
        globalThis as unknown as { __waypointTest: SettlementTestBridge }
      ).__waypointTest.pauseNativeDocumentSettlementForTest()
    );
    await apply.click();
    let actionId: string | null = null;
    await expect
      .poll(async () => {
        actionId = await electronApp.evaluate(() =>
          (
            globalThis as unknown as { __waypointTest: SettlementTestBridge }
          ).__waypointTest.getPausedNativeDocumentActionForTest()
        );
        return actionId;
      })
      .toEqual(expect.any(String));
    if (!actionId) throw new Error('The native writer did not reach settlement.');
    const saved = readFileSync(workspace.gbFile, 'utf8');
    const head = git('rev-parse', 'HEAD');
    expect(saved).toContain(marker);
    expect(saved).toContain(actionId);
    expect(
      git('show', `HEAD:${relative(workspace.dir, workspace.gbFile).split(sep).join('/')}`)
    ).toBe(saved);
    const history = await call('operations.actions', { operation_id: imported.id });
    const before = (history.actions as Array<Record<string, unknown>>).find(
      (action) => action.id === actionId
    );
    expect(before).toMatchObject({
      action: 'apply_to_document',
      actor_kind: 'human',
      channel: 'desktop_ui',
      outcome: 'document_writing',
    });
    // A killed app has no browser context left to stop its trace in.
    await finishElectronBrowserTrace(electronApp, true);
    expect(electronApp.process().kill('SIGKILL')).toBe(true);
    await clients[0].close();
    const restarted = await relaunchElectron();
    const restartedCall = await connect(restarted);
    let recovered: Record<string, unknown> | undefined;
    await expect
      .poll(
        async () => {
          const observed = await restartedCall('operations.actions', { operation_id: imported.id });
          recovered = (observed.actions as Array<Record<string, unknown>>).find(
            (action) => action.id === actionId
          );
          return recovered?.outcome;
        },
        { timeout: 15_000 }
      )
      .toBe('document_saved');
    expect(recovered).toMatchObject({
      id: actionId,
      actor_id: before?.actor_id,
      actor_kind: before?.actor_kind,
      channel: before?.channel,
      recorded_at: before?.recorded_at,
    });
    expect(recovered?.details).toMatchObject({
      native_owner_instance_id: (before?.details as Record<string, unknown>)
        ?.native_owner_instance_id,
      save_status: 'saved',
      recovered_by_native_owner_instance_id: expect.stringMatching(/^native-v1:/),
      checkpoint_status: 'committed',
    });
    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(saved);
    expect(git('rev-parse', 'HEAD')).toBe(head);
    await fileTreeItemByName(restarted, basename(workspace.gbFile)).dblclick();
    await expect(restarted.getByTestId('sequence-viewer-container')).toBeVisible();
    await expect
      .poll(() =>
        restarted.evaluate(
          ({ id, marker }) =>
            window.__test
              ?.getSequenceStore()
              .savedSequences[id]?.annotations?.filter((annotation) => annotation.name === marker)
              .length,
          { id: document.id, marker }
        )
      )
      .toBe(1);
  } finally {
    await electronApp
      .evaluate(() =>
        (
          globalThis as unknown as { __waypointTest: SettlementTestBridge }
        ).__waypointTest.releaseNativeDocumentSettlementForTest()
      )
      .catch(() => undefined);
    await Promise.all(clients.map((client) => client.close().catch(() => undefined)));
  }
});
