// @electron-lane linux
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { test as base, expect } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import {
  sequenceFixtureTreeItem,
  waitForPackagedSequence,
} from './helpers/workspace-file-tree-readiness';
import type { ElectronApplication, Page } from '@playwright/test';

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({
      name: 'e2e3191-user-journey',
      fixture: 'structureS288cVps8',
    });
    const reference = parseGenBankFull(
      readFileSync(workspace.gbFile, 'utf8')
    ).sequence.toUpperCase();

    expect(reference.slice(255, 258)).toBe('GGG');
    expect(reference.slice(324, 327)).toBe('TTT');
    const alternate = [...reference];
    alternate[256] = 'A';
    alternate[325] = 'A';
    writeFileSync(join(workspace.dir, 'matching-clone.fasta'), `>matching-clone\n${reference}\n`);
    writeFileSync(
      join(workspace.dir, 'partial-clone.fasta'),
      `>partial-clone\n${reference.slice(150, 750)}\n`
    );
    writeFileSync(
      join(workspace.dir, 'partial-changed-clone.fasta'),
      `>partial-changed-clone\n${alternate.join('').slice(150, 750)}\n`
    );
    const ambiguous = [...reference];
    ambiguous[256] = 'N';
    writeFileSync(
      join(workspace.dir, 'ambiguous-clone.fasta'),
      `>ambiguous-clone\n${ambiguous.join('')}\n`
    );
    writeFileSync(
      join(workspace.dir, 'changed-clone.fasta'),
      `>changed-clone\n${alternate.join('')}\n`
    );
    writeFileSync(
      join(workspace.dir, 'two-reads.fastq'),
      `@matching-read\n${reference}\n+\n${'I'.repeat(reference.length)}\n` +
        `@changed-read\n${alternate.join('')}\n+\n${'I'.repeat(reference.length)}\n`
    );
    workspace.git('add .');
    workspace.git('commit -m "Add independently specified clone inputs"');
    try {
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

async function configureStructureProvider(page: Page) {
  if (process.env.DNAFORGE_E2E_LIVE_EXTERNAL === '1') return;
  await page.waitForFunction(
    () => typeof window.__test?.setStructureDrawerResolverResultForTest === 'function'
  );
  const coordinates = readFileSync(
    resolve(
      __dirname,
      '../../test-fixtures/structure-complexes/alphafold/AF-P39702-F1-model_v6.cif'
    ),
    'utf8'
  );
  await page.evaluate((data) => {
    window.__test!.setStructureDrawerResolverResultForTest(
      {
        source: 'uniprot_xref',
        identity: 1,
        accession: 'P39702',
        structure: { kind: 'data', format: 'cif', data },
      },
      0,
      true
    );
  }, coordinates);
}

test('incomplete clone evidence stays unresolved after review and restart', async ({
  page,
  electronApp,
  workspace,
  relaunchElectron,
}, testInfo) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  const failures: number[] = [];
  const watch = (target: Page) => {
    target.on('pageerror', (error) => errors.push(error.message));
    target.on('response', (response) => {
      if (
        response.url().includes('/operations/pairwise-session-alignment') &&
        response.status() >= 400
      )
        failures.push(response.status());
    });
  };
  await configureStructureProvider(page);
  watch(page);
  await sequenceFixtureTreeItem(page, workspace.dir, workspace.gbFile).dblclick();
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  await page.getByTestId('toolbar-alignments').click();
  await chooseFiles(
    electronApp,
    await packagedClones(workspace, [
      'partial-clone',
      'partial-changed-clone',
      'ambiguous-clone',
      'matching-clone',
    ])
  );
  await page.getByRole('button', { name: 'New Alignment', exact: true }).click();
  await page.getByLabel(/Session name/).fill('Coverage matters');
  await page.getByRole('button', { name: 'Create & Align', exact: true }).click();
  const row = (target: Page, name: string) =>
    target.locator(`[data-testid="alignment-clone-row"][data-track-label="${name}"]`);
  const partial = row(page, 'partial-clone');
  await expect(partial).toBeVisible({ timeout: 90_000 });
  await partial.click();
  await expect(partial.getByTitle('Status: incomplete (click to override)')).toBeVisible();
  await expect(page.getByTestId('alignment-evidence-warning')).toContainText('3225 of 3825');
  await expect(page.getByText('✓ Perfect match', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('listbox', { name: 'Mutations', exact: true })).toHaveCount(0);
  await row(page, 'partial-changed-clone').click();
  const mutations = page.getByRole('listbox', { name: 'Mutations', exact: true });
  await expect(mutations.getByRole('option')).toHaveCount(2);
  await expect(mutations).toContainText('G86E');
  await expect(mutations).toContainText('F109Y');
  await mutations.getByRole('option').first().click();
  await page.getByRole('button', { name: 'View protein context', exact: true }).click();
  await expect(
    page.getByTestId('structure-inspection-pane').getByTestId('structure-candidate-row')
  ).toHaveCount(0);
  await expect
    .poll(() => readSelectedResidues(page), { timeout: 90_000 })
    .toMatchObject({
      ok: true,
      residues: [expect.objectContaining({ position: 86, compId: 'GLY' })],
    });
  await revealCloneControls(page);
  await row(page, 'matching-clone').click();
  await expect(page.getByText('✓ Perfect match', { exact: true })).toBeVisible();
  await row(page, 'ambiguous-clone').click();
  await expect(page.getByTestId('alignment-evidence-warning')).toContainText('1 of 3825');
  await expect(
    row(page, 'ambiguous-clone').getByTitle('Status: incomplete (click to override)')
  ).toBeVisible();
  await expect(page.getByText('✓ Perfect match', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('listbox', { name: 'Mutations', exact: true })).toHaveCount(0);
  await expect.poll(() => readSelectedResidues(page)).toMatchObject({ ok: true, residues: [] });
  await expect
    .poll(() => {
      const data = readAlignmentHistory(workspace.gbFile);
      if (!data) return null;
      return data.sessions
        .find((session: { name: string }) => session.name === 'Coverage matters')
        ?.tracks.map((track: { label: string; status: string; mutations: unknown[] }) => ({
          label: track.label,
          status: track.status,
          mutations: track.mutations.length,
        }));
    })
    .toEqual([
      { label: 'partial-clone', status: 'incomplete', mutations: 0 },
      { label: 'partial-changed-clone', status: 'incomplete', mutations: 2 },
      { label: 'ambiguous-clone', status: 'incomplete', mutations: 0 },
      { label: 'matching-clone', status: 'pass', mutations: 0 },
    ]);
  const reopened = await relaunchElectron();
  await configureStructureProvider(reopened);
  watch(reopened);
  await revealCloneControls(reopened);
  await expect(row(reopened, 'ambiguous-clone')).toHaveAttribute('aria-selected', 'true');
  await expect(reopened.getByTestId('alignment-evidence-warning')).toContainText('1 of 3825');
  await expect(reopened.getByText('✓ Perfect match', { exact: true })).toHaveCount(0);
  await expect(reopened.getByTestId('structure-variant-context')).toHaveCount(0);
  await expect
    .poll(() => readSelectedResidues(reopened), { timeout: 90_000 })
    .toMatchObject({ ok: true, residues: [] });
  await row(reopened, 'partial-clone').click();
  await expect(reopened.getByTestId('alignment-evidence-warning')).toContainText('3225 of 3825');
  await expect(reopened.getByRole('listbox', { name: 'Mutations', exact: true })).toHaveCount(0);
  const warning = reopened.getByTestId('alignment-evidence-warning');
  await warning.scrollIntoViewIfNeeded();
  const warningBounds = await warning.boundingBox();
  const drawerBounds = await reopened.getByTestId('alignment-drop-target').boundingBox();
  expect(warningBounds!.y).toBeGreaterThanOrEqual(drawerBounds!.y);
  expect(warningBounds!.y + warningBounds!.height).toBeLessThanOrEqual(
    drawerBounds!.y + drawerBounds!.height
  );
  expect(warningBounds!.y + warningBounds!.height).toBeLessThanOrEqual(
    await reopened.evaluate(() => window.innerHeight)
  );
  expect(
    await warning.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        if (getComputedStyle(parent).overflowY !== 'visible') {
          const clip = parent.getBoundingClientRect();
          if (
            bounds.top < clip.top + parent.clientTop - 1 ||
            bounds.bottom > clip.top + parent.clientTop + parent.clientHeight + 1
          )
            return false;
        }
      }
      return true;
    })
  ).toBe(true);
  await reopened.screenshot({ path: testInfo.outputPath('incomplete-clone-reopened.png') });
  expect(errors).toEqual([]);
  expect(failures).toEqual([]);
});

