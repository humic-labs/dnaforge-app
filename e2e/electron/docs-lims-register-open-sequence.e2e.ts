// @electron-lane linux
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

import { parseGenBankFull, updateGenBankGeneticCodeComment } from '@waypoint/sequence-utils';

import { expect, resolveSequenceDocumentId, test as base } from './electron-fixtures';
import { declareStandaloneGenBank } from './fixtures/standalone-genbank';
import {
  collectLimsRuntimeFailures,
  expandLimsRegistry,
  openLimsRegistry,
  registryRow,
} from './lims-shared';
import { pngAttachment } from '../helpers/test-attachments';

const FILE_NAME = 'Docs_register_sequence_02.gb';
const BASES = 'ATGGCTGAATTTCCGAAAGGTTCTTATTAA';
const source = [
  'LOCUS       Docs_register_sequence_02 30 bp    DNA     linear   SYN 14-SEP-2026',
  'DEFINITION  DNAForge documentation registration fixture.',
  'ORIGIN',
  `        1 ${BASES.toLowerCase()}`,
  '//',
  '',
].join('\n');

const test = base.extend({
  workspace: async ({ workspace }, use) => {
    writeFileSync(join(workspace.dir, FILE_NAME), source);
    declareStandaloneGenBank(workspace, FILE_NAME);
    workspace.git(`add -- ${FILE_NAME} .forge/catalog.json`);
    workspace.git('commit -m "Declare the LIMS guide sequence"');
    await use(workspace);
  },
});

