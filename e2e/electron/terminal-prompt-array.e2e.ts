// @electron-lane linux
import { terminalLauncher, workspaceTerminalTabs } from './helpers/terminal-navigation';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TerminalSession } from '../../apps/desktop/src/shared/terminal-ipc';
import { expect, test } from './electron-fixtures';

test('prompt arrays preserve native command status and visible decorations', async ({
  page,
  workspace,
}) => {
  writeFileSync(
    join(workspace.dir, '.bashrc'),
    [
      '__dna_first_prompt() { DNA_FIRST_COUNT=$(( ${DNA_FIRST_COUNT:-0} + 1 )); }',
      '__dna_second_prompt() { DNA_SECOND_COUNT=$(( ${DNA_SECOND_COUNT:-0} + 1 )); }',
      'PROMPT_COMMAND=(__dna_first_prompt __dna_second_prompt)',
      '',
    ].join('\n')
  );
  await page.evaluate(async (home) => {
    await window.electronAPI.terminal!.configureProfiles({
      profiles: [
        {
          id: 'e2e4949-bash',
          name: 'Prompt array Bash',
          path: '/bin/bash',
          args: ['-i'],
          env: { HOME: home, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
        },
      ],
      defaultProfileId: 'e2e4949-bash',
    });
  }, workspace.dir);
  await page.reload();
  await expect(page.getByTestId('files-button')).toBeVisible();
  if (
    workspaceTerminalTabs ||
    (await page.getByTestId('terminal-dock').getAttribute('data-open')) !== 'true'
  )
    await terminalLauncher(page).click();
  const pane = page.getByTestId('terminal-pane').first();
  await expect(pane).toBeVisible();
  const sessions = (): Promise<TerminalSession[]> =>
    page.evaluate(() => window.electronAPI.terminal!.list());
  await expect.poll(async () => (await sessions())[0]?.profileId).toBe('e2e4949-bash');
  await expect.poll(async () => (await sessions())[0]?.integration).toBe(true);
  const command = async (text: string) => {
    await pane.locator('textarea').focus();
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
  };
  const marker = (id: string) =>
    pane.locator(`.dnaforge-terminal-command-decoration button[data-command-id="${id}"]`);
  const successful =
    'printf \'PROMPT_CALLBACKS:%s:%s\\n\' "$DNA_FIRST_COUNT" "$DNA_SECOND_COUNT"; true';
  await command(successful);
  const completed = async () =>
    (await sessions())[0]?.commands.find((entry) => entry.command === successful);
  await expect.poll(async () => (await completed())?.exitCode).toBe(0);
  await expect.poll(async () => (await completed())?.finishedAt).toBeTruthy();
  const successId = (await completed())?.id;
  expect(successId).toBeTruthy();
  await expect(marker(successId!)).toHaveAttribute('data-status', 'success');
  await marker(successId!).click();
  await page
    .getByRole('dialog', { name: 'Terminal command actions', exact: true })
    .getByRole('button', { name: 'View command output', exact: true })
    .click();
  const output = page.getByRole('dialog', { name: 'Terminal output', exact: true });
  await expect(
    output.getByRole('textbox', { name: 'Accessible terminal output', exact: true })
  ).toHaveValue(/PROMPT_CALLBACKS:[1-9]\d*:[1-9]\d*\n/);
  await output.getByRole('button', { name: 'Close terminal output', exact: true }).click();
  const failing = 'sleep 2; false';
  await command(failing);
  const latest = async () =>
    (await sessions())[0]?.commands.find((entry) => entry.command === failing);
  await expect.poll(async () => (await latest())?.id).toBeTruthy();
  const failedId = (await latest())!.id!;
  await expect(marker(failedId)).toHaveAttribute('data-status', 'running');
  await expect.poll(async () => (await latest())?.exitCode).toBe(1);
  await expect.poll(async () => (await latest())?.finishedAt).toBeTruthy();
  await expect(marker(failedId)).toHaveAttribute('data-status', 'error');
  await expect(marker(failedId)).toHaveAttribute('aria-label', `Exit code 1: ${failing}`);
  await expect.poll(async () => (await sessions())[0]?.shellState).toBe('prompt');
  await page.reload();
  await expect(marker(successId!)).toHaveAttribute('data-status', 'success');
  await expect(marker(failedId)).toHaveAttribute('data-status', 'error');
  await test.info().attach('native-command-status', {
    body: JSON.stringify(await sessions(), null, 2),
    contentType: 'application/json',
  });
});
