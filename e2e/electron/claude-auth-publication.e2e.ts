// @electron-lane linux
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test, expect } from './electron-fixtures';
import { createFakeCliHostSandbox, type FakeCliHostSandbox } from './helpers/fake-cli-hosts';

test.describe('Claude auth publication', () => {
  let sandbox: FakeCliHostSandbox;
  let originalPath: string | undefined;
  let pendingPath: string;
  let releasePath: string;

  test.beforeAll(() => {
    sandbox = createFakeCliHostSandbox();
    originalPath = process.env.PATH;
    process.env.PATH = sandbox.pathEnvValue;
    pendingPath = join(sandbox.rootDir, 'model-discovery-pending');
    releasePath = join(sandbox.rootDir, 'release-model-discovery');
    const statePath = join(sandbox.stateDir, 'claude-code.json');
    const runnerPath = join(sandbox.rootDir, 'fake-cli-runner.cjs');
    writeFileSync(
      join(sandbox.binDir, 'claude'),
      `#!/usr/bin/env node
const fs = require('node:fs');
const state = JSON.parse(fs.readFileSync(${JSON.stringify(statePath)}, 'utf8'));
if (state.authenticated && process.argv.includes('--output-format')) {
  fs.writeFileSync(${JSON.stringify(pendingPath)}, 'pending');
  const timer = setInterval(() => {
    if (fs.existsSync(${JSON.stringify(releasePath)})) {
      clearInterval(timer);
      process.exit(64);
    }
  }, 20);
} else {
  require(${JSON.stringify(runnerPath)});
}
`
    );
  });

  test.afterAll(() => {
    if (originalPath === undefined) delete process.env.PATH;
    else process.env.PATH = originalPath;
    sandbox.cleanup();
  });

  test('first Claude sign-in becomes ready while model discovery is pending', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.getByTestId('settings-button').click();
    await expect(page.getByTestId('settings-ai-host')).toBeVisible();
    const tab = page.getByTestId('assistant-host-tab-claude-agent-sdk');
    const status = page.getByTestId('assistant-host-tab-status-claude-agent-sdk');
    await tab.click();
    await expect(status).toHaveText('Not signed in');
    const row = page.getByTestId('assistant-host-row-claude-agent-sdk');
    const signIn = row.getByTestId('agent-cli-auth-claude-agent-sdk');
    await expect(signIn).toBeEnabled();
    await test.info().attach('signed-out', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });

    try {
      await signIn.click();
      await expect(row.getByTestId('agent-cli-auth-result-claude-agent-sdk')).toContainText(
        'Sign-in complete'
      );
      await expect.poll(() => existsSync(pendingPath)).toBe(true);
      await expect(status).toHaveText('Ready', { timeout: 1500 });
      await expect(signIn).toHaveCount(0);
      expect(existsSync(releasePath)).toBe(false);
      expect(sandbox.readHostState('claude-code').authenticated).toBe(true);
      expect(
        sandbox
          .readHostEnvHistory('claude-code')
          .filter(({ argv }) => argv.join(' ') === 'auth login --claudeai')
      ).toHaveLength(1);
      expect(pageErrors).toEqual([]);
      await test.info().attach('authenticated-before-model-discovery', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      await test.info().attach('native-auth-state', {
        body: Buffer.from(
          JSON.stringify({
            nativeState: JSON.parse(
              readFileSync(join(sandbox.stateDir, 'claude-code.json'), 'utf8')
            ),
            modelDiscoveryPending: existsSync(pendingPath),
            modelDiscoveryReleased: existsSync(releasePath),
            visibleStatus: await status.textContent(),
            pageErrors,
          })
        ),
        contentType: 'application/json',
      });
    } finally {
      writeFileSync(releasePath, 'release');
    }
  });
});
