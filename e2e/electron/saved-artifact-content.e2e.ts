// @electron-lane linux
import type { InstalledRendererTestWindow } from '../../apps/desktop/src/test/renderer-test-bridge';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import type { useDesignStore } from '../../apps/desktop/src/features/design/store';
import type { SequenceDesign } from '../../apps/desktop/src/features/design/types';
import { collectPageErrors, expect, test } from './electron-fixtures';
import { projectResourceReferenceHref } from '../../apps/desktop/src/shared/project-resource-reference';
import {
  approveExpectedToolMutations,
  createTextSSE,
  createToolCallSSE,
  sendWhenReady,
  setupCapturingToolLLM,
} from './helpers/ai-tool-call-mock';

async function attachSavedFile(page: Page, entityType: string, path: string, label: string) {
  await page.getByTestId('ai-tools-button').click();
  await setupCapturingToolLLM(page, [
    createToolCallSSE([
      { name: 'create_reference', input: { entityType, displayLabel: label, filePath: path } },
    ]),
    createTextSSE('The saved reference is attached.'),
  ]);
  await sendWhenReady(page, 'Attach the saved file here.');
  await approveExpectedToolMutations(page, ['create_reference']);
  await expect(
    page.locator(
      '[data-testid="tool-result"][data-tool-name="create_reference"][data-tool-status="completed"]'
    )
  ).toBeAttached({ timeout: 30_000 });
  const chip = page.locator('[data-testid^="ref-chip-"]').filter({ hasText: label });
  await expect(chip).toHaveCount(1);
  return chip;
}

async function attachSavedCsvInNotebook(page: Page, workspaceRoot: string) {
  const rootName = await page.evaluate(async (workspaceRoot) => {
    const folders = await window.__test!.getWorkspaceFoldersForTest();
    const folder = folders.find((folder) => folder.path === workspaceRoot);
    if (!folder) throw Error('The CSV owning project is not mounted.');
    return folder.name;
  }, workspaceRoot);
  const resolveResource = () =>
    page.evaluate(
      (href) => window.electronAPI.fs.resolveProjectResourceReference(href).catch(() => null),
      `dnaforge-chat://workspace/${encodeURIComponent(rootName)}/primers-to-order.csv`
    );
  await expect
    .poll(resolveResource)
    .toMatchObject({ path: join(workspaceRoot, 'primers-to-order.csv') });
  const resource = await resolveResource();
  if (!resource) throw Error('The saved CSV project resource is unavailable.');
  await page.evaluate(
    async ({ workspaceRoot, referenceUri }) => {
      await window.__test!.waitForNativeDocumentReadiness();
      const created = await window.electronAPI.notebook.create({
        title: 'Primer records',
        workspaceRoot,
        requestId: crypto.randomUUID(),
      });
      if (created.status !== 'created') throw Error('The native primer notebook was not created.');
      const inserted = await window.electronAPI.notebook.execute({
        documentId: created.snapshot.documentId,
        expectedRevision: created.snapshot.revision,
        operation: {
          kind: 'splice-blocks',
          index: 0,
          deleteCount: 1,
          blocks: [
            {
              type: 'paragraph',
              content: [
                {
                  type: 'mention',
                  attrs: { entityType: 'reference', label: 'Primer ordering table', referenceUri },
                },
              ],
            },
          ],
        },
      });
      const saved = await window.electronAPI.notebook.execute({
        documentId: inserted.documentId,
        expectedRevision: inserted.revision,
        operation: { kind: 'save' },
      });
      const app = window as unknown as InstalledRendererTestWindow;
      await app.__test.openWorkspaceDocumentForTest({ path: saved.path, label: saved.title });
    },
    { workspaceRoot, referenceUri: projectResourceReferenceHref(resource.reference) }
  );
  const chip = page
    .locator('[data-testid="mention-node"][data-entity-type="project-resource"]')
    .filter({ hasText: 'Primer ordering table' })
    .getByTestId('mention-chip');
  await expect(chip).toHaveCount(1);
  return chip;
}

