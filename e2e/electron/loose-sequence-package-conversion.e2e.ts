// @electron-lane linux
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';

interface ConversionTab {
  type: string;
  entityId: string;
  sequenceDocument?: unknown;
}

interface ConversionTestWindow {
  electronAPI: {
    workspace: {
      createEmptyWorkspace(input: { name: string }): Promise<{ rootPath: string }>;
    };
    db: { select<T>(sql: string, params: unknown[]): Promise<T> };
  };
  __test: {
    mountFolderInPlace(root: string): Promise<void>;
    waitForWorkspaceReconcileIdle(root: string): Promise<void>;
    closeAllTabs(): void;
    getCanvasStore(): { panels: Record<string, { tabs: ConversionTab[] }> };
    getSequenceStore(): { getSequence(id: string): { sequence?: string } | undefined };
    sequenceSelection: Record<
      string,
      { setSelection(selection: { kind: 'range'; start: number; end: number }): void }
    >;
  };
  __testClipboardWrites: string[];
}

const SGD_DNAS =
  '>YPRWdelta20 YPRWdelta20 SGDID:S000007214, Chromosome XVI:844412..844749\n' +
  'TGTTGGAATAAAAATCCACTATCGTCTATCAACTAATAGTTATATTATCAATATATTATC\n' +
  'ATATACGGTGTTAAGATGATGACATAAGTTATGAGAAGCTGTCATCGATGTTAGAGGAAG\n' +
  'CTGAAACGCAAGGATTG`ATAATGTAATAGGATCAATGAATATAAACATATAAAACGGAAT\n' +
  'GAGGAATAATCGTAATATTAGTATGTAGAAATATAGATTCCATTTTGAGGATTCCTATAT\n' +
  'CCTCGAGGAGAACTTCTAGTATATTCTGTATACCTAATATTATAGCCTTTATCAACAATG\n' +
  'GAATCCCAACAATTATCTAATTACCCACATATATCTCA\n';
const CLONE_SEQUENCE =
  'ATGACCATGATTACGGATTCACTGGCCGTCGTTTTACAACGTCGTGACTGGGAAAACCCTGGCGTTACCCAACTTAATCGCC';
const PROBE_SEQUENCE = 'ATGTCCGGTGAA';

