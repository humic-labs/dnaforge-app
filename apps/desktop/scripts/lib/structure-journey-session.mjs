import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

export function structureJourneyPaths() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
  const args = process.argv.slice(2);
  const out = args.includes('--out') ? path.resolve(args[args.indexOf('--out') + 1]) : null;
  assert.ok(out, 'Pass --out with an evidence directory outside the checkout.');
  assert.ok(!out.startsWith(`${root}${path.sep}`), 'Keep evidence outside the checkout.');
  return { root, out };
}

export async function attachStructureJourney(root, out) {
  const settings = Object.fromEntries(
    readFileSync(path.join(root, 'apps/desktop/.env.local'), 'utf8')
      .split(/\r?\n/u)
      .filter((line) => /^[A-Z_]+=/.test(line))
      .map((line) => line.split('='))
  );
  const rendererPort = Number(settings.DESKTOP_DEV_PORT);
  const debugPort = Number(settings.DESKTOP_DEBUG_PORT) || rendererPort + 7800;
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
  const page = browser
    .contexts()
    .flatMap((context) => context.pages())
    .find((candidate) => candidate.url().startsWith(`http://127.0.0.1:${rendererPort}/`));
  assert.ok(page, `No renderer page on port ${rendererPort}.`);
  const cdp = await page.context().newCDPSession(page);
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(String(error)));
  const capture = async (name) => {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png' });
    writeFileSync(path.join(out, `${name}.png`), Buffer.from(data, 'base64'));
    return `${name}.png`;
  };
  return { browser, page, pageErrors, capture };
}
