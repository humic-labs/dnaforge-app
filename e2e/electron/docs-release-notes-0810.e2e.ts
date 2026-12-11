// @electron-lane linux
import { expect, test } from './electron-fixtures';
import { execFileSync } from 'node:child_process';
import { resolve, join } from 'node:path';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import {
  BUILD_SOURCE_GIT_EXECUTABLE,
  RUNTIME_SOURCE_FINGERPRINT_GIT_PATHS,
  RUNTIME_SOURCE_FINGERPRINT_FILE_PATHS,
} from '../../apps/desktop/src/main/build-source-fingerprint';
import { getReleaseNote, VERSION_HISTORY } from '../../apps/desktop/src/lib/release-notes';
import { ELECTRON_APPLICATION_ROOT } from './helpers/electron-application-paths';

type NoteEvent = { event?: string; properties?: Record<string, unknown> };
interface NotesCollector {
  url: string;
  cursor(): number;
  trafficCursor(): number;
  findLeaks(values: string[], options?: { after?: number; trafficAfter?: number }): unknown[];
  eventsSince(after?: number): NoteEvent[];
  waitForAcceptedEvent(
    predicate: (event: NoteEvent) => boolean,
    options?: { after?: number; timeoutMs?: number }
  ): Promise<NoteEvent>;
  close(): Promise<void>;
}
let collector: NotesCollector;
let originalTelemetryEnv: Record<string, string | undefined>;
// eslint-disable-next-line no-empty-pattern -- Playwright requires fixture destructuring.
test.beforeAll(async ({}, info) => {
  const ingestionLedger = info.outputPath('posthog-ingestion.jsonl');
  writeFileSync(ingestionLedger, '', { mode: 0o600 });

  const load = new Function('url', 'return import(url)') as (url: string) => Promise<{
    startPostHogTestCollector(options: {
      apiKey: string;
      allowedOrigin: string;
      ledgerPath: string;
    }): Promise<NotesCollector>;
  }>;
  const module = await load(
    pathToFileURL(join(__dirname, '../../tools/devops/analytics/posthog-test-collector.mjs')).href
  );
  const apiKey = ['phc', 'e2e3379', 'native', 'notes'].join('_');
  collector = await module.startPostHogTestCollector({
    apiKey,
    allowedOrigin: 'file://',
    ledgerPath: ingestionLedger,
  });
  const env = {
    POSTHOG_API_KEY: apiKey,
    POSTHOG_HOST: collector.url,
    DNAFORGE_TELEMETRY_CANARY_ID: '33790000-0000-4000-8000-000000000001',
  };
  originalTelemetryEnv = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
});
test.afterAll(async () => {
  for (const [key, value] of Object.entries(originalTelemetryEnv ?? {})) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  await collector?.close();
});
// eslint-disable-next-line no-empty-pattern -- Playwright requires fixture destructuring.
test.afterEach(async ({}, info) => {
  if (info.status === info.expectedStatus || !collector) return;
  writeFileSync(
    info.outputPath('notes-observations.json'),
    JSON.stringify(
      collector
        .eventsSince(0)
        .filter((row) => row.event === 'release_notes_observed')
        .map((row) =>
          Object.fromEntries(
            Object.entries(row.properties ?? {}).filter(
              ([key]) => key.startsWith('notes_') || key === 'presentation_id'
            )
          )
        ),
      null,
      2
    )
  );
});
async function noteEvent(phase: string, after: number, presentationId?: unknown) {
  return collector.waitForAcceptedEvent(
    (event) =>
      event.event === 'release_notes_observed' &&
      event.properties?.notes_phase === phase &&
      (presentationId === undefined || event.properties?.presentation_id === presentationId),
    { after, timeoutMs: 15_000 }
  );
}