test('loose project sequences explain refusals and convert into packages', async ({ page }) => {
  await page.waitForFunction(() => {
    const w = window as unknown as ConversionTestWindow;
    return (
      !!w.electronAPI?.workspace?.createEmptyWorkspace &&
      typeof w.__test?.mountFolderInPlace === 'function'
    );
  });
  const projectRoot = await page.evaluate(async () => {
    const w = window as unknown as ConversionTestWindow;
    const project = await w.electronAPI.workspace.createEmptyWorkspace({
      name: 'Loose sequence acceptance',
    });
    return project.rootPath as string;
  });

  const clonePath = join(projectRoot, 'clone-1-verified.fasta');
  const fastaPath = join(projectRoot, 'probe.fasta');
  const dnasPath = join(projectRoot, 'S288C_YPRWdelta20_YPRWdelta20_genomic.dnas');
  writeFileSync(clonePath, `>clone-1-verified\n${CLONE_SEQUENCE}\n`);
  writeFileSync(fastaPath, `>probe\n${PROBE_SEQUENCE}\n`);
  writeFileSync(dnasPath, SGD_DNAS);

  await page.evaluate(async (root) => {
    const w = window as unknown as ConversionTestWindow;
    await w.__test.mountFolderInPlace(root);
    await w.__test.waitForWorkspaceReconcileIdle(root);
  }, projectRoot);

  expect(existsSync(clonePath)).toBe(false);
  expect(existsSync(join(projectRoot, 'clone-1-verified', '.forge', 'plasmid.json'))).toBe(true);
  expect(existsSync(fastaPath)).toBe(true);
  expect(existsSync(dnasPath)).toBe(true);

  const dnasRow = page
    .locator(`[data-testid="file-tree-item"][data-entry-path="${dnasPath}"]`)
    .first();
  await expect(dnasRow).toBeVisible();
  await dnasRow.dblclick();
  const reason = page.getByTestId('loose-sequence-package-reason');
  await expect(reason).toContainText('Invalid sequence character "`" at column 18');
  await expect(page.getByTestId('loose-sequence-package-convert')).toHaveCount(0);
  await expect(page.getByText('Unknown file format', { exact: false })).toHaveCount(0);
  await expect(
    page.getByText('Invalid sequence character "`" at column 18', { exact: false })
  ).not.toHaveCount(0);
  expect(readFileSync(dnasPath, 'utf8')).toBe(SGD_DNAS);
  await page.evaluate(() => (window as unknown as ConversionTestWindow).__test.closeAllTabs());

  const fastaRow = page
    .locator(`[data-testid="file-tree-item"][data-entry-path="${fastaPath}"]`)
    .first();
  await expect(fastaRow).toBeVisible();
  await fastaRow.dblclick();
  await expect(reason).toContainText('without explicit nucleotide identity');
  const catalogRow = (path: string) =>
    page.evaluate(async (target) => {
      const rows = await (window as unknown as ConversionTestWindow).electronAPI.db.select<
        Array<{ entity_id: string; object_uuid: string | null; status: string }>
      >('SELECT entity_id, object_uuid, status FROM catalog_entity_files WHERE path = ?', [target]);
      return rows[0] ?? null;
    }, path);
  const looseBefore = await catalogRow(fastaPath);
  expect(looseBefore).toMatchObject({ status: 'current' });
  const convert = page.getByTestId('loose-sequence-package-convert');
  await expect(convert).toHaveText('This is DNA — convert');
  await convert.click();

  const packageRoot = join(projectRoot, 'probe');
  await expect.poll(() => existsSync(join(packageRoot, '.forge', 'plasmid.json'))).toBe(true);
  expect(existsSync(fastaPath)).toBe(false);
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  await expect(page.getByTestId('loose-sequence-package-notice')).toHaveCount(0);
  const readOpened = () =>
    page.evaluate(() => {
      const w = window as unknown as ConversionTestWindow;
      const tabs = Object.values(w.__test.getCanvasStore().panels).flatMap((panel) => panel.tabs);
      const tab = tabs.find((candidate) => candidate.type === 'sequence');
      const sequence = tab ? w.__test.getSequenceStore().getSequence(tab.entityId) : null;
      return {
        ref: tab?.sequenceDocument,
        sequence: (sequence?.sequence as string | undefined)?.toUpperCase() ?? null,
        tabCount: tabs.length,
      };
    });
  await expect.poll(async () => (await readOpened()).sequence).toBe(PROBE_SEQUENCE);
  const opened = await readOpened();
  expect(opened.ref).toMatchObject({ kind: 'managed-sequence', packageRoot });
  expect(opened.tabCount).toBe(1);
  expect(JSON.parse(readFileSync(join(packageRoot, '.forge', 'plasmid.json'), 'utf8')).id).toBe(
    looseBefore.entity_id
  );
  await expect
    .poll(() => catalogRow(packageRoot))
    .toMatchObject({
      entity_id: looseBefore.entity_id,
      object_uuid: looseBefore.object_uuid,
      status: 'current',
    });
  expect(await catalogRow(fastaPath)).toMatchObject({ status: 'historical' });
  await expect(
    page.locator(`[data-testid="file-tree-item"][data-entry-path="${packageRoot}"]`).first()
  ).toBeVisible();
});

const RNA_SEQUENCE = CLONE_SEQUENCE.replace(/T/g, 'U');
const RNA_REVERSE_COMPLEMENT =
  'GGCGAUUAAGUUGGGUAACGCCAGGGUUUUCCCAGUCACGACGUUGUAAAACGACGGCCAGUGAAUCCGUAAUCAUGGUCAU';

