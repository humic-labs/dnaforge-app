// @electron-lane linux
import { readElectronRuntime } from './helpers/electron-application-paths';
import {
  pauseFindClock,
  openWrapFind,
  genbankBases,
  waitForFindViewport,
  readRequiredFindViewport,
} from './helpers/sequence-find-navigation';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { test, expect } from './electron-fixtures';

test.use({ sidecarOwnership: 'electron' });

test('Find mode replacement retires in-flight Wrap navigation and permits current DNA recovery', async ({
  page,
  workspace,
  electronApp,
}) => {
  const queryA = genbankBases(workspace.gbFile, 1, 18);
  const queryB = genbankBases(workspace.gbFile, 1001, 1018);
  const originalBytes = readFileSync(workspace.gbFile);
  const { search, input, rows } = await openWrapFind(page, workspace.gbFile);
  await waitForFindViewport(page);
  const viewport = () => readRequiredFindViewport(page);
  const runtime = await readElectronRuntime(electronApp);
  await pauseFindClock(page);
  try {
    const initial = await viewport();
    await input.fill(queryB);
    await page.clock.runFor(150);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(/1001\s*→\s*1018/);
    await page.clock.runFor(32);
    const inFlight = await viewport();
    await test.info().attach('actual-wrap-mode-initial-motion', {
      body: Buffer.from(JSON.stringify({ runtime, initial, inFlight })),
      contentType: 'application/json',
    });
    expect(inFlight.scrollTop).toBeGreaterThan(initial.scrollTop);
    await page.clock.runFor(16);
    const moving = await viewport();
    expect(Math.abs(moving.scrollTop - inFlight.scrollTop)).toBeGreaterThan(0.5);

    await search.getByRole('button', { name: 'Search mode: DNA bases', exact: true }).click();
    await expect(
      search.getByRole('button', { name: 'Search mode: AA and features', exact: true })
    ).toBeVisible();
    await page.clock.runFor(16);
    const revoked = await viewport();
    await input.press('Enter');
    await page.clock.runFor(80);
    const pending = await viewport();
    await expect(rows).toHaveCount(0);
    await expect(search.getByRole('button', { name: 'Next match', exact: true })).toBeDisabled();
    await expect(
      search.getByRole('button', { name: 'Previous match', exact: true })
    ).toBeDisabled();
    expect(Math.abs(pending.physicalScrollTop - revoked.physicalScrollTop)).toBeLessThanOrEqual(
      0.5
    );
    expect(Math.abs(pending.scrollTop - revoked.scrollTop)).toBeLessThanOrEqual(0.5);
    await page.clock.runFor(54);
    await expect(input).toHaveValue(queryB);
    await expect(search.getByText('No matches', { exact: true })).toBeVisible();
    await expect(rows).toHaveCount(0);
    await input.press('Shift+Enter');
    await page.clock.runFor(350);
    const settled = await viewport();
    expect(Math.abs(settled.physicalScrollTop - revoked.physicalScrollTop)).toBeLessThanOrEqual(
      0.5
    );
    expect(Math.abs(settled.scrollTop - revoked.scrollTop)).toBeLessThanOrEqual(0.5);

    await search.getByRole('button', { name: 'Search mode: AA and features', exact: true }).click();
    await expect(
      search.getByRole('button', { name: 'Search mode: DNA bases', exact: true })
    ).toBeVisible();
    await input.fill(queryA);
    await page.clock.runFor(32);
    await input.press('Enter');
    await expect(rows).toHaveCount(0);
    await expect(search.getByRole('button', { name: 'Next match', exact: true })).toBeDisabled();
    const recoveryPending = await viewport();
    expect(
      Math.abs(recoveryPending.physicalScrollTop - settled.physicalScrollTop)
    ).toBeLessThanOrEqual(0.5);
    await page.clock.runFor(118);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText(/1\s*→\s*18/);
    await rows.first().click();
    await page.clock.runFor(350);
    const current = await viewport();
    expect(current.currentMatchVisible).toBe(true);
    expect(current.ackMatchesDisplayedLayout).toBe(true);
    expect(current.presentationPending).toBe(false);
    await page.clock.runFor(80);
    const stable = await viewport();
    expect(stable.currentMatchVisible).toBe(true);
    expect(Math.abs(stable.physicalScrollTop - current.physicalScrollTop)).toBeLessThanOrEqual(0.5);
    expect(Math.abs(stable.scrollTop - current.scrollTop)).toBeLessThanOrEqual(0.5);
    await test.info().attach('actual-wrap-find-mode-ownership', {
      body: Buffer.from(
        JSON.stringify({
          runtime,
          sourceSha256: createHash('sha256').update(originalBytes).digest('hex'),
          initial,
          inFlight,
          moving,
          revoked,
          pending,
          settled,
          recoveryPending,
          current,
          stable,
        })
      ),
      contentType: 'application/json',
    });
  } finally {
    await page.clock.resume();
  }
  expect(readFileSync(workspace.gbFile).equals(originalBytes)).toBe(true);
});
