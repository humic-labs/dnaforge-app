import type { Locator } from '@playwright/test';

const OPEN_HOSTED_HIT = { x: 8, y: 8 } as const;

export async function clickOpenHostedReference(row: Locator, timeoutMs = 120_000): Promise<void> {
  const open = row.getByRole('button', { name: /^Open /u });
  await open.waitFor({ state: 'visible', timeout: timeoutMs });
  await open.click({ position: OPEN_HOSTED_HIT });
}

export async function downloadHostedReferenceIfNeeded(
  row: Locator,
  options: Readonly<{
    timeoutMs?: number;
    afterDownloadClick?: () => Promise<void>;
  }> = {}
): Promise<boolean> {
  const timeoutMs = options.timeoutMs ?? 120_000;
  const open = row.getByRole('button', { name: /^Open /u });
  const download = row.getByRole('button', {
    name: /^(?:Download|Retry download|Finish setup|Retry setup) /u,
  });
  await row
    .locator(
      'button[aria-label^="Open "], button[aria-label^="Download "], button[aria-label^="Retry download "], button[aria-label^="Finish setup "], button[aria-label^="Retry setup "]'
    )
    .first()
    .waitFor({ state: 'visible', timeout: timeoutMs });
  if (await open.isVisible()) return false;

  await download.click();
  await options.afterDownloadClick?.();
  await open.waitFor({ state: 'visible', timeout: timeoutMs });
  return true;
}

export async function openHostedReferenceFromLibrary(
  row: Locator,
  options: Readonly<{
    timeoutMs?: number;
    afterDownloadClick?: () => Promise<void>;
  }> = {}
): Promise<void> {
  await downloadHostedReferenceIfNeeded(row, options);
  await clickOpenHostedReference(row, options.timeoutMs ?? 120_000);
}