test('a loose RNA FASTA becomes an RNA package that keeps its molecule type through edit and save', async ({
  page,
}) => {
  await page.waitForFunction(() => {
    const w = window as unknown as ConversionTestWindow;
    return (
      !!w.electronAPI?.workspace?.createEmptyWorkspace &&
      typeof w.__test?.mountFolderInPlace === 'function'
    );
  });
  const projectRoot = await page.evaluate(async () => {
    const w = window as unknown as ConversionTestWindow;
    const project = await w.electronAPI.workspace.createEmptyWorkspace({
      name: 'RNA package acceptance',
    });
    return project.rootPath as string;
  });
  const sourcePath = join(projectRoot, 'guide-rna.fasta');
  writeFileSync(sourcePath, `>guide-rna\n${RNA_SEQUENCE}\n`);

  await page.evaluate(async (root) => {
    const w = window as unknown as ConversionTestWindow;
    await w.__test.mountFolderInPlace(root);
    await w.__test.waitForWorkspaceReconcileIdle(root);
  }, projectRoot);

  const packageRoot = join(projectRoot, 'guide-rna');
  const productPath = join(packageRoot, 'guide-rna.gb');
  expect(existsSync(sourcePath)).toBe(false);
  expect(existsSync(join(packageRoot, '.forge', 'plasmid.json'))).toBe(true);
  const converted = readFileSync(productPath, 'utf8');
  expect(converted).toMatch(/^LOCUS\s+\S+\s+\d+ bp\s+RNA\s/m);
  const originBases = (text: string) =>
    (text.split(/^ORIGIN\s*$/m)[1] ?? '').replace(/[^a-z]/gi, '').toUpperCase();
  expect(originBases(converted)).toBe(RNA_SEQUENCE);

  const row = page
    .locator(`[data-testid="file-tree-item"][data-entry-path="${packageRoot}"]`)
    .first();
  await expect(row).toBeVisible();
  await row.dblclick();
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  await expect(page.getByTestId('loose-sequence-package-notice')).toHaveCount(0);

  const documentId = await page.evaluate(() => {
    const w = window as unknown as ConversionTestWindow;
    const tabs = Object.values(w.__test.getCanvasStore().panels).flatMap((panel) => panel.tabs);
    return tabs.find((tab) => tab.type === 'sequence')?.entityId as string;
  });
  await page.evaluate(() => {
    const clipboard = navigator.clipboard;
    const originalWriteText = clipboard?.writeText?.bind(clipboard);
    (window as unknown as ConversionTestWindow).__testClipboardWrites = [];
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: {
        ...clipboard,
        writeText: async (text: string) => {
          (window as unknown as ConversionTestWindow).__testClipboardWrites.push(text);
          if (originalWriteText) await originalWriteText(text).catch(() => undefined);
        },
      },
    });
  });
  let copied: string | null = null;
  for (const position of [
    { x: 120, y: 50 },
    { x: 200, y: 50 },
    { x: 120, y: 45 },
    { x: 300, y: 50 },
  ]) {
    await page.keyboard.press('Escape').catch(() => undefined);
    await page.evaluate(
      ({ id, end }) =>
        (window as unknown as ConversionTestWindow).__test.sequenceSelection[id].setSelection({
          kind: 'range',
          start: 0,
          end,
        }),
      { id: documentId, end: RNA_SEQUENCE.length - 1 }
    );
    await page
      .getByTestId('sequence-canvas-interactive')
      .click({ button: 'right', position, force: true });
    const item = page.getByRole('menuitem', { name: /Copy Sequence \(Reverse Complement\)/ });
    if ((await item.count()) === 0) continue;
    await item.first().click();
    await expect
      .poll(() =>
        page.evaluate(() => {
          const writes = (window as unknown as ConversionTestWindow)
            .__testClipboardWrites as string[];
          return writes[writes.length - 1] ?? null;
        })
      )
      .not.toBeNull();
    copied = await page.evaluate(() => {
      const writes = (window as unknown as ConversionTestWindow).__testClipboardWrites as string[];
      return writes[writes.length - 1] ?? null;
    });
    break;
  }
  expect(copied, 'the context menu offered Copy Sequence (Reverse Complement)').not.toBeNull();
  const copiedBases = String(copied).toUpperCase();
  expect(copiedBases.length).toBeGreaterThanOrEqual(5);
  expect(copiedBases).toBe(
    RNA_REVERSE_COMPLEMENT.slice(RNA_REVERSE_COMPLEMENT.length - copiedBases.length)
  );
  expect(copiedBases).not.toMatch(/T/);

  await page.keyboard.press('Escape').catch(() => undefined);
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible({ timeout: 5_000 });
  await page
    .getByTestId('sequence-canvas-interactive')
    .click({ position: { x: 100, y: 50 }, force: true });
  await page.keyboard.type('T');
  await page.getByTestId('edit-mode-save-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).toHaveCount(0, { timeout: 10_000 });

  await expect
    .poll(() => originBases(readFileSync(productPath, 'utf8')).length)
    .toBe(RNA_SEQUENCE.length + 1);
  const saved = readFileSync(productPath, 'utf8');
  expect(saved).toMatch(/^LOCUS\s+\S+\s+\d+ bp\s+RNA\s/m);
  expect(originBases(saved)).toContain('U');
  expect(originBases(saved)).not.toContain('T');
});

