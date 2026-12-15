import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test, expect } from './base-fixtures';

const repoRoot = resolve(__dirname, '../..');

test('@evidence desktop release builds bake Sentry DSN into main and renderer', async () => {
  const contractOutput = execFileSync('node', ['scripts/check-desktop-sentry-release-env.mjs'], {
    cwd: repoRoot,
    encoding: 'utf8',
  });

  expect(contractOutput).toContain('Desktop Sentry release env contract passed');

  const viteConfig = readFileSync(
    resolve(repoRoot, 'apps/desktop/electron.vite.config.ts'),
    'utf8'
  );
  const mainSentry = readFileSync(resolve(repoRoot, 'apps/desktop/src/main/sentry.ts'), 'utf8');

  expect(viteConfig).toContain("__SENTRY_DSN__: JSON.stringify(process.env.SENTRY_DSN ?? '')");
  expect(mainSentry).toContain("typeof __SENTRY_DSN__ !== 'undefined'");
  expect(mainSentry).toContain('process.env.SENTRY_DSN');
});