test('registers and previews the exact sequence from the LIMS guide', async ({
  page,
  workspace,
}) => {
  const associationPrompt = page.getByRole('status').filter({
    hasText: 'Make DNAForge the default app for',
  });
  await page.addLocatorHandler(associationPrompt, async () => {
    await associationPrompt.getByRole('button', { name: 'Not now', exact: true }).click();
  });
  const failures = collectLimsRuntimeFailures(page);
  const sequencePath = join(workspace.dir, FILE_NAME);
  await page
    .locator(`[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(sequencePath)}]`)
    .dblclick();
  await expect(page.locator('[data-testid="sequence-loaded"]')).toBeVisible({ timeout: 15000 });
  await expect(page.getByTestId('sequence-viewer-container')).toHaveAttribute(
    'data-sequence-view-mode',
    '2d'
  );
  const documentId = await resolveSequenceDocumentId(page, sequencePath);
  await expect(page.locator('[data-testid="lims-registration-badge"]')).toHaveText(
    'not registered'
  );

  const badge = page.getByTestId('lims-registration-badge');
  await expect(badge).not.toHaveAttribute('aria-haspopup');
  await page.getByTestId('toolbar-metadata').click();
  const drawer = page.getByTestId('sequence-metadata-drawer');
  await expect(drawer).toBeVisible();
  await expect(drawer.getByTestId('sequence-metadata-size')).toHaveText('30 bp');
  await expect(drawer.getByRole('button', { name: 'Edit Topology' })).toHaveCount(0);
  const fixedName = drawer.getByRole('status', { name: 'Sequence name', exact: true });
  await expect(fixedName).toHaveText('Docs_register_sequence_02');
  await expect(fixedName).toHaveJSProperty('tagName', 'OUTPUT');
  await expect(fixedName).toHaveCSS('user-select', 'text');
  const fixedTopology = drawer.getByRole('status', { name: 'Topology', exact: true });
  await expect(fixedTopology).toHaveText('Linear');
  await expect(fixedTopology).toHaveJSProperty('tagName', 'OUTPUT');
  await expect(fixedTopology).toHaveJSProperty('isContentEditable', false);
  await expect(fixedTopology).toHaveCSS('user-select', 'text');
  await expect(drawer.getByRole('combobox', { name: 'Topology' })).toHaveCount(0);
  await drawer.getByRole('button', { name: 'Edit Genetic code' }).click();
  await page.getByTestId('genetic-code-option-3').click();
  await drawer.getByTestId('sequence-metadata-save').click();
  const savedSource = updateGenBankGeneticCodeComment(source, 3);
  await expect.poll(() => readFileSync(sequencePath, 'utf8')).toBe(savedSource);
  await expect(drawer.getByTestId('sequence-metadata-save')).toHaveCount(0);
  expect(parseGenBankFull(readFileSync(sequencePath, 'utf8')).chosenGeneticCode).toBe(3);
  await drawer.getByRole('button', { name: 'Close metadata' }).click();
  await page.getByTestId('toolbar-metadata').click();
  await expect(drawer.getByRole('button', { name: 'Edit Genetic code' })).toContainText(
    'Yeast Mitochondrial'
  );
  await expect(drawer.getByTestId('lims-registry-history')).toBeVisible();
  await test
    .info()
    .attach('loose-file-metadata-before-registration', pngAttachment(await drawer.screenshot()));
  await drawer.getByTestId('sequence-metadata-register').click();
  await page
    .getByTestId('lims-registration-kind-picker')
    .getByTestId('lims-registration-kind-sequence')
    .click();
  await expect(page.getByText('Registered open sequence')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('[data-testid="lims-registration-badge"]')).toHaveText('registered');

  const candidates = await page.evaluate(
    (stableDocumentId) =>
      window.electronAPI.lims.getRegistrationBadgeCandidates({ documentId: stableDocumentId }),
    documentId
  );
  expect(candidates).toHaveLength(1);
  const registered = candidates[0];
  expect(registered.entity).toMatchObject({
    name: 'Docs_register_sequence_02',
    kind: 'sequence',
  });
  expect(registered.entity.id).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
  );
  expect(registered.entity.fields.sequence).toMatchObject({
    mode: 'file',
    documentId,
    topology: 'linear',
    geneticCode: 3,
    contentHash: `sha256:${createHash('sha256').update(savedSource).digest('hex')}`,
  });

  await expect(drawer.getByTestId('lims-registry-history')).toContainText('Registered');
  const entityHistory = await drawer.getByTestId('lims-registry-history').textContent();

  await openLimsRegistry(page);
  await page
    .locator('[data-testid="lims-registry-compact-search"]')
    .fill('Docs_register_sequence_02');
  await expandLimsRegistry(page);
  await expect(page.locator('[data-testid="lims-registry-search"]')).toHaveValue(
    'Docs_register_sequence_02'
  );
  await registryRow(page, registered.entity.id).click();

  const preview = page.locator('[data-testid="lims-registry-preview"]');
  await expect(preview).toContainText('Docs_register_sequence_02');
  expect(registered.entity.registryId).toMatch(/^dna\d{6}$/);
  await expect(preview).toContainText(registered.entity.registryId!);
  const metadata = preview.getByTestId('lims-registry-record-fields');
  const recordValue = (label: string) =>
    metadata
      .getByRole('term')
      .filter({ hasText: new RegExp(`^${label}$`) })
      .locator('..')
      .getByRole('definition');
  await expect(recordValue('Schema')).toHaveText(/^(?:DNA sequence|Sequence)$/);
  await expect(recordValue('Topology')).toHaveText('Linear');
  await expect(recordValue('Genetic code')).toHaveText('3 — Yeast Mitochondrial');
  await expect(
    preview.getByRole('region', { name: 'Sequence properties' }).locator('output')
  ).toHaveText('30 bp');
  await expect(metadata.getByRole('textbox')).toHaveCount(0);
  await expect(preview.getByTestId('lims-registry-history')).toHaveText(entityHistory ?? '');
  await test
    .info()
    .attach('loose-file-registry-details', pngAttachment(await preview.screenshot()));
  expect(readFileSync(sequencePath, 'utf8')).toBe(savedSource);
  expect(failures).toEqual([]);
});
