import { type Locator, type Page } from '@playwright/test';
import * as XLSX from 'xlsx';
import { expect } from './electron-fixtures';

export async function ensureOriginalProjectForRegistryFixture(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const original = await window.electronAPI.workspace.getOriginalDefaultProject();
    if (original.status === 'ready') return;
    if (original.reason !== 'identity-not-recorded') throw new Error(original.message);
    await window.electronAPI.workspace.createEmptyWorkspace({
      name: 'My Project',
      originalDefaultProject: true,
    });
  });
}

export async function openRegistryFilterCategory(page: Page, category: string): Promise<Locator> {
  const panel = page.getByRole('dialog', { name: 'Registry filters' });
  if (!(await panel.isVisible()))
    await page.getByRole('button', { name: 'Filters', exact: true }).click();
  await panel.getByRole('button', { name: category, exact: true }).click();
  return panel;
}

export async function setRegistryArchived(page: Page, archived: boolean): Promise<void> {
  const panel = await openRegistryFilterCategory(page, 'More');
  await panel.getByTestId('lims-registry-show-archived').setChecked(archived);
  await panel.getByRole('button', { name: 'Done', exact: true }).click();
}

export function collectLimsRuntimeFailures(page: Page): string[] {
  const failures: string[] = [];
  page.on('pageerror', (error) => failures.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (
      message.type() === 'error' &&
      /LIMS|registry|No handler|IPC|Unhandled|sequence|openSequenceFile|DevScenario|import|Path access denied|Failed to apply/i.test(
        message.text()
      )
    ) {
      failures.push(`console:${message.type()}: ${message.text()}`);
    }
  });
  return failures;
}

export async function openLimsRegistry(page: Page): Promise<void> {
  const panel = page.locator('[data-testid="lims-panel"]');
  if (!(await panel.isVisible().catch(() => false))) {
    await page.locator('[data-testid="lims-button"]').click();
  }
  await expect(panel).toBeVisible();
}

export async function expandLimsRegistry(page: Page): Promise<void> {
  const overlay = page.locator('[data-testid="lims-registry-overlay"]');
  if (!(await overlay.isVisible().catch(() => false))) {
    await page.locator('[data-testid="lims-registry-expand"]').click();
  }
  await expect(overlay).toBeVisible({ timeout: 10000 });
}

export function xlsxBuffer(sheets: Array<{ name: string; rows: (string | number)[][] }>): Buffer {
  const workbook = XLSX.utils.book_new();
  for (const sheet of sheets) {
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(sheet.rows), sheet.name);
  }
  return XLSX.write(workbook, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
}

export async function openImportWizard(
  page: Page,
  kind: 'oligo' | 'rna_oligo' | 'strain' | 'protein' | 'sequences'
): Promise<void> {
  if (kind === 'sequences') {
    await openImportWizardAuto(page);
    await expect(page.locator('[data-testid="lims-import-type-step"]')).toBeVisible();
    await page.locator('[data-testid="lims-import-type-sequences"]').click();
  } else {
    const labelByKind = {
      oligo: 'DNA oligos',
      rna_oligo: 'RNA oligos',
      strain: 'Strains',
      protein: 'Proteins',
    } as const;
    await openSharedImportPicker(page, labelByKind[kind]);
    await expect(page.locator('[data-testid="lims-import-type-step"]')).toHaveCount(0);
  }
  await expect(page.locator('[data-testid="lims-import-step-file"]')).toHaveAttribute(
    'data-active',
    'true'
  );
}

export async function openImportWizardAuto(page: Page): Promise<void> {
  await openSharedImportPicker(page, 'More Registry types…');
}

async function openSharedImportPicker(page: Page, entityTypeLabel: string): Promise<void> {
  await openLimsRegistry(page);
  const addButton = page.locator('[data-testid="lims-registry-add-button"]');
  const picker = page.locator('[data-testid="explorer-add-picker"]');
  await expect(async () => {
    if ((await addButton.getAttribute('aria-expanded')) !== 'true') {
      await addButton.click();
    }
    await expect(addButton).toHaveAttribute('aria-expanded', 'true', { timeout: 2000 });
    await expect(picker).toBeVisible({ timeout: 2000 });
  }).toPass({ timeout: 15000 });
  await picker.getByRole('menuitem', { name: entityTypeLabel, exact: true }).click();
  await page
    .getByRole('menu', { name: `${entityTypeLabel} actions`, exact: true })
    .getByRole('menuitem', { name: 'Import', exact: true })
    .click();
}

export async function dropSequenceFile(
  page: Page,
  opts: { name: string; content: string; expectRecord?: boolean }
): Promise<void> {
  await page.waitForSelector('[data-testid="lims-import-dropzone"]', { timeout: 8000 });
  const pathForDropped = await page.evaluate((c) => {
    const f = new File([c], 'x.gb', { type: 'text/plain' });
    return window.electronAPI.workspace.getPathForFile(f);
  }, opts.content);
  expect(pathForDropped).toBe('');
  await page.evaluate(
    ({ c, n }) => {
      const f = new File([c], n, { type: 'text/plain' });
      const dt = new DataTransfer();
      dt.items.add(f);
      window.dispatchEvent(
        new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt })
      );
    },
    { c: opts.content, n: opts.name }
  );
  await proceedPastDestination(page);
  if (opts.expectRecord ?? true) {
    await expect(page.locator('[data-testid="lims-import-record-sequence-file-1"]')).toBeVisible({
      timeout: 20000,
    });
  }
}

export async function applyImport(page: Page, expectLabel?: string): Promise<void> {
  const onReview =
    (await page
      .locator('[data-testid="lims-import-step-review"]')
      .getAttribute('data-active')
      .catch(() => null)) === 'true';
  if (onReview) {
    await page.locator('[data-testid="lims-import-next"]').click();
    await expect(page.locator('[data-testid="lims-import-step-destination"]')).toHaveAttribute(
      'data-active',
      'true',
      { timeout: 10000 }
    );
  }
  const apply = page.locator('[data-testid="lims-import-apply"]');
  if (await apply.isDisabled().catch(() => false)) {
    const firstFolder = page.locator('[data-testid^="lims-import-destination-folder-"]').first();
    if (await firstFolder.isVisible().catch(() => false)) await firstFolder.click();
  }
  if (expectLabel) await expect(apply).toContainText(expectLabel);
  await apply.click();
}

export async function proceedPastDestination(page: Page): Promise<void> {
  await expect(page.locator('[data-testid="lims-import-step-review"]')).toHaveAttribute(
    'data-active',
    'true',
    { timeout: 20000 }
  );
}

export function registryRow(page: Page, entityId: string): Locator {
  return page.locator(
    `[data-testid="lims-registry-compact-row-${entityId}"], [data-testid="lims-registry-row-${entityId}"]`
  );
}

export async function registryDeclaredFieldCell(
  page: Page,
  entityId: string,
  fieldLabel: string
): Promise<Locator> {
  const header = page.getByTestId('lims-registry-table-header');
  await expect(header.getByText(fieldLabel, { exact: true })).toBeVisible();
  const columnIndex = await header
    .locator(':scope > div')
    .evaluateAll(
      (cells, label) => cells.findIndex((cell) => cell.textContent?.trim() === label),
      fieldLabel
    );
  expect(
    columnIndex,
    `Declared schema field ${fieldLabel} must have a table column`
  ).toBeGreaterThanOrEqual(0);
  return page
    .getByTestId(`lims-registry-row-${entityId}`)
    .locator(':scope > span')
    .nth(columnIndex);
}
