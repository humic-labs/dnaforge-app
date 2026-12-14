import { expect, type Locator } from '@playwright/test';

export async function openVerifiedFileTreeDocument(row: Locator): Promise<void> {
  await expect(row).toHaveAttribute('data-document-availability', /^(ready|needs-index)$/, {
    timeout: 30_000,
  });
  await row.dblclick();
}
