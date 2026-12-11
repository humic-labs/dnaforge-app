// @electron-lane linux
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { JSONContent } from '@tiptap/core';
import { execFileSync } from 'node:child_process';
import { dirname } from 'node:path';
import { test, expect } from './electron-fixtures';
import { withLocalMcpGrant } from './helpers/mcp-stdio-launch';
import { preserveDigestClipboard } from './helpers/digest-clipboard-custody';
import { listAllTools } from './helpers/mcp-tool-list';

type Reference = {
  referenceId: string;
  inlineLink: string;
  registryEntityId?: string;
  externalUrl?: string;
};
type Entry = { documentId?: string; name: string };
type Design = {
  designId: string;
  name: string;
  version: number;
  status: string;
  primers: Array<{ forward: { id: string; sequence: string; oligo: { notation: string } | null } }>;
};
type Primer = {
  primerId: string;
  registryEntityId: string;
  name: string;
  artifactRevision: number;
  sequence: { bases: string };
  idtNotation: string;
  workspaceRoot?: string;
  designProvenance?: { target: { documentId: string; projectId?: string } };
  bindings: Array<{
    id: string;
    alignment: unknown;
    target: { documentId: string; projectId?: string };
    coordinates: { start: number; end: number };
  }>;
};
type Notebook = {
  notebookId: string;
  title: string;
  revision: string;
  content: JSONContent;
  provenance: Array<{ actor: string; operationId: string }>;
};

const BASES = 'CAGCTTTTGTTCCCTTTAGTGAGGGTTAATTG';
const NOTATION = `/5Phos/${BASES}/3SpC3/`;