test('Settings identifies a test artifact and browses release notes without an installed claim', async ({
  page,
}) => {
  const rendererErrors: string[] = [];
  page.on('pageerror', (error) => rendererErrors.push(error.message));
  await page.getByTestId('settings-button').click();
  await page.getByTestId('settings-nav').getByRole('button', { name: 'About' }).click();
  const section = page.getByTestId('settings-section-about');
  await expect(section).toBeVisible();
  const root = ELECTRON_APPLICATION_ROOT;
  const git = (...args: string[]) =>
    execFileSync(BUILD_SOURCE_GIT_EXECUTABLE, args, {
      cwd: root,
      encoding: 'utf8',
      stdio: 'pipe',
    }).trim();
  const sha = git('rev-parse', 'HEAD');
  let expectedVersion: string | null = null;
  let sourceRelease: string | null = null;
  try {
    const description = git(
      'describe',
      '--tags',
      '--first-parent',
      '--match',
      'v[0-9]*',
      '--exclude',
      '*-*',
      '--long',
      '--abbrev=40',
      sha
    );
    const match = /^v(\d+\.\d+\.\d+)-(\d+)-g([0-9a-f]{40})$/.exec(description);
    expect(match).not.toBeNull();
    sourceRelease = match![1];
    const dirty =
      git(
        'status',
        '--porcelain=v1',
        '--untracked-files=normal',
        '--',
        ...RUNTIME_SOURCE_FINGERPRINT_GIT_PATHS,
        ...RUNTIME_SOURCE_FINGERPRINT_FILE_PATHS
      ).length > 0;
    expectedVersion = `${match?.[1]}+test.${match?.[2]}.g${sha.slice(0, 12)}${dirty ? '.dirty' : ''}`;
  } catch (error) {
    if (!/No names found|No tags can describe/.test(String((error as { stderr?: unknown }).stderr)))
      throw error;
  }
  await expect(section.getByTestId('settings-about-version')).toHaveText(
    expectedVersion ? `v${expectedVersion}` : 'Version unavailable'
  );
  await expect(section.getByTestId('settings-about-build-kind')).toHaveText('Test build');
  await expect(section).not.toContainText('Package version');
  const versions = await page.evaluate(async () => ({
    main: (await window.electronAPI.runtime.getProvenance()).appVersion,
    renderer: (window as typeof window & { __WAYPOINT_RENDERER_BUILD__?: { appVersion: string } })
      .__WAYPOINT_RENDERER_BUILD__?.appVersion,
  }));
  expect(versions).toEqual({
    main: expectedVersion ?? 'unknown',
    renderer: expectedVersion ?? 'unknown',
  });
  await expect(section).not.toContainText(/Currently running v|released \d/);
  const currentVersion =
    sourceRelease && getReleaseNote(sourceRelease) ? sourceRelease : VERSION_HISTORY[0];

  expect(await page.evaluate(() => window.__test!.setAnalyticsConsent(true))).toBe(true);
  const cursor = collector.cursor();
  const trafficAfter = collector.trafficCursor();
  const trigger = section.getByTestId('settings-open-release-notes');
  await trigger.click();
  const modal = page.getByTestId('release-notes-modal');
  await expect(modal).toBeVisible();
  const heading = modal.getByTestId('release-notes-heading');
  await expect(heading).toBeFocused();
  const presented = await noteEvent('presented', cursor);
  const presentationId = presented.properties!.presentation_id;
  expect(presentationId).toMatch(/^[0-9a-f-]{36}$/);
  expect(presented.properties).toMatchObject({
    notes_source: 'settings',
    notes_requested_version: currentVersion,
    notes_displayed_version: currentVersion,
    notes_result: 'available',
    notes_artifact_kind: 'test',
    notes_installed_version: 'unknown',
    notes_capability: 'information_only',
  });
  await heading.press('Shift+Tab');
  await expect
    .poll(() =>
      page.evaluate(() =>
        document
          .querySelector('[data-testid="release-notes-modal-backdrop"]')
          ?.contains(document.activeElement)
      )
    )
    .toBe(true);
  for (let index = 0; index < 30; index += 1) {
    await page.keyboard.press('Tab');
    expect(
      await page.evaluate(() =>
        document
          .querySelector('[data-testid="release-notes-modal-backdrop"]')
          ?.contains(document.activeElement)
      )
    ).toBe(true);
  }
  const picker = modal.getByTestId('release-notes-modal-version-picker');
  await expect(picker).toHaveValue(currentVersion);
  await expect(picker.getByRole('option', { name: /installed/ })).toHaveCount(0);
  await picker.selectOption('0.7.6');
  await expect(modal).toContainText('Search complete reference genomes');
  const changed = await noteEvent('version_changed', cursor, presentationId);
  expect(changed.properties).toMatchObject({
    notes_requested_version: currentVersion,
    notes_displayed_version: '0.7.6',
    notes_result: 'available',
  });
  await picker.selectOption(currentVersion);
  await expect(picker).toHaveValue(currentVersion);
  await page.keyboard.press('Escape');
  await expect(modal).toHaveCount(0);
  await expect(trigger).toBeFocused();
  const escaped = await noteEvent('closed', cursor, presentationId);
  expect(escaped.properties).toMatchObject({
    notes_close_reason: 'escape',
    notes_displayed_version: currentVersion,
  });
  expect(
    collector
      .eventsSince(cursor)
      .filter(
        (event) =>
          event.event === 'release_notes_observed' &&
          event.properties?.presentation_id === presentationId &&
          event.properties?.notes_phase === 'presented'
      )
  ).toHaveLength(1);

  const reopenCursor = collector.cursor();
  await trigger.press('Enter');
  await expect(modal).toBeVisible();
  await expect(heading).toBeFocused();
  const reopened = await noteEvent('presented', reopenCursor);
  expect(reopened.properties!.presentation_id).not.toBe(presentationId);
  await expect(picker).toHaveValue(currentVersion);
  await modal.getByRole('button', { name: 'Close' }).click();
  await expect(modal).toHaveCount(0);
  await expect(trigger).toBeFocused();
  const closed = await noteEvent('closed', reopenCursor, reopened.properties!.presentation_id);
  expect(closed.properties).toMatchObject({
    notes_close_reason: 'close',
    notes_displayed_version: currentVersion,
  });
  expect(
    collector.findLeaks([root, 'Search complete reference genomes'], {
      after: cursor,
      trafficAfter,
    })
  ).toEqual([]);
  expect(rendererErrors).toEqual([]);
});

