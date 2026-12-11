import { existsSync } from 'node:fs';
import { chromium } from 'playwright';

export const PLAYWRIGHT_CHROMIUM_INSTALL_COMMAND = 'pnpm exec playwright install chromium';

export function assertPlaywrightChromiumInstalled(): string {
  const exe = chromium.executablePath();
  if (!existsSync(exe)) {
    throw new Error(
      [
        'Playwright Chromium is not installed at:',
        `  ${exe}`,
        '',
        'This is not Google Chrome. Playwright pins its own "Chrome for Testing"',
        "to the repo's playwright version. `pnpm install` does not download it.",
        'From the repo root run:',
        `  ${PLAYWRIGHT_CHROMIUM_INSTALL_COMMAND}`,
      ].join('\n')
    );
  }
  return exe;
}
