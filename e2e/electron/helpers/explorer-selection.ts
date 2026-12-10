import { expect, type Locator } from '@playwright/test';

export async function expectSelectedExplorerRow(row: Locator) {
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute('aria-selected', 'true');
  await row.page().mouse.move(0, 0);
  const selectionColor = await row.evaluate((element) => {
    const probe = element.ownerDocument.createElement('span');
    probe.hidden = true;
    probe.style.backgroundColor = 'var(--interaction-selected-background)';
    element.appendChild(probe);
    try {
      return getComputedStyle(probe).backgroundColor;
    } finally {
      probe.remove();
    }
  });
  expect(selectionColor).not.toBe('rgba(0, 0, 0, 0)');
  await expect(row).toHaveCSS('background-color', selectionColor);
}