test('keeps release-only Home and post-update entries absent on the genuine test artifact', async ({
  page,
  electronApp,
}, testInfo) => {
  const profile = await electronApp.evaluate(({ app }) => app.getPath('userData'));
  const markerPath = join(profile, '.last-seen-version');
  const marker = () => (existsSync(markerPath) ? readFileSync(markerPath, 'utf8') : null);
  const beforeMarker = marker();
  await page.getByTestId('home-button').click();
  await expect(page.getByTestId('home-panel')).toBeVisible();
  await expect(page.getByTestId('home-whats-new')).toHaveCount(0);
  await expect(page.getByRole('button', { name: "What's new", exact: true })).toHaveCount(0);
  expect(marker()).toBe(beforeMarker);
  testInfo.annotations.push({
    type: 'UNQUALIFIED_RELEASE_ARTIFACT',
    description:
      'Positive native Home/toast entry and vanished-toast return require a real validated release artifact. This test proves their test-build refusal only; no fake installed identity or skip.',
  });
});

test('contains keyboard focus and long-note scrolling through the real Settings backdrop-close route', async ({
  page,
}) => {
  await page.getByTestId('settings-button').click();
  await page.getByTestId('settings-nav').getByRole('button', { name: 'About' }).click();
  const trigger = page.getByTestId('settings-open-release-notes');
  await trigger.focus();
  expect(await page.evaluate(() => window.__test!.setAnalyticsConsent(true))).toBe(true);
  const cursor = collector.cursor();
  const trafficAfter = collector.trafficCursor();
  await trigger.press('Space');
  const modal = page.getByTestId('release-notes-modal');
  await expect(modal).toBeVisible();
  const presented = await noteEvent('presented', cursor);
  const picker = modal.getByTestId('release-notes-modal-version-picker');
  await picker.selectOption('0.9.3');
  const body = modal.locator('.overflow-y-auto');
  await expect
    .poll(() => body.evaluate((element) => element.scrollHeight > element.clientHeight))
    .toBe(true);
  await body.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  expect(await body.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  for (const direction of ['Tab', 'Shift+Tab']) {
    for (let index = 0; index < 20; index += 1) {
      await page.keyboard.press(direction);
      expect(
        await page.evaluate(() =>
          document
            .querySelector('[data-testid="release-notes-modal-backdrop"]')
            ?.contains(document.activeElement)
        )
      ).toBe(true);
    }
  }

  await modal.getByRole('heading', { name: 'Release Notes' }).click();
  await expect(modal).toBeVisible();
  await page.getByTestId('release-notes-modal-backdrop').click({ position: { x: 2, y: 2 } });
  await expect(modal).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(
    (await noteEvent('closed', cursor, presented.properties!.presentation_id)).properties
  ).toMatchObject({ notes_close_reason: 'backdrop' });
  expect(
    collector.findLeaks([resolve(__dirname, '../..')], { after: cursor, trafficAfter })
  ).toEqual([]);
});

test('keeps a deferred notes presentation bound to its original common consent episode', async ({
  page,
}) => {
  await page.getByTestId('settings-button').click();
  await page.getByTestId('settings-nav').getByRole('button', { name: 'About' }).click();
  const trigger = page.getByTestId('settings-open-release-notes');
  expect(await page.evaluate(() => window.__test!.setAnalyticsConsent(true))).toBe(true);
  const cursor = collector.cursor();
  const trafficAfter = collector.trafficCursor();
  await trigger.click();
  const modal = page.getByTestId('release-notes-modal');
  await expect(modal).toBeVisible();
  const first = await noteEvent('presented', cursor);
  const firstId = first.properties!.presentation_id;
  const picker = modal.getByTestId('release-notes-modal-version-picker');
  const initial = await picker.inputValue();
  const next = VERSION_HISTORY.find((version) => version !== initial);
  expect(next).toBeDefined();
  await page.evaluate(() => window.__test!.setAnalyticsConsent(false));
  expect(await page.evaluate(() => window.__test!.setAnalyticsConsent(true))).toBe(true);
  await expect(modal).toBeVisible();
  await picker.selectOption(next!);
  await expect(picker).toHaveValue(next!);
  await modal.getByRole('button', { name: 'Close' }).click();
  await expect(modal).toHaveCount(0);
  await expect(trigger).toBeFocused();

  const restartedCursor = collector.cursor();
  await trigger.press('Enter');
  await expect(modal).toBeVisible();
  const second = await noteEvent('presented', restartedCursor);
  expect(second.properties!.presentation_id).not.toBe(firstId);
  await modal.getByRole('button', { name: 'Close' }).click();
  await expect(modal).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await noteEvent('closed', restartedCursor, second.properties!.presentation_id);
  expect(
    collector
      .eventsSince(cursor)
      .filter(
        (event) =>
          event.event === 'release_notes_observed' &&
          event.properties?.presentation_id === firstId &&
          ['version_changed', 'closed'].includes(String(event.properties?.notes_phase))
      )
  ).toEqual([]);
  expect(
    collector.findLeaks([resolve(__dirname, '../..')], { after: cursor, trafficAfter })
  ).toEqual([]);
});