function readAlignmentHistory(productPath: string) {
  const packageRoot = dirname(productPath);
  const markerPath = join(packageRoot, '.forge', 'plasmid.json');
  const marker: { members?: Array<{ role: string; path: string }> } = existsSync(markerPath)
    ? JSON.parse(readFileSync(markerPath, 'utf8'))
    : {};
  const candidates = [
    ...(marker.members ?? [])
      .filter((member) => member.role === 'alignment')
      .map((member) => join(packageRoot, member.path)),
    join(packageRoot, 'contents', `${basename(productPath)}.waypoint.json`),
    `${productPath}.waypoint.json`,
  ];
  const path = candidates.find((candidate) => existsSync(candidate));
  return path ? JSON.parse(readFileSync(path, 'utf8')) : null;
}

async function packagedClones(workspace: TestWorkspace, names: string[]): Promise<string[]> {
  const products: string[] = [];
  for (const name of names)
    products.push(
      (await waitForPackagedSequence(workspace.dir, join(workspace.dir, `${name}.fasta`))).product
    );
  return products;
}

async function chooseFiles(app: ElectronApplication, files: string[]) {
  await app.evaluate(({ dialog }, paths) => {
    const original = dialog.showOpenDialog.bind(dialog);
    dialog.showOpenDialog = (async () => {
      dialog.showOpenDialog = original;
      return { canceled: false, filePaths: paths };
    }) as typeof dialog.showOpenDialog;
  }, files);
}

