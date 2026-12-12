import type { Page } from '@playwright/test';

export async function writeLegacyGenomeViewFixture(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const bridge = (
      window as unknown as {
        __test?: { writeLegacyPortableGenomeViewFixture?: () => Promise<void> };
      }
    ).__test;
    if (!bridge?.writeLegacyPortableGenomeViewFixture) {
      throw new Error('The active genome viewer has no legacy fixture writer.');
    }
    await bridge.writeLegacyPortableGenomeViewFixture();
  });
}
