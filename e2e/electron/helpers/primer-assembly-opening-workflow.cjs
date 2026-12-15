const assert = require('node:assert/strict');
const { readdirSync, readFileSync } = require('node:fs');
const { join } = require('node:path');
const { expect } = require('@playwright/test');

function openingFixture(workspaceRoot, caseRelativePath) {
  const caseRoot = join(workspaceRoot, caseRelativePath);
  const primers = readdirSync(join(caseRoot, 'Attached primers'))
    .filter((name) => name.endsWith('.primer.json'))
    .sort()
    .map((name) => {
      const path = join(caseRoot, 'Attached primers', name);
      return { path, artifact: JSON.parse(readFileSync(path, 'utf8')) };
    });
  const assemblies = readdirSync(join(caseRoot, 'Final assemblies'))
    .sort()
    .map((name) => {
      const path = join(caseRoot, 'Final assemblies', name);
      const document = JSON.parse(readFileSync(join(path, '.forge', 'plasmid.json'), 'utf8'));
      const product = readFileSync(join(path, document.product.file), 'utf8');
      const origin = product.split(/\r?\nORIGIN\s*\r?\n/u)[1]?.split('//')[0];
      assert.ok(origin, `Missing GenBank bases: ${path}`);
      return { path, document, length: origin.replace(/[^a-z]/giu, '').length };
    });
  assert.ok(
    primers.length > 0 && assemblies.length > 0,
    'Both reported document families are required'
  );
  return { workspaceRoot, caseRelativePath, primers, assemblies };
}

async function driveOpeningWorkflow(page, fixture, step = async (_name, check) => check()) {
  const failures = [];
  const pageError = (error) => failures.push(error.message);
  const consoleError = (message) => {
    if (
      message.type() === 'error' &&
      /EISDIR|Failed to load file|Failed to open primer/iu.test(message.text())
    )
      failures.push(message.text());
  };
  page.on('pageerror', pageError);
  page.on('console', consoleError);
  const row = (path) =>
    page.locator(`[data-testid="file-tree-item"][data-entry-path=${JSON.stringify(path)}]`);
  const reveal = async (path) => {
    await page.evaluate((target) => window.__workspaceStore.getState().revealPath(target), path);
    await expect(row(path)).toBeVisible({ timeout: 20000 });
  };
  const assertNoFailure = async () => {
    expect(failures).toEqual([]);
    await expect(page.getByText('Opening primer…', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Failed to load file', { exact: true })).toHaveCount(0);
  };
  const assertSequence = async (assembly) => {
    await expect
      .poll(() => page.evaluate(() => window.__test.getLoadedSequences()), { timeout: 60000 })
      .toMatchObject({
        activeDocumentId: assembly.document.id,
        sequences: expect.arrayContaining([
          expect.objectContaining({ documentId: assembly.document.id, length: assembly.length }),
        ]),
      });
    await expect(page.locator('[data-testid="sequence-loaded"]:visible')).toBeVisible();
    await assertNoFailure();
  };
  try {
    const devPanel = page.locator('[data-testid="devpanel"][data-open="true"]');
    if (await devPanel.count())
      await devPanel.getByRole('button', { name: 'Close', exact: true }).press('Enter');
    if (!(await page.getByTestId('file-browser-scroll-container').isVisible()))
      await page.getByTestId('files-button').click();
    for (const primer of fixture.primers) {
      await reveal(primer.path);
      await row(primer.path).dblclick();
      await step(`Open primer ${primer.artifact.name}`, async () => {
        const editor = page.locator('[data-testid="primer-creation-tab"]:visible');
        await expect(editor).toBeVisible({ timeout: 10000 });
        await expect(editor.getByTestId('primer-sequence-input')).toHaveValue(
          primer.artifact.oligo?.notation ?? primer.artifact.sequence.bases
        );
        await expect
          .poll(() =>
            page.evaluate(() => {
              const state = window.__test.getCanvasState();
              const panel = state.panels.find((candidate) => candidate.id === state.focusedPanelId);
              return panel?.tabs.find((tab) => tab.id === panel.activeTabId);
            })
          )
          .toMatchObject({ type: 'primer', label: primer.artifact.name });
        await assertNoFailure();
      });
    }
    for (const assembly of fixture.assemblies) {
      await reveal(assembly.path);
      await row(assembly.path).dblclick();
      await step(`Open assembly ${assembly.document.name}`, () => assertSequence(assembly));
    }
    return {
      status: 'passed',
      primerCount: fixture.primers.length,
      assemblyCount: fixture.assemblies.length,
      failures,
    };
  } finally {
    page.off('pageerror', pageError);
    page.off('console', consoleError);
  }
}

async function driveRawPackageOpeningWorkflow(
  page,
  fixture,
  step = async (_name, check) => check()
) {
  const failures = [];
  const pageError = (error) => failures.push(error.message);
  const consoleError = (message) => {
    if (
      message.type() === 'error' &&
      /EISDIR|Failed to load file|Failed to open primer/iu.test(message.text())
    )
      failures.push(message.text());
  };
  page.on('pageerror', pageError);
  page.on('console', consoleError);
  try {
    for (const assembly of fixture.assemblies) {
      const result = await page.evaluate(
        (path) => window.__test.openDocument({ target: { kind: 'file', path } }),
        assembly.path
      );
      await step(`Open package locator ${assembly.document.name}`, async () => {
        expect(result).toMatchObject({ status: 'presented', tabType: 'sequence' });
        await expect
          .poll(() => page.evaluate(() => window.__test.getLoadedSequences()), { timeout: 60000 })
          .toMatchObject({
            activeDocumentId: assembly.document.id,
            sequences: expect.arrayContaining([
              expect.objectContaining({
                documentId: assembly.document.id,
                length: assembly.length,
              }),
            ]),
          });
        await expect(page.locator('[data-testid="sequence-loaded"]:visible')).toBeVisible();
        await expect(page.getByText('Failed to load file', { exact: true })).toHaveCount(0);
        await expect(page.getByText('Opening primer…', { exact: true })).toHaveCount(0);
        expect(failures).toEqual([]);
      });
    }
    return { status: 'passed', packageCount: fixture.assemblies.length, failures };
  } finally {
    page.off('pageerror', pageError);
    page.off('console', consoleError);
  }
}

module.exports = { openingFixture, driveOpeningWorkflow, driveRawPackageOpeningWorkflow };