async function readSelectedResidues(page: Page) {
  const panel = page.getByTestId('structure-inspection-pane').getByTestId('structure-3d-panel');
  const id = await panel.locator('[data-structure-key]').first().getAttribute('data-structure-key');
  if (!id) return null;
  return page.evaluate((structureId) => {
    const api = window.__test as unknown as {
      getActiveMolstarSelectedResiduesForTest(id: string): unknown;
    };
    return api.getActiveMolstarSelectedResiduesForTest(structureId);
  }, id);
}

async function revealCloneControls(page: Page) {
  const controls = page.getByRole('button', { name: 'Alignment and clone controls', exact: true });
  const firstRow = page.getByTestId('alignment-clone-row').first();
  await expect(controls.or(firstRow).first()).toBeVisible();
  if (!(await controls.isVisible())) return;
  if ((await controls.getAttribute('aria-expanded')) === 'false') await controls.click();
  await expect(controls).toHaveAttribute('aria-expanded', 'true');
}

test('multi-read input cannot silently verify its first read as a clone', async ({
  page,
  electronApp,
  workspace,
}) => {
  await sequenceFixtureTreeItem(page, workspace.dir, workspace.gbFile).dblclick();
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  await page.getByTestId('toolbar-alignments').click();
  await expect(
    page
      .getByTestId('alignment-drop-target')
      .getByText('Click "+ New" to select sequencing files.', { exact: true })
  ).toBeVisible();
  await expect(
    page.getByTestId('alignment-drop-target').getByText(/drop sequencing files/i)
  ).toHaveCount(0);
  await chooseFiles(electronApp, [join(workspace.dir, 'two-reads.fastq')]);
  await page.getByRole('button', { name: 'New Alignment', exact: true }).click();
  await page.getByLabel(/Session name/).fill('Multi-read sample');
  await page.getByRole('button', { name: 'Create & Align', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('contains 2 sequences');
  await expect(page.getByRole('alert')).toContainText('multi-read samples require NGS analysis');
  await expect(page.getByTestId('alignment-clone-row')).toHaveCount(0);
  await expect(page.getByText('No mutations detected', { exact: true })).not.toBeVisible();
});

test('real clone files reach protein inspection and survive restart', async ({
  page,
  electronApp,
  workspace,
  relaunchElectron,
}, testInfo) => {
  test.setTimeout(240_000);
  const errors: string[] = [];
  const analysisResponses: { status: number; path: string }[] = [];
  const watch = (target: Page) => {
    target.on('pageerror', (error) => errors.push(error.message));
    target.on('response', (response) => {
      if (response.url().includes('/operations/pairwise-session-alignment')) {
        analysisResponses.push({
          status: response.status(),
          path: new URL(response.url()).pathname,
        });
      }
    });
  };
  await configureStructureProvider(page);
  watch(page);
  await sequenceFixtureTreeItem(page, workspace.dir, workspace.gbFile).dblclick();
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  await page.getByTestId('toolbar-alignments').click();
  await chooseFiles(
    electronApp,
    await packagedClones(workspace, ['matching-clone', 'changed-clone'])
  );
  await page.getByRole('button', { name: 'New Alignment', exact: true }).click();
  await page.getByLabel(/Session name/).fill('VPS8 clone review');
  await page.getByRole('button', { name: 'Create & Align', exact: true }).click();
  const matching = page.locator(
    '[data-testid="alignment-clone-row"][data-track-label="matching-clone"]'
  );
  const changed = page.locator(
    '[data-testid="alignment-clone-row"][data-track-label="changed-clone"]'
  );
  await expect(changed).toBeVisible({ timeout: 90_000 });
  await expect(changed).toContainText('99.95%');
  await expect(matching).toBeVisible();
  expect(
    analysisResponses.some((response) => response.status >= 200 && response.status < 300)
  ).toBe(true);
  expect(analysisResponses.filter((response) => response.status >= 400)).toEqual([]);
  await matching.click();
  await expect(page.getByText('No mutations detected', { exact: true })).toBeVisible();
  await changed.click();
  const mutations = page.getByRole('listbox', { name: 'Mutations', exact: true });
  await expect(mutations.getByRole('option')).toHaveCount(2);
  await expect(mutations).toContainText('257');
  await expect(mutations).toContainText('G86E');
  await expect(mutations).toContainText('326');
  await expect(mutations).toContainText('F109Y');
  await mutations.getByRole('option').first().click();
  await page.getByRole('button', { name: 'View protein context', exact: true }).click();
  const protein = page.getByTestId('structure-inspection-pane');
  await expect(mutations).toBeVisible();
  await expect(protein.getByTestId('structure-candidate-row')).toHaveCount(0);
  await expect(protein.getByTestId('structure-3d-panel')).toHaveAttribute(
    'data-render-state',
    'loaded',
    { timeout: 90_000 }
  );
  await expect(protein.getByTestId('structure-variant-context')).toContainText('changed-clone');
  await expect
    .poll(() => readSelectedResidues(page))
    .toMatchObject({
      ok: true,
      residues: [expect.objectContaining({ position: 86, compId: 'GLY' })],
    });
  const left = await mutations.boundingBox();
  const right = await protein.boundingBox();
  expect(left!.x + left!.width).toBeLessThanOrEqual(right!.x);
  await mutations.getByRole('option').nth(1).click();
  await expect
    .poll(() => readSelectedResidues(page))
    .toMatchObject({
      ok: true,
      residues: [expect.objectContaining({ position: 109, compId: 'PHE' })],
    });
  await expect
    .poll(() =>
      readAlignmentHistory(workspace.gbFile)?.sessions.map(
        (session: { name: string }) => session.name
      )
    )
    .toContain('VPS8 clone review');
  await page.screenshot({ path: testInfo.outputPath('before-restart.png') });
  const reopened = await relaunchElectron();
  await configureStructureProvider(reopened);
  watch(reopened);
  const reopenedMutationList = reopened.getByRole('listbox', { name: 'Mutations', exact: true });
  await expect(reopenedMutationList).toBeVisible();
  await expect(reopenedMutationList.getByRole('option')).toHaveCount(2);
  const reopenedProtein = reopened.getByTestId('structure-inspection-pane');
  await expect(reopenedProtein.getByTestId('structure-variant-context')).toContainText(
    'changed-clone'
  );
  await expect(reopenedProtein.getByTestId('structure-3d-panel')).toHaveAttribute(
    'data-render-state',
    'loaded',
    { timeout: 90_000 }
  );
  await expect
    .poll(() => readSelectedResidues(reopened))
    .toMatchObject({
      ok: true,
      residues: [expect.objectContaining({ position: 109, compId: 'PHE' })],
    });
  await revealCloneControls(reopened);
  await expect(
    reopened.locator('[data-testid="alignment-clone-row"][data-track-label="changed-clone"]')
  ).toHaveAttribute('aria-selected', 'true');
  await expect(reopenedMutationList.getByRole('option', { selected: true })).toContainText('F109Y');
  await reopened.screenshot({ path: testInfo.outputPath('after-restart.png') });
  await expect(
    reopened
      .locator('[data-testid="alignment-clone-row"][data-track-label="changed-clone"]')
      .getByTitle('Status: variants (click to override)')
  ).toBeVisible();
  await reopened
    .locator('[data-testid="alignment-clone-row"][data-track-label="matching-clone"]')
    .click();
  await expect(reopened.getByText('No mutations detected', { exact: true })).toBeVisible();
  await expect(reopenedProtein.getByTestId('structure-variant-context')).toHaveCount(0);
  await expect.poll(() => readSelectedResidues(reopened)).toMatchObject({ ok: true, residues: [] });
  await reopened
    .locator('[data-testid="alignment-clone-row"][data-track-label="changed-clone"]')
    .click();
  await reopened
    .getByRole('listbox', { name: 'Mutations', exact: true })
    .getByRole('option')
    .filter({ hasText: 'F109Y' })
    .click();
  await expect
    .poll(() => readSelectedResidues(reopened))
    .toMatchObject({
      ok: true,
      residues: [expect.objectContaining({ position: 109, compId: 'PHE' })],
    });
  await expect(reopenedProtein.getByTestId('structure-variant-context')).toContainText(
    'changed-clone'
  );
  expect(errors).toEqual([]);
});
