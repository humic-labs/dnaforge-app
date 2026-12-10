import { test, expect, ensureWorkspaceSelected } from './base-fixtures';

test('@evidence reference library is a full-screen singleton tab and preserves open documents', async ({
  desktopPage: page,
}) => {
  await ensureWorkspaceSelected(page);
  const tabs = page.getByRole('tab');
  const before = await tabs.allTextContents();
  const referencesTab = tabs.filter({ hasText: /^References$/u });
  const referencesButton = page.getByTestId('reference-picker-open');
  const filesButton = page.getByTestId('files-button');
  const sidebar = page.getByTestId('files-sidebar');
  const library = page.getByRole('region', { name: 'Reference genome library' });

  await referencesButton.click();

  await expect(library).toBeVisible();
  await expect(referencesTab).toHaveCount(1);
  await expect(tabs).toHaveCount(before.length + 1);
  await expect(sidebar).toHaveAttribute('aria-hidden', 'true');
  await expect(referencesButton).toHaveClass(/text-accent/u);

  const afterOpen = await tabs.allTextContents();
  for (const label of before) expect(afterOpen).toContain(label);

  await filesButton.click();
  await expect(sidebar).toHaveAttribute('aria-hidden', 'false');
  await expect(library).toBeVisible();
  await expect(referencesTab).toHaveCount(1);
  await expect(filesButton).toHaveClass(/text-accent/u);

  await referencesButton.click();
  await expect(sidebar).toHaveAttribute('aria-hidden', 'true');
  await expect(library).toBeVisible();
  await expect(referencesTab).toHaveCount(1);
  await expect(tabs).toHaveCount(before.length + 1);
});