test('a saved assembly card preserves all eight explicitly saved oligos', async ({
  page,
  workspace,
}) => {
  test.setTimeout(120_000);
  const errors = collectPageErrors(page);
  const id = await page.evaluate(() => {
    const store = window.__test!.getDesignStore() as ReturnType<typeof useDesignStore.getState>;
    const id = store.createDraftDesign('Four-part expression construct', 'gibson');
    for (const [index, bases] of ['ATGC', 'CGTA', 'GACT', 'TCAG'].entries()) {
      store.addRegion(id, {
        sourceSequenceId: `source-${index}`,
        sourceSequenceName: `Source ${index + 1}`,
        sourceStart: 0,
        sourceEnd: 160,
        sequence: bases.repeat(40),
        annotations: [],
      });
    }
    store.draftAssembly(id);
    return id;
  });
  await expect
    .poll(() =>
      page.evaluate((id) => window.__test!.getDesignStore().designs[id].designPrimers.length, id)
    )
    .toBe(4);
  const saved = await page.evaluate(
    async ({ id, workspaceRoot }) => {
      const app = window as unknown as {
        __test: {
          getDesignStore(): ReturnType<typeof useDesignStore.getState>;
          createDesignArtifactForTest(input: {
            workspaceRoot: string;
            design: SequenceDesign;
            fileName: string;
          }): Promise<{ artifact: { path: string } }>;
        };
      };
      const design = JSON.parse(
        JSON.stringify(app.__test.getDesignStore().designs[id])
      ) as SequenceDesign;
      const tails = [30, 20, 30, 51, 30, 51, 30, 30];
      design.version = 39;
      for (const [index, primer] of design.designPrimers
        .flatMap((pair) => [pair.forward, pair.reverse])
        .entries()) {
        const tail = 'ACGT'.repeat(13).slice(0, tails[index]);
        primer.manuallyEdited = true;
        primer.overhang = { sequence: tail, length: tail.length, tailLength: tail.length };
        primer.sequence = tail + primer.pbs.sequence;
      }
      app.__test.getDesignStore().deleteDesign(id);
      const created = await app.__test.createDesignArtifactForTest({
        workspaceRoot,
        design,
        fileName: `${design.name}.wpdesign.json`,
      });
      return { path: created.artifact.path, design };
    },
    { id, workspaceRoot: workspace.dir }
  );
  const bytes = readFileSync(saved.path);
  const chip = await attachSavedFile(page, 'assembly', saved.path, saved.design.name);
  await chip.click();
  await expect
    .poll(() =>
      page.evaluate((id) => window.__test!.getDesignStore().designs[id]?.designPrimers, id)
    )
    .toEqual(saved.design.designPrimers);
  expect(await page.evaluate((id) => window.__test!.getDesignStore().designs[id].version, id)).toBe(
    39
  );
  await expect(page.getByText('Design not found', { exact: true })).toHaveCount(0);
  await expect(page.getByTestId('toast-error')).toHaveCount(0);
  await expect(page.getByTestId('ai-error')).toHaveCount(0);
  expect(readFileSync(saved.path)).toEqual(bytes);
  expect(errors).toEqual([]);
});

test('a saved CSV reference opens its native table without changing its bytes', async ({
  page,
  workspace,
}) => {
  test.setTimeout(120_000);
  const errors = collectPageErrors(page);
  const path = join(workspace.dir, 'primers-to-order.csv');
  const sequence = 'ACGTACGTACGTACGTACGTACGTACGTACGTACGTACGT';
  writeFileSync(path, `Name,Sequence\nTamB-F,${sequence}\n`);
  const bytes = readFileSync(path);
  const chip = await attachSavedCsvInNotebook(page, workspace.dir);
  await chip.click();
  await expect(page.getByTestId('tabular-file-viewer')).toBeVisible();
  await expect(page.getByTestId('table-grid')).toContainText(sequence);
  const tabs = await page.evaluate(() =>
    Object.values(window.__test!.getCanvasStore().panels)
      .flatMap((panel) => panel.tabs)
      .filter((tab) => tab.type === 'table' || tab.type === 'file')
      .map((tab) => ({ type: tab.type, entityId: tab.entityId }))
  );
  expect(tabs).toEqual([{ type: 'table', entityId: path }]);
  await expect(page.getByTestId('toast-error')).toHaveCount(0);
  await expect(page.getByTestId('ai-error')).toHaveCount(0);
  expect(readFileSync(path)).toEqual(bytes);
  expect(errors).toEqual([]);
});
