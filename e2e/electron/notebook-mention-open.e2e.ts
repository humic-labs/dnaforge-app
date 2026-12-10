// @electron-lane linux
import { test as base } from './electron-fixtures';
import { expect } from '@playwright/test';
import { createTestWorkspace } from './fixtures/git-workspace';
import { openVerifiedFileTreeDocument } from './helpers/file-tree-document';
import { cpSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';

const BUNDLE = join(
  __dirname,
  '../../apps/desktop/resources/sample-workspaces/standard-samples/workspace'
);

const NB_DIR = 'notebooks/MoClo Golden Gate — red fluorescent transcription unit';
const NOTEBOOK_JSON = `${NB_DIR}/.forge/notebook.json`;
const DESIGN_REL = 'designs/EGFP expression cassette.wpdesign.json';

const CONTENT = [
  NOTEBOOK_JSON,
  `${NB_DIR}/MoClo Golden Gate — red fluorescent transcription unit.md`,
  DESIGN_REL,
  'sequences/kits/moclo-cidar/J23106_AB',
  'sequences/kits/moclo-cidar/B0034m_BC',
  'sequences/kits/moclo-cidar/E1010m_CD',
  'sequences/kits/moclo-cidar/B0015_DE',
  'sequences/kits/moclo-cidar/DVA_AE',
];

const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'notebook-mention' });
    for (const rel of CONTENT) {
      const dest = join(ws.dir, rel);
      mkdirSync(dirname(dest), { recursive: true });
      cpSync(join(BUNDLE, rel), dest, { recursive: true });
    }

    const nbPath = join(ws.dir, NOTEBOOK_JSON);
    const notebook = JSON.parse(readFileSync(nbPath, 'utf8')) as {
      content: { content: unknown[] };
    };
    notebook.content.content.push({
      type: 'paragraph',
      content: [
        { type: 'text', text: 'Assembled construct — ' },
        {
          type: 'mention',
          attrs: {
            id: DESIGN_REL,
            label: 'EGFP expression cassette (Golden Gate)',
            entityType: 'design',
            entityId: DESIGN_REL,
          },
        },
        { type: 'text', text: '.' },
      ],
    });
    writeFileSync(nbPath, JSON.stringify(notebook, null, 2));

    ws.git('add .');
    ws.git('commit -m "add notebook, design, sequences"');
    await use(ws);
    ws.cleanup();
  },
});

test('notebook @-mention click opens the sequence and the design', async ({ page }) => {
  await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 20_000 });

  await page.locator('[data-testid="file-tree-item"]', { hasText: 'notebooks' }).first().click();
  const notebookItem = page
    .locator('[data-testid="file-tree-item"]', { hasText: 'MoClo Golden Gate' })
    .first();
  await notebookItem.waitFor({ timeout: 10_000 });
  await openVerifiedFileTreeDocument(notebookItem);

  await page.waitForSelector('.ProseMirror', { timeout: 15_000 });
  const seqMention = page.locator('.mention', { hasText: 'E1010m' }).first();
  await seqMention.waitFor({ timeout: 10_000 });

  await expect(page.locator('[data-testid="sequence-viewer-container"]')).toHaveCount(0);

  await seqMention.click();
  await page.waitForSelector('[data-testid="sequence-viewer-container"]', { timeout: 15_000 });

  await openVerifiedFileTreeDocument(notebookItem);
  const designMention = page.locator('.mention', { hasText: 'EGFP expression cassette' }).first();
  await designMention.waitFor({ timeout: 10_000 });
  await expect(page.locator('[data-testid="junction-workbench"]')).toHaveCount(0);
  await designMention.click();
  await page.waitForSelector('[data-testid="design-rename-button"]', { timeout: 15_000 });
  await expect(page.getByRole('heading', { name: 'Empty Design' })).toBeVisible({ timeout: 5_000 });
  const assemblyStep = page.getByTestId('assembly-drawer-step-assembly');
  await expect(assemblyStep).toBeVisible({ timeout: 5_000 });
  await expect(assemblyStep.getByTestId('junction-workbench')).toBeAttached();
  await expect(page.getByTestId('assembly-empty-parts-cue')).toBeVisible();
});
