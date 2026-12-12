import type { Page, TestInfo } from '@playwright/test';

export type VisualCapture = (page: Page, change: string, state: string) => Promise<void>;

export function createVisualCapture(testInfo: TestInfo): VisualCapture {
  return async (page, change, state) => {
    await testInfo.attach(`${change}: ${state}`, {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  };
}
