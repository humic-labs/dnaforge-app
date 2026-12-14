import { chromium, type FullConfig } from '@playwright/test';

import { assertPlaywrightChromiumInstalled } from '../helpers/assert-playwright-chromium';
import { desktopE2EUrl } from './desktop-e2e-url';

const RENDERER_READY_TIMEOUT_MS = 60_000;

export default async function warmDesktopRenderer(_config: FullConfig): Promise<void> {
  assertPlaywrightChromiumInstalled();
  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const hostedWorkspaceHarness = process.env.E2E_HOSTED_WORKSPACE_HARNESS === '1';
  const url = hostedWorkspaceHarness ? hostedWorkspaceE2EUrl() : desktopE2EUrl();
  const startedAt = Date.now();

  try {
    await page.goto(url, {
      waitUntil: 'domcontentloaded',
      timeout: RENDERER_READY_TIMEOUT_MS,
    });
    await page.locator('#root').waitFor({
      state: 'attached',
      timeout: RENDERER_READY_TIMEOUT_MS,
    });
    const readySurface = hostedWorkspaceHarness
      ? page.locator('[data-testid="hosted-sign-in"], [data-testid="hosted-dnaforge-app"]').first()
      : page.locator('[data-testid="files-button"]');
    await readySurface.waitFor({
      state: 'visible',
      timeout: RENDERER_READY_TIMEOUT_MS,
    });
  } catch (error) {
    throw new Error(
      `Desktop E2E renderer did not become ready at ${url} within ` +
        `${RENDERER_READY_TIMEOUT_MS}ms`,
      { cause: error }
    );
  } finally {
    await browser.close();
  }

  process.stdout.write(`[desktop-e2e-readiness] renderer ready in ${Date.now() - startedAt}ms\n`);
}

function hostedWorkspaceE2EUrl(): string {
  const url = new URL(process.env.HOSTED_WORKSPACE_E2E_URL ?? '/hosted.html', desktopE2EUrl());
  url.searchParams.set('e2e', 'true');
  return url.toString();
}
