// @electron-lane linux
import { resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { reverseComplement } from '@waypoint/sequence-utils';
import { test, expect } from './electron-fixtures';
import { withLocalMcpGrant } from './helpers/mcp-stdio-launch';
import { callStdioTool } from './helpers/accepted-assembly-mcp';

for (const strand of [1, -1] as const) {
  test(`explicit tailed primer attachment renders the complete oligo on strand ${strand}`, async ({
    page,
  }, testInfo) => {
    test.setTimeout(120_000);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.waitForFunction(() => Boolean(window.__scenarios?.applyDevScenarioPreset));
    await page.evaluate(async () => {
      Object.assign(window, { __webglExposeForTests: true });
      await window.__scenarios.applyDevScenarioPreset('agent-scientific-authoring');
      await window.__test.rebindRendererAgentBridgeForTest();
    });
    const folders = await page.evaluate(() => window.__test.getWorkspaceFoldersForTest());
    const project = folders.find((folder) => folder.name === 'Primer development')!;
    const client = new Client({ name: `tailed-primer-${strand}`, version: '1.0.0' });
    await withLocalMcpGrant(
      page,
      client,
      async () => {
        const call = (name: string, args: Record<string, unknown>) =>
          callStdioTool(client, name, args);
        const imported = await call('import_sequence', {
          source: {
            kind: 'local_file',
            path: resolve(__dirname, '../../test-fixtures/sequences/circular/pUC19.gb'),
          },
          copyWithinProject: true,
          destinationFolder: `${project.name}/imports`,
          name: `tailed-primer-${strand}`,
        });
        const source = await call('get_sequence', {
          documentId: imported.documentId,
          start: 101,
          end: 124,
        });
        const pbs = strand === 1 ? source.sequence : reverseComplement(source.sequence);
        const tail = 'TTTTGG';
        const created = await call('create_primer', {
          name: `tailed-primer-${strand}`,
          workspace: project.path,
          artifactPath: `primers/tailed-primer-${strand}.primer.json`,
          oligo: { vendor: 'idt', notation: tail + pbs, orderType: 'dna' },
          annealingLength: 24,
        });
        const attached = await call('add_primer_binding', {
          primerId: created.primerId,
          workspace: project.path,
          expectedArtifactRevision: created.artifactRevision,
          targetDocumentId: imported.documentId,
          start: 100,
          end: 124,
          strand,
          maxMismatches: 0,
          validationMode: 'confirmed',
        });
        expect(attached.changed).toBe(true);
        const read = await call('get_primer', {
          primerId: created.primerId,
          workspace: project.path,
        });
        expect(read.sequence.bases.toUpperCase()).toBe((tail + pbs).toUpperCase());
        expect(read.bindings).toHaveLength(1);
        await call('open_tab', { type: 'sequence', entityId: imported.documentId });
        const sequencePane = page.locator(
          `[data-testid="sequence-loaded"][data-document-id="${imported.documentId}"]`
        );
        await expect(sequencePane).toBeVisible();
        await sequencePane.getByTestId('toolbar-primers').click();
        await page.locator(`[data-testid="primer-row-${read.bindings[0].id}"]`).click();
        await expect
          .poll(() =>
            page.evaluate(() => {
              const renderer = (
                window as unknown as {
                  __webglRenderer?: {
                    getPrimerDebugSnapshot(): {
                      drawnPrimers: number;
                      firstDrawnPrimer: { start: number; end: number } | null;
                    };
                  };
                }
              ).__webglRenderer;
              const snapshot = renderer?.getPrimerDebugSnapshot();
              return (
                snapshot && {
                  drawn: snapshot.drawnPrimers,
                  start: snapshot.firstDrawnPrimer?.start,
                  end: snapshot.firstDrawnPrimer?.end,
                }
              );
            })
          )
          .toEqual({ drawn: 1, start: strand === 1 ? 94 : 100, end: strand === 1 ? 124 : 130 });
        expect(errors).toEqual([]);
        await testInfo.attach('tailed-primer', {
          body: JSON.stringify({ read, strand, errors }),
          contentType: 'application/json',
        });
        await testInfo.attach('tailed-primer-canvas', {
          body: await page.screenshot(),
          contentType: 'image/png',
        });
      },
      {
        label: 'Explicit primer attachment',
        scopes: [
          'read-workspace',
          'read-sequences',
          'create-entity',
          'modify-tabs',
          'edit-primers',
        ],
      }
    );
  });
}