test('NCBI-style mRNA FASTA imports as cDNA by default and converts to RNA on request', async ({
  page,
}) => {
  await page.waitForFunction(() => {
    const w = window as unknown as ConversionTestWindow;
    return (
      !!w.electronAPI?.workspace?.createEmptyWorkspace &&
      typeof w.__test?.mountFolderInPlace === 'function'
    );
  });
  const projectRoot = await page.evaluate(async () => {
    const w = window as unknown as ConversionTestWindow;
    const project = await w.electronAPI.workspace.createEmptyWorkspace({
      name: 'mRNA FASTA acceptance',
    });
    return project.rootPath as string;
  });
  const refseqTitle =
    'NM_000546.6 Homo sapiens tumor protein p53 (TP53), transcript variant 1, mRNA';
  writeFileSync(join(projectRoot, 'tp53.fasta'), `>${refseqTitle}\n${CLONE_SEQUENCE}\n`);
  const declaredPath = join(projectRoot, 'guide-mrna.fasta');
  writeFileSync(declaredPath, `>guide transcript mRNA\n${CLONE_SEQUENCE}\n`);

  await page.evaluate(async (root) => {
    const w = window as unknown as ConversionTestWindow;
    await w.__test.mountFolderInPlace(root);
    await w.__test.waitForWorkspaceReconcileIdle(root);
  }, projectRoot);

  const refseqProduct = readFileSync(join(projectRoot, 'tp53', 'tp53.gb'), 'utf8');
  expect(refseqProduct).toMatch(/^LOCUS\s+\S+\s+\d+ bp\s+DNA\s/m);
  expect(refseqProduct).toContain('NM_000546.6');
  expect(existsSync(declaredPath)).toBe(true);

  const row = page
    .locator(`[data-testid="file-tree-item"][data-entry-path="${declaredPath}"]`)
    .first();
  await expect(row).toBeVisible();
  await row.dblclick();
  await expect(page.getByTestId('loose-sequence-package-reason')).toContainText('declares RNA');
  await expect(page.getByTestId('loose-sequence-package-convert')).toHaveText('Import as cDNA');
  await page.getByTestId('loose-sequence-package-convert-rna').click();

  const packageRoot = join(projectRoot, 'guide-mrna');
  await expect.poll(() => existsSync(join(packageRoot, '.forge', 'plasmid.json'))).toBe(true);
  const product = readFileSync(join(packageRoot, 'guide-mrna.gb'), 'utf8');
  expect(product).toMatch(/^LOCUS\s+\S+\s+\d+ bp\s+RNA\s/m);
  const bases = (product.split(/^ORIGIN\s*$/m)[1] ?? '').replace(/[^a-z]/gi, '').toUpperCase();
  expect(bases).toBe(CLONE_SEQUENCE.replace(/T/g, 'U'));
});
