// @electron-lane linux
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { basename, relative, sep } from 'node:path';
import { test, expect, fileTreeItemByName } from './electron-fixtures';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { recordedAnnotationReceipt } from './helpers/annotation-recorded-receipt';

test.use({ sidecarOwnership: 'electron' });

for (const lostReceipt of [null, 'before-send', 'after-response'] as const) {
  test(`UI Apply uses the native journal and attributes the save to the human who clicked (${lostReceipt ?? 'ordinary'})`, async ({
    page,
    workspace,
    electronApp,
  }) => {
    test.setTimeout(60_000);
    await expect
      .poll(
        () =>
          electronApp.evaluate(
            () =>
              (
                globalThis as unknown as {
                  __waypointTest: { getSidecarSessionState(): { state: string } };
                }
              ).__waypointTest.getSidecarSessionState().state
          ),
        { timeout: 45_000 }
      )
      .toBe('ready');
    await fileTreeItemByName(page, basename(workspace.gbFile)).dblclick();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
    const input = await page.evaluate(() => {
      const bridge = window.__test;
      if (!bridge) throw new Error('The test bridge is missing.');
      const id = bridge.getLoadedSequences().activeDocumentId;
      const sequence = id ? bridge.getSequenceStore().sequences[id] : undefined;
      if (!sequence || !id) throw new Error('The real fixture document is not loaded.');
      return { id, request: { sequence: sequence.sequence, linear: !sequence.circular } };
    });
    const marker = 'E2E2728_native_UI_saved';
    const client = new Client({ name: 'e2e2728-ui-recorded-fixture', version: '0.0.0' });
    await client.connect(await createElectronMcpStdioTransport(page));
    async function call(name: string, args: Record<string, unknown>) {
      const response = await client.callTool({ name, arguments: args });
      expect(response.isError, JSON.stringify(response)).not.toBe(true);
      if (!response.structuredContent) throw new Error(`No structured result from ${name}.`);
      return response.structuredContent;
    }
    try {
      const catalog = await call('operations.discover', {});
      const imported = await call('operations.annotation.import_recorded', {
        subject: { scope_id: catalog.scope_id, subject_id: input.id },
        receipt: await recordedAnnotationReceipt({
          request: input.request,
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
      const row = page.getByTestId(`job-row-${imported.id}`);
      await expect(row).toBeVisible();
      await row.getByRole('button', { name: 'Open result', exact: true }).click();
      const apply = page.getByRole('button', { name: 'Apply (1)', exact: true });
      await expect(apply).toBeEnabled();
      if (lostReceipt)
        await electronApp.evaluate(
          (_electron, mode) =>
            (
              globalThis as unknown as {
                __waypointTest: {
                  failNativeDocumentSettlementForTest(mode: 'before-send' | 'after-response'): void;
                };
              }
            ).__waypointTest.failNativeDocumentSettlementForTest(mode),
          lostReceipt
        );
      const responsePromise = page.waitForResponse(
        (response) =>
          response.request().method() === 'POST' &&
          new URL(response.url()).pathname === '/operations/annotation/documents/apply',
        { timeout: 10_000 }
      );
      await apply.click();
      const response = await responsePromise;
      expect(response.status()).toBe(200);
      const receipt = await response.json();
      expect(receipt).toMatchObject({
        actionId: expect.any(String),
        outcome: {
          status: 'saved',
          checkpoint: { status: 'committed' },
          display: 'refreshed',
        },
      });
      const history = await call('operations.actions', { operation_id: imported.id });
      expect(
        (history.actions as Array<{ action: string }>).filter(
          (action) => action.action === 'apply_to_document'
        )
      ).toHaveLength(1);
      expect(
        await electronApp.evaluate(() =>
          (
            globalThis as unknown as {
              __waypointTest: { getNativeDocumentSettlementAttemptsForTest(): number };
            }
          ).__waypointTest.getNativeDocumentSettlementAttemptsForTest()
        )
      ).toBe(lostReceipt ? 2 : 1);
      expect(history.actions).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: receipt.actionId,
            action: 'apply_to_document',
            actor_kind: 'human',
            channel: 'desktop_ui',
            outcome: 'document_saved',
          }),
        ])
      );
      const saved = readFileSync(workspace.gbFile, 'utf8');
      expect(saved).toContain(marker);
      expect(saved).toContain(receipt.actionId);
      expect(
        execFileSync(
          'git',
          [
            '-C',
            workspace.dir,
            'show',
            `HEAD:${relative(workspace.dir, workspace.gbFile).split(sep).join('/')}`,
          ],
          { encoding: 'utf8' }
        )
      ).toBe(saved);
      await page.reload();
      await expect
        .poll(() =>
          page.evaluate(
            ({ id, marker }) =>
              window.__test
                ?.getSequenceStore()
                .savedSequences[id]?.annotations?.filter((annotation) => annotation.name === marker)
                .length,
            { id: input.id, marker }
          )
        )
        .toBe(1);
    } finally {
      await client.close();
    }
  });
}
