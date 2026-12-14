// @electron-lane manual: runs against a packaged app build named by WAYPOINT_APP_PATH
import { expect, test } from '@playwright/test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

import { launchPackagedElectronOverCdp } from './helpers/packaged-electron-cdp';

const REPO_ROOT = resolve(__dirname, '../..');
const APP_PATH =
  process.env.WAYPOINT_APP_PATH ??
  join(REPO_ROOT, 'apps/desktop/dist-electron/mac-arm64/DNAForge.app');
const EVIDENCE_DIR = join(REPO_ROOT, '.evidence/E2E-2565');
const QUESTION_SCREENSHOT = join(EVIDENCE_DIR, 'agent-question-packaged.png');
const SCHEDULE_SCREENSHOT = join(EVIDENCE_DIR, 'agent-schedule-packaged.png');

test.describe('packaged native agent interaction surfaces', () => {
  test.skip(
    process.platform !== 'darwin' || !existsSync(APP_PATH),
    'packaged screenshot supplement requires the local macOS DNAForge.app'
  );

  test('shows a correlated native question and a durable Claude schedule', async () => {
    const userDataRoot = join(homedir(), '.waypoint-test');
    mkdirSync(userDataRoot, { recursive: true });
    const userDataDir = mkdtempSync(join(userDataRoot, 'e2e2565-packaged-'));
    writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());
    writeFileSync(
      join(userDataDir, 'agent-schedules.json'),
      `${JSON.stringify(
        {
          version: 1,
          schedules: [
            {
              id: 'claude-agent-sdk:cron_packaged_evidence',
              nativeId: 'cron_packaged_evidence',
              kind: 'cron',
              provider: 'claude-agent-sdk',
              sessionId: 'packaged-evidence-session',
              conversationId: 'packaged-evidence-conversation',
              providerConversationId: 'packaged-evidence-native-session',
              cwd: '/Users/researcher/DNAForge/pUC19',
              prompt: 'Check whether the overnight assembly import finished.',
              cron: '0 9 * * *',
              humanSchedule: 'Every day at 9:00 AM',
              recurring: true,
              durable: true,
              scheduledFor: null,
              status: 'active',
              createdAt: 1_788_552_000_000,
              updatedAt: 1_788_552_000_000,
            },
          ],
        },
        null,
        2
      )}\n`
    );

    const session = await launchPackagedElectronOverCdp({
      executablePath: join(APP_PATH, 'Contents/MacOS/DNAForge'),
      args: [`--user-data-dir=${userDataDir}`],
      env: {
        ...process.env,
        ELECTRON_DISABLE_GPU: '1',
        WAYPOINT_TEST: '1',
      },
      timeoutMs: 120_000,
    });

    try {
      const { page } = session;
      await page.waitForLoadState('domcontentloaded');
      await page.getByTestId('ai-tools-button').click();
      await expect(page.getByTestId('chat-composer')).toBeVisible({ timeout: 20_000 });
      const toastDismiss = page.getByTestId('toast-dismiss');
      if (await toastDismiss.isVisible()) await toastDismiss.click();

      await session.evaluateMain<boolean>(`(() => {
        const require = process.getBuiltinModule('module').createRequire(process.execPath);
        const { ipcMain, BrowserWindow } = require('electron');
        const channel = 'agent:user-input';
        const requestId = 'e2e2565-packaged-question';
        globalThis.__e2e2565PackagedReply = undefined;
        ipcMain.once(channel + ':response:' + requestId, (_event, response) => {
          globalThis.__e2e2565PackagedReply = response;
        });
        BrowserWindow.getAllWindows()[0]?.webContents.send(channel, {
          requestId,
          provider: 'grok-acp',
          questions: [{
            id: 'method',
            header: 'Assembly',
            prompt: 'Choose an assembly method',
            options: [
              { id: 'gibson', label: 'Gibson', description: 'Use overlapping fragments.' },
              { id: 'golden-gate', label: 'Golden Gate', description: 'Use Type IIS sites.' }
            ],
            multiSelect: false,
            allowFreeText: true,
            defaultOptionIds: ['gibson']
          }]
        });
        return true;
      })()`);

      const card = page.getByRole('region', { name: 'Agent question' });
      await expect(card).toBeVisible({ timeout: 20_000 });
      await expect(card.getByRole('radio', { name: /Gibson/ })).toBeChecked();
      await expect(page.getByRole('alertdialog')).toHaveCount(0);
      mkdirSync(EVIDENCE_DIR, { recursive: true });
      await page.screenshot({ path: QUESTION_SCREENSHOT, fullPage: false });
      console.log(`PACKAGED_AGENT_QUESTION_SCREENSHOT ${QUESTION_SCREENSHOT}`);

      await card.getByTestId('agent-question-submit').click();
      await expect
        .poll(() => session.evaluateMain<unknown>('globalThis.__e2e2565PackagedReply'), {
          timeout: 15_000,
        })
        .toEqual({
          outcome: 'submitted',
          answers: { method: { selectedOptionIds: ['gibson'] } },
        });

      await page.getByTestId('settings-button').click();
      const schedules = page.getByTestId('scheduled-agent-tasks');
      await expect(schedules).toBeVisible({ timeout: 20_000 });
      await expect(schedules).toContainText('Every day at 9:00 AM');
      await expect(schedules).toContainText(
        'Check whether the overnight assembly import finished.'
      );
      await expect(schedules.getByRole('button', { name: 'Cancel' })).toBeVisible();
      await schedules.scrollIntoViewIfNeeded();
      await page.screenshot({ path: SCHEDULE_SCREENSHOT, fullPage: false });
      console.log(`PACKAGED_AGENT_SCHEDULE_SCREENSHOT ${SCHEDULE_SCREENSHOT}`);
    } finally {
      await session.app.close();
      rmSync(userDataDir, { recursive: true, force: true });
    }
  });
});
