import type { Page } from '@playwright/test';

export async function restoreNativeViewport(page: Page): Promise<void> {
  if (page.isClosed()) return;
  const session = await page.context().newCDPSession(page);
  try {
    await session.send('Emulation.setDeviceMetricsOverride', {
      width: 0,
      height: 0,
      deviceScaleFactor: 0,
      mobile: false,
    });
    await session.send('Emulation.clearDeviceMetricsOverride');
  } finally {
    await session.detach();
  }
  await page.evaluate(() => {
    document.documentElement?.getBoundingClientRect();
  });
}
