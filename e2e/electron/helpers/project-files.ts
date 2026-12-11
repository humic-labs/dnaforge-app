import type { Page } from '@playwright/test';

export async function showProjectFiles(page: Page) {
  if (!(await page.getByRole('tree', { name: 'Project files' }).isVisible()))
    await page.getByTestId('files-button').click();
}

export function fileTreeItemByPath(page: Page, path: string) {
  const escaped = path.replace(
    /[\x01-\x1f\x7f"\\]/g,
    (char) => `\\${char.charCodeAt(0).toString(16)} `
  );
  return page.locator(`[data-testid="file-tree-item"][data-entry-path="${escaped}"]`);
}