test('@tripwire external agents preserve native drafts, exact oligos, notebook tables and scoped links', async ({
  page,
  electronApp,
  relaunchElectron,
}) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  const observations: Record<string, unknown> = {};
  const calls: Array<{ name: string; args: Record<string, unknown>; envelope: unknown }> = [];
  observations.calls = calls;
  let coldUrl = '';
  let coldSourceId = '';
  page.on('pageerror', (error) => errors.push(error.message));
  await page.waitForFunction(() =>
    Boolean(
      (window as unknown as { __scenarios?: { applyDevScenarioPreset?: unknown } }).__scenarios
        ?.applyDevScenarioPreset
    )
  );
  await page.evaluate(async () => {
    await (
      window as unknown as {
        __scenarios: { applyDevScenarioPreset: (id: string) => Promise<void> };
      }
    ).__scenarios.applyDevScenarioPreset('agent-scientific-authoring');
    await window.__test!.rebindRendererAgentBridgeForTest();
  });
  const folders = await page.evaluate(() => window.__test!.getWorkspaceFoldersForTest());
  const root = folders.find((folder) => folder.name === 'Primer development')!.path;
  const otherRoot = folders.find((folder) => folder.name === 'Source controls')!.path;
  const client = new Client({ name: 'e2e3661-native-authoring', version: '1.0.0' });
  await withLocalMcpGrant(
    page,
    client,
    async () => {
      async function call<T = Record<string, unknown>>(
        name: string,
        args: Record<string, unknown> = {},
        failure = false
      ): Promise<T> {
        const response = await client.callTool({ name, arguments: args });
        const text = response.content.find((item) => item.type === 'text');
        const envelope =
          response.structuredContent ?? JSON.parse(text?.type === 'text' ? text.text : '{}');
        calls.push({ name, args, envelope });
        if (!failure)
          expect(envelope, `${name}: ${JSON.stringify(envelope)}`).toMatchObject({ ok: true });
        else expect(response.isError, `${name}: ${JSON.stringify(envelope)}`).toBe(true);
        return (envelope.ok === true ? envelope.result : envelope) as T;
      }
      expect(client.getInstructions()).toContain('Persist every selected oligo');
      const workspace = await call<{ capabilities: string[] }>('get_workspace');
      expect(workspace.capabilities).toEqual(
        expect.arrayContaining(['edit-primers', 'edit-assembly', 'edit-protocols'])
      );
      const tools = (await listAllTools(client)).tools;
      expect(tools.find((tool) => tool.name === 'draft_design_assembly')?.description).toContain(
        'graduating an assembly into a finished plasmid is a user action'
      );
      const primary = await call<{ entries: Entry[] }>('list_files', {
        path: root,
        recursive: true,
      });
      const sources = await call<{ entries: Entry[] }>('list_files', {
        path: otherRoot,
        recursive: true,
      });
      const sourceId = primary.entries.find((entry) => entry.documentId)!.documentId!;
      const otherId = sources.entries.find((entry) => entry.name === 'pUC19')!.documentId!;
      const gfpId = sources.entries.find((entry) => entry.name === 'sfGFP')!.documentId!;
      let genomicId = '';
      let discovery:
        | {
            biologyResolution: {
              recommendedDocumentId: string | null;
              matchingSourceExists: boolean;
            };
          }
        | undefined;
      await expect
        .poll(
          async () => {
            discovery = await call<{
              biologyResolution: {
                recommendedDocumentId: string | null;
                matchingSourceExists: boolean;
              };
            }>('list_files', { recursive: true, biologyQuery: 'YER095W' });
            expect(discovery.biologyResolution.matchingSourceExists).toBe(true);
            genomicId = discovery.biologyResolution.recommendedDocumentId ?? '';
            return genomicId;
          },
          {
            timeout: 60_000,
            message: 'the chromosome V source never became an inspectable sequence document',
          }
        )
        .not.toBe('');
      const features = await call<{
        coordinateSystem: string;
        features: Array<{ start: number; end: number }>;
      }>('find_features', { documentId: genomicId, query: 'YER095W', type: 'CDS' });
      expect(features.coordinateSystem).toBe('one_based_inclusive');
      expect(features.features).toEqual([expect.objectContaining({ start: 349980, end: 351182 })]);
      const gene = await call<{ sequence: string; coordinateSystem: string }>('get_sequence', {
        documentId: genomicId,
        start: 349980,
        end: 351182,
      });
      expect(gene.coordinateSystem).toBe('one_based_inclusive');
      expect(gene.sequence).toHaveLength(1203);
      const genomicDesign = await call<{
        designId: string;
        target: { start: number; end: number; projectId: string };
        pairs: Array<{
          forward: {
            candidateId: string;
            pbsSequence: string;
            binding: { start: number; end: number; strand: number };
          };
        }>;
      }>('design_primers', {
        documentId: genomicId,
        target: {
          start: features.features[0].start,
          end: features.features[0].end,
          coordinateSystem: 'one_based_inclusive',
        },
        application: 'pcr',
        tmModel: 'local',
        numReturn: 1,
        parameters: { productMinSize: 1250, productMaxSize: 2000 },
      });
      expect(genomicDesign.target).toMatchObject({ start: 349979, end: 351182 });
      const candidate = genomicDesign.pairs[0].forward;
      const genomicOligo = await call<Primer>('save_designed_primer', {
        designId: genomicDesign.designId,
        candidateId: candidate.candidateId,
        name: 'RAD51 genomic forward',
        workspace: root,
        artifactPath: 'primers/RAD51-forward.primer.json',
      });
      expect(genomicOligo, `save_designed_primer: ${JSON.stringify(genomicOligo)}`).toMatchObject({
        saved: true,
        primerId: expect.any(String),
        artifactRevision: expect.any(Number),
      });
      await call('add_primer_binding', {
        workspace: root,
        primerId: genomicOligo.primerId,
        targetDocumentId: genomicId,
        ...candidate.binding,
        expectedArtifactRevision: genomicOligo.artifactRevision,
        validationMode: 'confirmed',
        maxMismatches: 0,
      });
      const genomicPrimer = await call<Primer>('get_primer', {
        workspace: root,
        primerId: genomicOligo.primerId,
      });
      expect(genomicPrimer.workspaceRoot).toBe(root);
      expect(genomicPrimer.designProvenance?.target).toMatchObject({
        documentId: genomicId,
        projectId: genomicDesign.target.projectId,
      });
      expect(genomicPrimer.bindings[0].target).toMatchObject({
        documentId: genomicId,
        projectId: genomicDesign.target.projectId,
      });
      const crossBinding = await call<Reference>('create_reference', {
        entityType: 'primer',
        primerId: genomicOligo.registryEntityId,
        workspace: root,
        bindingId: genomicPrimer.bindings[0].id,
        displayLabel: 'cross_binding',
      });
      observations.genomicAuthoring = {
        discovery,
        features,
        genomicDesign,
        genomicOligo,
        genomicPrimer,
        crossBinding,
      };
      const created = await call<{ designId: string }>('create_design', {
        name: 'Authored draft',
        assemblyMethod: 'gibson',
        destinationProject: 'Primer development',
      });
      const designId = created.designId;
      await call('add_design_region', { designId, documentId: sourceId, start: 1, end: 2000 });
      await call('add_design_region', { designId, documentId: gfpId, start: 1, end: 717 });
      expect(await call('draft_design_assembly', { designId })).toMatchObject({ drafted: true });
      let design = await call<Design>('get_design', { designId });
      const primerId = design.primers[0].forward.id;
      expect(
        await call('update_assembly_primer', {
          designId,
          primerId,
          expectedDesignVersion: design.version,
          oligo: { vendor: 'idt', notation: NOTATION },
          annealingLength: 24,
        })
      ).toMatchObject({ changed: true });
      expect(await call('draft_design_assembly', { designId })).toMatchObject({ drafted: true });
      design = await call<Design>('get_design', { designId });
      expect(design.primers[0].forward).toMatchObject({
        id: primerId,
        sequence: BASES,
        oligo: { notation: NOTATION },
      });
      expect(design.status).toBe('computed');
      const saved = await call<Primer>('create_primer', {
        workspace: root,
        name: 'P01 exact inventory',
        artifactPath: 'primers/P01.primer.json',
        oligo: { vendor: 'idt', notation: NOTATION },
        annealingLength: 24,
      });
      expect(saved).toMatchObject({
        changed: true,
        sequence: { bases: BASES },
        idtNotation: NOTATION,
      });
      const standalone = await call<Reference>('create_reference', {
        entityType: 'primer',
        displayLabel: 'P01',
        primerId: saved.registryEntityId,
      });
      expect(standalone.registryEntityId).toBe(saved.registryEntityId);
      expect(
        await call(
          'create_reference',
          {
            entityType: 'primer',
            displayLabel: 'Missing',
            primerId: 'nonexistent-oligo',
          },
          true
        )
      ).toMatchObject({
        ok: false,
        error: {
          code: 'REFERENCE_REJECTED',
          message: expect.stringContaining('existing canonical oligo'),
          details: { stateChanged: false, partialEffects: [] },
        },
      });
      await call('add_primer_binding', {
        primerId: saved.primerId,
        targetDocumentId: sourceId,
        start: 100,
        end: 124,
        strand: 1,
        expectedArtifactRevision: saved.artifactRevision,
        validationMode: 'manual',
        maxMismatches: 3,
      });
      const primer = await call<Primer>('get_primer', {
        workspace: root,
        primerId: saved.primerId,
      });
      expect(primer.bindings).toHaveLength(1);
      expect(primer.bindings[0].alignment).toBeNull();
      const inputs = {
        source: { entityType: 'sequence', entityId: sourceId },
        region: { entityType: 'sequence_region', entityId: sourceId, start: 100, end: 200 },
        cross: { entityType: 'sequence', entityId: otherId, workspace: otherRoot },
        primer: { entityType: 'primer', entityId: saved.registryEntityId },
        binding: {
          entityType: 'primer',
          entityId: saved.registryEntityId,
          bindingId: primer.bindings[0].id,
        },
        assembly: { entityType: 'assembly', entityId: designId },
      };
      const references: Record<string, Reference> = {};
      for (const [key, input] of Object.entries(inputs)) {
        const reference = await call<Reference>('create_notebook_reference', input);
        if (input.entityType === 'primer')
          expect(reference.registryEntityId).toBe(saved.registryEntityId);
        references[key] = reference;
      }
      const genericBinding = await call<Reference>('create_reference', {
        entityType: 'primer',
        displayLabel: 'P01 binding',
        primerId: saved.registryEntityId,
        bindingId: primer.bindings[0].id,
        workspace: root,
      });
      expect(genericBinding.registryEntityId).toBe(saved.registryEntityId);
      references.primer = standalone;
      references.binding = genericBinding;
      references.cross_binding = crossBinding;
      const text = (value: string) => ({ text: value });
      const ref = (key: string) => ({ text: key, referenceId: references[key].referenceId });
      const blocks = [
        {
          type: 'table',
          rows: [
            [[text('Source')], [text('Interval')]],
            [[ref('source')], [ref('region')]],
            [[ref('cross')], [text('Distinct clone')]],
            [[ref('cross_binding')], [text('Oligo owner differs from source project')]],
          ],
        },
        {
          type: 'table',
          rows: [
            [[text('Primer')], [text('Exact bases')], [text('Notation')]],
            [[ref('primer')], [text(primer.sequence.bases)], [text(primer.idtNotation)]],
            [[ref('binding')], [text('101–124')], [text('Unconfirmed')]],
          ],
        },
        {
          type: 'table',
          rows: [
            [[text('Assembly')], [text('State')]],
            [[ref('assembly')], [text('Native draft')]],
          ],
        },
      ];
      const input = {
        workspace: root,
        title: 'Native authoring acceptance',
        intentId: 'one-authoring-intent',
        blocks,
      };
      const notebook = await call<Notebook>('create_notebook', input);
      expect((await call<Notebook>('create_notebook', input)).notebookId).toBe(notebook.notebookId);
      expect(notebook.provenance[0]).toMatchObject({
        actor: 'agent',
        operationId: expect.any(String),
      });
      const updated = await call<Notebook>('update_notebook', {
        workspace: root,
        notebookId: notebook.notebookId,
        expectedRevision: notebook.revision,
        blocks: [{ type: 'paragraph', content: [text('Saved through native authoring.')] }],
      });
      expect(
        await call(
          'update_notebook',
          {
            workspace: root,
            notebookId: notebook.notebookId,
            expectedRevision: notebook.revision,
            blocks: [{ type: 'paragraph', content: [text('Stale content')] }],
          },
          true
        )
      ).toMatchObject({ ok: false });
      expect(
        (await call<Notebook>('get_notebook', { workspace: root, notebookId: notebook.notebookId }))
          .revision
      ).toBe(updated.revision);
      await call('open_tab', {
        type: 'page',
        entityId: notebook.notebookId,
        label: notebook.title,
      });
      await expect(page.locator('.tiptap table')).toHaveCount(3);
      await expect(page.locator('.tiptap')).toContainText(BASES);
      await expect(page.locator('.tiptap')).toContainText(NOTATION);
      expect(
        await page
          .locator('.tiptap table')
          .evaluateAll((tables) =>
            tables.every((table) => table.scrollWidth <= table.clientWidth + 1)
          )
      ).toBe(true);
      for (const [key, entityId] of Object.entries({
        source: sourceId,
        region: sourceId,
        cross: otherId,
        cross_binding: genomicId,
        primer: `${root}/primers/P01.primer.json`,
        binding: sourceId,
        assembly: designId,
      })) {
        await page
          .locator('.tiptap')
          .getByRole('link', { name: new RegExp(`^${key}, `, 'u') })
          .click();
        await expect
          .poll(() =>
            page.evaluate((id) => {
              const store = (
                window as unknown as {
                  __canvasStore: {
                    getState: () => {
                      panels: Record<
                        string,
                        { activeTabId: string; tabs: Array<{ id: string; entityId: string }> }
                      >;
                    };
                  };
                }
              ).__canvasStore.getState();
              return Object.values(store.panels).some((panel) =>
                panel.tabs.some((tab) => tab.id === panel.activeTabId && tab.entityId === id)
              );
            }, entityId)
          )
          .toBe(true);
        if (key === 'region')
          await expect(page.getByTestId('selection-length')).toHaveText('101 bp');
        if (key === 'cross_binding')
          await expect(page.getByTestId('selection-length')).toHaveText(
            `${candidate.pbsSequence.length} bp`
          );
        if (key === 'binding')
          await expect(page.getByTestId('selection-length')).toHaveText('24 bp');
      }
      const pastedText = 'E2E-3661 synthetic table';
      const clipboard = await preserveDigestClipboard([pastedText]);
      try {
        await page.locator('.tiptap > p').last().click();
        await page.keyboard.press('Enter');
        await electronApp.evaluate(
          ({ clipboard, ClipboardItem }, value) =>
            clipboard.write([
              new ClipboardItem({ 'text/plain': value.text, 'text/html': value.html }),
            ]),
          {
            text: pastedText,
            html: `<table><tr><th>Source</th><th>Interval</th></tr><tr><td><a href="entity://workspace/${sourceId}">Legacy source</a></td><td><a href="${references.region.inlineLink}">Pasted source region</a></td></tr></table>`,
          }
        );
        await clipboard.claimSyntheticText(pastedText);
        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+v' : 'Control+v');
        await expect(page.locator('.tiptap table')).toHaveCount(4);
        await expect
          .poll(
            async () =>
              (
                await call<Notebook>('get_notebook', {
                  workspace: root,
                  notebookId: notebook.notebookId,
                })
              ).content.content?.filter(
                (node) =>
                  node.type === 'table' || (node.type === 'embed' && node.attrs?.type === 'table')
              ).length
          )
          .toBe(4);
      } finally {
        await clipboard();
      }
      await expect
        .poll(() =>
          page.evaluate((id) => window.__test!.getPageStore().dirtyIds.has(id), notebook.notebookId)
        )
        .toBe(false);
      await page.evaluate((id) => {
        const store = window.__test!.getCanvasStore();
        const owner = Object.values(store.panels).find((panel) =>
          panel.tabs.some((tab) => tab.entityId === id)
        );
        if (!owner) throw new Error('Notebook tab is missing.');
        store.focusPanel(owner.id);
      }, notebook.notebookId);
      expect(await call('close_tab')).toMatchObject({ closed: true });
      await call('open_tab', {
        type: 'page',
        entityId: notebook.notebookId,
        label: notebook.title,
      });
      await expect(page.locator('.tiptap table')).toHaveCount(4);
      const showNotebook = async () => {
        await page.getByRole('tab').filter({ hasText: notebook.title }).click();
        await expect(page.locator('.tiptap table')).toHaveCount(4);
      };
      await page.getByRole('link', { name: 'Pasted source region' }).click();
      await expect(page.getByTestId('selection-length')).toHaveText('101 bp');
      await showNotebook();
      await page.getByRole('link', { name: /^Legacy source, /u }).click();
      await expect
        .poll(() =>
          page.evaluate((id) => {
            const store = window.__test!.getCanvasStore();
            return Object.values(store.panels).some((panel) =>
              panel.tabs.some((tab) => tab.id === panel.activeTabId && tab.entityId === id)
            );
          }, sourceId)
        )
        .toBe(true);
      await page.evaluate(
        async ({ root, sourceId }) => {
          const files = await window.__test!.queryCatalogFiles(`${root}/%`);
          const source = files.find(
            (file) => file.status === 'current' && file.entity_id === sourceId
          );
          if (!source) throw new Error('Canonical source location is missing.');
          const moved = await window.electronAPI.workspace.relocateEntityFile({
            workspaceRoot: root,
            oldPath: source.path,
            newPath: `${root}/primers/pUC19 moved`,
          });
          window.dispatchEvent(
            new CustomEvent('waypoint:workspace-file-relocated', {
              detail: { oldPath: source.path, newPath: moved.newPath },
            })
          );
        },
        { root, sourceId }
      );
      await showNotebook();
      await page.getByRole('link', { name: 'Pasted source region' }).click();
      await expect(page.getByTestId('selection-length')).toHaveText('101 bp');
      const navigation = await call<{
        externalUrl: string;
        target: { entityId: string; projectId: string; referenceId: string };
      }>('get_entity_link', {
        entityId: sourceId,
        workspace: root,
        referenceId: references.region.referenceId,
      });
      expect(navigation.target).toMatchObject({
        entityId: sourceId,
        referenceId: references.region.referenceId,
      });
      expect(navigation.externalUrl).toMatch(/^dnaforge(?:-dev|-beta)?:\/\/entity\/open\?/);
      observations.authoring = {
        capabilities: workspace.capabilities,
        root,
        otherRoot,
        sourceId,
        otherId,
        design,
        primer,
        references,
        notebook: await call('get_notebook', { workspace: root, notebookId: notebook.notebookId }),
        navigation,
      };
      coldUrl = navigation.externalUrl;
      coldSourceId = sourceId;
      await page.evaluate(() => {
        const store = window.__test!.getCanvasStore();
        for (const panel of Object.values(store.panels))
          for (const tab of [...panel.tabs]) store.closeTab(panel.id, tab.id);
      });
      if (process.platform === 'darwin') {
        const executable = await electronApp.evaluate(({ app }) => app.getPath('exe'));
        const bundle = dirname(dirname(dirname(executable)));
        expect(bundle.endsWith('.app')).toBe(true);
        execFileSync('/usr/bin/open', ['-g', '-a', bundle, navigation.externalUrl], {
          timeout: 15_000,
        });
      } else {
        await electronApp.evaluate(
          ({ app }, url) => app.emit('open-url', { preventDefault() {} }, url),
          navigation.externalUrl
        );
      }
      await expect(page.getByTestId('selection-length')).toHaveText('101 bp');
      await expect
        .poll(() =>
          page.evaluate(
            (id) =>
              Object.values(window.__test!.getCanvasStore().panels).some((panel) =>
                panel.tabs.some((tab) => tab.id === panel.activeTabId && tab.entityId === id)
              ),
            sourceId
          )
        )
        .toBe(true);
      if (process.platform === 'darwin') {
        const mainWindow = await electronApp.browserWindow(page);
        await mainWindow.evaluate((window) => window.minimize());
        const frontmost = () =>
          JSON.parse(
            execFileSync(
              '/usr/bin/osascript',
              [
                '-l',
                'JavaScript',
                '-e',
                'ObjC.import("AppKit"); const a=$.NSWorkspace.sharedWorkspace.frontmostApplication; JSON.stringify({pid:Number(a.processIdentifier)});',
              ],
              { encoding: 'utf8' }
            )
          ) as { pid: number };
        const mainPid = await electronApp.evaluate(() => process.pid);
        for (const kind of ['read', 'write', 'rejected']) {
          const before = frontmost();
          if (kind === 'read') await call('get_workspace');
          if (kind === 'write')
            expect(
              await call('update_primer', {
                workspace: root,
                primerId: primer.primerId,
                expectedArtifactRevision: primer.artifactRevision,
                notes: 'Background update',
              })
            ).toMatchObject({ changed: true });
          if (kind === 'rejected')
            expect(await call('configure_primer_tm', { model: 'local' }, true)).toMatchObject({
              ok: false,
              error: { code: 'INSUFFICIENT_SCOPE' },
            });
          expect(await mainWindow.evaluate((window) => window.isMinimized())).toBe(true);
          if (before.pid !== mainPid) expect(frontmost().pid).not.toBe(mainPid);
        }
      }
      expect(errors).toEqual([]);
    },
    { label: 'e2e3661-native-authoring' }
  );
  const coldApp = await relaunchElectron(undefined, 'app', coldUrl);
  const coldPage = await coldApp.firstWindow();
  coldPage.on('pageerror', (error) => errors.push(error.message));
  await expect(coldPage.getByTestId('selection-length')).toHaveText('101 bp', { timeout: 60_000 });
  await expect
    .poll(() =>
      coldPage.evaluate(
        (id) =>
          Object.values(window.__test!.getCanvasStore().panels).some((panel) =>
            panel.tabs.some((tab) => tab.id === panel.activeTabId && tab.entityId === id)
          ),
        coldSourceId
      )
    )
    .toBe(true);
  observations.coldStartup = {
    entityId: coldSourceId,
    url: coldUrl,
    selectedBases: await coldPage.getByTestId('selection-length').textContent(),
    errors,
  };
  await test.info().attach('native-scientific-authoring', {
    body: Buffer.from(JSON.stringify(observations, null, 2)),
    contentType: 'application/json',
  });
  expect(errors).toEqual([]);
});
