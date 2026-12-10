import { test as baseTest, expect } from './base-fixtures';
import * as fs from 'fs';
import * as path from 'path';

const taskId = process.env.EVIDENCE_TASK_ID;

function findProjectRoot(): string {
  let dir = __dirname;
  while (dir !== path.dirname(dir)) {
    if (
      fs.existsSync(path.join(dir, 'package.json')) &&
      fs.existsSync(path.join(dir, 'pnpm-workspace.yaml'))
    ) {
      return dir;
    }
    dir = path.dirname(dir);
  }
  throw new Error('Could not find project root (looking for package.json + pnpm-workspace.yaml)');
}

const PROJECT_ROOT = findProjectRoot();

export type EvidenceFixtures = {
  evidenceDir: string;
  evidenceScreenshotDir: string;
  preTestLogs: void;
};

export const test = baseTest.extend<EvidenceFixtures>({
  // eslint-disable-next-line no-empty-pattern
  evidenceDir: async ({}, use) => {
    if (!taskId) {
      throw new Error(
        'EVIDENCE_TASK_ID environment variable is required. ' +
          'Set it to a name for this evidence run.'
      );
    }

    const dir = path.join(PROJECT_ROOT, '.evidence', taskId);
    await use(dir);
  },

  // eslint-disable-next-line no-empty-pattern
  evidenceScreenshotDir: async ({}, use) => {
    const configuredDir = process.env.EVIDENCE_SCREENSHOT_DIR;
    if (!taskId || !configuredDir) {
      throw new Error(
        'EVIDENCE_TASK_ID and EVIDENCE_SCREENSHOT_DIR are required. ' +
          'Set them to a name for this evidence run and a screenshot directory.'
      );
    }

    const taskDir = path.resolve(PROJECT_ROOT, '.evidence', taskId);
    const screenshotDir = path.resolve(configuredDir);
    if (!screenshotDir.startsWith(`${taskDir}${path.sep}`)) {
      throw new Error('EVIDENCE_SCREENSHOT_DIR must be inside the current task evidence directory');
    }

    fs.mkdirSync(screenshotDir, { recursive: true });
    await use(screenshotDir);
  },

  preTestLogs: [
    // eslint-disable-next-line no-empty-pattern
    async ({}, use, testInfo) => {
      if (!taskId) {
        await use();
        return;
      }

      const evidenceBase = path.join(PROJECT_ROOT, '.evidence', taskId);
      const clientLogPath = path.join(PROJECT_ROOT, 'logs', 'agents', 'client.log');

      let preLineCount = 0;
      if (fs.existsSync(clientLogPath)) {
        const content = fs.readFileSync(clientLogPath, 'utf-8');
        preLineCount = content.split('\n').length;
      }

      await use();

      if (fs.existsSync(clientLogPath)) {
        const content = fs.readFileSync(clientLogPath, 'utf-8');
        const lines = content.split('\n');
        const newLines = lines.slice(preLineCount);

        if (newLines.length > 0) {
          const logsFile = path.join(evidenceBase, 'logs.txt');
          const header = `\n--- ${testInfo.title} (${testInfo.status}) ---\n`;
          fs.appendFileSync(logsFile, header + newLines.join('\n') + '\n');
        }
      }
    },
    { auto: true },
  ],
});

export { expect };
export type { Page, Locator } from '@playwright/test';
