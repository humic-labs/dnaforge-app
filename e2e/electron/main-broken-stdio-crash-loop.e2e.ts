// @electron-lane linux
import { readFileSync } from 'fs';
import { join } from 'path';

import { test, expect } from './electron-fixtures';

function crashLineCount(bootLogPath: string): number {
  return readFileSync(bootLogPath, 'utf8')
    .split('\n')
    .filter((line) => line.includes('failure kind=crash')).length;
}

test('a closed terminal does not start a crash-logging loop', async ({
  electronApp,
  page,
  userDataProfile,
}) => {
  await page.waitForSelector('body', { timeout: 15_000 });
  const bootLogPath = join(userDataProfile.path, 'logs', 'main-boot.log');
  const crashLinesBefore = crashLineCount(bootLogPath);

  await electronApp.evaluate(() => {
    const failLikeClosedTerminal = (
      _chunk: unknown,
      _encoding: unknown,
      callback: (error: Error) => void
    ): void =>
      callback(Object.assign(new Error('write EIO'), { code: 'EIO', errno: -5, syscall: 'write' }));
    for (const stream of [process.stdout, process.stderr]) {
      Object.assign(stream, { _writev: undefined, _write: failLikeClosedTerminal });
    }
    process.stdout.write('[E2E-2795] write after the terminal closed\n');
    process.stderr.write('[E2E-2795] error write after the terminal closed\n');
  });

  await new Promise((resolve) => setTimeout(resolve, 2_000));

  expect(crashLineCount(bootLogPath)).toBe(crashLinesBefore);
  expect(await electronApp.evaluate(({ app }) => app.isReady())).toBe(true);
});
