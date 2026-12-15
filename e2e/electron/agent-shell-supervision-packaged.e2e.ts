// @electron-lane manual: runs against a packaged app build named by WAYPOINT_APP_PATH
import { expect, test } from '@playwright/test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { launchPackagedElectronOverCdp } from './helpers/packaged-electron-cdp';

const REPO_ROOT = resolve(__dirname, '../..');
const APP_PATH =
  process.env.WAYPOINT_APP_PATH ??
  join(REPO_ROOT, 'apps/desktop/dist-electron/mac-arm64/DNAForge.app');
const EVIDENCE_PATH = join(REPO_ROOT, '.evidence/E2E-2228/agent-shell-supervision-packaged.png');
const QUEUE_EVIDENCE_PATH = join(REPO_ROOT, '.evidence/E2E-2228/agent-message-queue-packaged.png');

function createBlockingCodexCli(): { rootDir: string; executablePath: string } {
  const rootDir = mkdtempSync(join(tmpdir(), 'e2e2228-packaged-codex-'));
  const executablePath = join(rootDir, 'codex');
  writeFileSync(
    executablePath,
    `#!/usr/bin/env node
const args = process.argv.slice(2);
if (args[0] === '--version') {
  process.stdout.write('codex-cli 0.0.0-e2e2228-packaged\\n');
  process.exit(0);
}
if (args[0] === 'login' && args[1] === 'status') {
  process.stdout.write('Logged in with ChatGPT\\n');
  process.exit(0);
}
if (args[0] !== 'exec') process.exit(2);
process.stdin.resume();
process.stdin.on('end', () => {
  process.stdout.write(JSON.stringify({
    type: 'thread.started', thread_id: 'e2e2228-packaged-queue-thread'
  }) + '\\n');
  process.stdout.write(JSON.stringify({ type: 'turn.started' }) + '\\n');
  process.stdout.write(JSON.stringify({
    type: 'item.started',
    item: {
      id: 'e2e2228-packaged-reasoning', type: 'reasoning',
      text: 'Waiting while the queued follow-ups remain visible.'
    }
  }) + '\\n');
  setInterval(() => {}, 1000);
});
`
  );
  chmodSync(executablePath, 0o755);
  return { rootDir, executablePath };
}

test.describe('packaged shell-supervision setting', () => {
  test.skip(
    process.platform !== 'darwin' || !existsSync(APP_PATH),
    'packaged screenshot supplement requires the local macOS DNAForge.app'
  );

  test('production renderer exposes Automatic, Destructive only, and Always ask', async () => {
    const userDataRoot = join(homedir(), '.waypoint-test');
    mkdirSync(userDataRoot, { recursive: true });
    const userDataDir = mkdtempSync(join(userDataRoot, 'e2e2228-packaged-'));
    const fakeCli = createBlockingCodexCli();
    writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
    const { app, page, mainOutput } = await launchPackagedElectronOverCdp({
      executablePath: join(APP_PATH, 'Contents/MacOS/DNAForge'),
      args: [`--user-data-dir=${userDataDir}`],
      env: {
        ...process.env,
        ELECTRON_DISABLE_GPU: '1',
        DNAFORGE_CODEX_PATH: fakeCli.executablePath,
        WAYPOINT_TEST: '1',
      },
      timeoutMs: 90_000,
    });

    try {
      await page.waitForLoadState('domcontentloaded');
      await page.getByTestId('settings-button').click();
      const setting = page.getByTestId('agent-shell-supervision-codex-sdk');
      await expect(setting).toBeVisible({ timeout: 20_000 });
      await expect(setting).toHaveAttribute('data-value', 'always');
      await setting.click();
      await expect(
        page.getByRole('listbox', { name: 'Codex CLI shell approvals' }).getByRole('option')
      ).toHaveText(['Automatic', 'Destructive only', 'Always ask (default)']);
      await page.keyboard.press('Escape');
      await setting.scrollIntoViewIfNeeded();
      await expect(setting).toBeVisible();

      mkdirSync(join(REPO_ROOT, '.evidence/E2E-2228'), { recursive: true });
      await page.screenshot({ path: EVIDENCE_PATH, fullPage: false });
      console.log(`PACKAGED_AGENT_SHELL_SUPERVISION_SCREENSHOT ${EVIDENCE_PATH}`);

      await page.getByTestId('settings-button').click();
      await page.getByTestId('ai-tools-button').click();
      await expect(page.getByTestId('chat-composer')).toBeVisible({ timeout: 20_000 });
      await page.getByTestId('model-selector-button').click();
      const codexOption = page.getByTestId('chat-assistant-route-option-codex-cli');
      await expect(codexOption).not.toContainText(/checking|needs login|install cli/i, {
        timeout: 30_000,
      });
      await codexOption.click();

      const input = page.getByTestId('ai-input');
      await input.fill('Start a long agent task while I add follow-ups.');
      await input.press('Enter');
      await expect(page.getByTestId('ai-stop-button')).toBeVisible({ timeout: 30_000 });
      await input.fill('First queued follow-up: inspect the sequence annotations.');
      await input.press('Enter');
      await input.fill('Second queued follow-up: summarize the cloning risks.');
      await input.press('Enter');

      const queued = page.getByTestId('queued-chat-message');
      await expect(queued).toHaveCount(2);
      await expect(queued.nth(0).getByTestId('queued-chat-indicator')).toHaveAccessibleName(
        'Queued message 1 of 2'
      );
      await expect(queued.nth(1).getByTestId('queued-chat-indicator')).toHaveAccessibleName(
        'Queued message 2 of 2'
      );
      const analyticsToast = page.getByTestId('toast-info').filter({ hasText: 'usage analytics' });
      if (await analyticsToast.isVisible().catch(() => false)) {
        await analyticsToast.click();
        await expect(analyticsToast).toBeHidden({ timeout: 5_000 });
      }
      await page.screenshot({ path: QUEUE_EVIDENCE_PATH, fullPage: false });
      console.log(`PACKAGED_AGENT_MESSAGE_QUEUE_SCREENSHOT ${QUEUE_EVIDENCE_PATH}`);

      await input.press('Escape');
    } catch (error) {
      console.error(mainOutput());
      throw error;
    } finally {
      await app.close();
      rmSync(userDataDir, { recursive: true, force: true });
      rmSync(fakeCli.rootDir, { recursive: true, force: true });
    }
  });
});
