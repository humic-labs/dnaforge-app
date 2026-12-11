// @electron-lane linux
import { ELECTRON_MAIN, BUILD_ENV_LOCAL } from './helpers/electron-application-paths';
import { _electron, type ElectronApplication } from '@playwright/test';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  writeFileSync,
  rmSync,
} from 'fs';
import { homedir } from 'os';
import { join } from 'path';
import type { RendererTestApi } from '../../apps/desktop/src/test/renderer-test-bridge';
import { pathToFileURL } from 'url';
import { expect, test } from './electron-fixtures';
import { openImportWizard } from './lims-shared';
import {
  installOpenDialogQueue,
  readOpenDialogCalls,
  restoreOpenDialog,
} from './custom-reference-import/native-open-dialog';

interface CapturedPostHogEvent {
  event?: string;
  properties?: Record<string, unknown>;
}

interface PostHogTestCollector {
  url: string;
  cursor(): number;
  eventsSince(after?: number): CapturedPostHogEvent[];
  waitForAcceptedEvent(
    eventOrPredicate: string | ((event: CapturedPostHogEvent) => boolean),
    options?: { after?: number; timeoutMs?: number }
  ): Promise<CapturedPostHogEvent>;
  expectNoEvent(
    eventOrPredicate: string | ((event: CapturedPostHogEvent) => boolean),
    options?: { after?: number; quietMs?: number }
  ): Promise<void>;
  findLeaks(sentinels: string[]): unknown[];
  close(): Promise<void>;
}

type StartPostHogTestCollector = (options: {
  apiKey: string;
  allowedOrigin?: string;
}) => Promise<PostHogTestCollector>;

const importEsm = new Function('specifier', 'return import(specifier)') as (
  specifier: string
) => Promise<{ startPostHogTestCollector: StartPostHogTestCollector }>;

const TEST_USERDATA_ROOT = join(homedir(), '.waypoint-test');
const POSTHOG_API_KEY = ['phc', 'e2e2045', 'import', 'e2e'].join('_');

function launchEnv(posthogHost: string): NodeJS.ProcessEnv {
  const {
    DESKTOP_DEV_PORT: _devPort,
    ELECTRON_RUN_AS_NODE: _runAsNode,
    POSTHOG_API_KEY: _key,
    POSTHOG_HOST: _host,
    ...rest
  } = process.env;
  return {
    ...rest,
    DNAFORGE_ALLOW_SCENARIO_MUTATION: '1',
    DNAFORGE_MCP_SESSION_TOKEN: 'e2e2045-import-funnel-token',
    DNAFORGE_RELEASE_CHANNEL: 'closed_beta',
    ELECTRON_DISABLE_GPU: '1',
    NODE_ENV: 'test',
    POSTHOG_API_KEY,
    POSTHOG_HOST: posthogHost,
    WAYPOINT_TEST: '1',
  };
}

async function clickApplicationMenuItemSoon(
  electronApp: ElectronApplication,
  label: string
): Promise<void> {
  await electronApp.evaluate(({ Menu }, targetLabel) => {
    const menu = Menu.getApplicationMenu();
    if (!menu) throw new Error('No application menu set');
    const pending = [...menu.items];
    while (pending.length > 0) {
      const item = pending.shift();
      if (!item) continue;
      if (item.label === targetLabel) {
        setTimeout(() => item.click(), 0);
        return;
      }
      if (item.submenu) pending.push(...item.submenu.items);
    }
    throw new Error(`Menu item not found: ${targetLabel}`);
  }, label);
}

test('real Electron emits accepted File, LIMS, and visible sequence-failure funnels without file data', async ({
  workspace,
}) => {
  test.setTimeout(150_000);
  mkdirSync(TEST_USERDATA_ROOT, { recursive: true });
  const userDataDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'import-funnel-e2e2045-'));
  writeFileSync(join(userDataDir, '.welcome-seen'), new Date().toISOString());

  const secretName = 'E2E2045_PATIENT_BRCA1_SECRET.gb';
  const secretSeq = 'ATGCGTACGTTAGCTAGCATGCGTACGTAA';
  const sourceDir = mkdtempSync(join(TEST_USERDATA_ROOT, 'import-src-e2e2045-'));
  const sourcePath = join(sourceDir, secretName);
  writeFileSync(
    sourcePath,
    `LOCUS       E2E2045                 30 bp    DNA     linear\nORIGIN\n        1 ${secretSeq.toLowerCase()}\n//\n`
  );
  const failedSequenceName = 'visible-sequence-load-canary.gb';
  const failedSequenceStem = 'visible-sequence-load-canary';
  const failedSequenceContent = `LOCUS       DNAFORGE_CANARY            12 bp    DNA     linear   SYN 01-JAN-2026
DEFINITION  DNAFORGE_SEQUENCE_PARSE_CANARY_8A21
//`;
  const failedParserMessage = 'No sequence found in GenBank file';
  const failedSequencePath = join(sourceDir, failedSequenceName);
  writeFileSync(failedSequencePath, failedSequenceContent);

  const { startPostHogTestCollector } = await importEsm(
    pathToFileURL(join(__dirname, '../../tools/devops/analytics/posthog-test-collector.mjs')).href
  );
  const collector = await startPostHogTestCollector({
    apiKey: POSTHOG_API_KEY,
    allowedOrigin: 'file://',
  });
  const previousBuildEnv = existsSync(BUILD_ENV_LOCAL) ? readFileSync(BUILD_ENV_LOCAL) : null;
  writeFileSync(BUILD_ENV_LOCAL, 'API_PORT=8098\n');

  let app: ElectronApplication | null = null;
  try {
    app = await _electron.launch({
      args: [
        '--password-store=basic',
        ...(process.env.CI ? ['--no-sandbox'] : []),
        ELECTRON_MAIN,
        `--user-data-dir=${userDataDir}`,
      ],
      env: launchEnv(collector.url),
      timeout: 30_000,
    });

    const page = await app.firstWindow();
    await page.waitForSelector('#root', { timeout: 30_000 });
    await page.waitForFunction(
      () => Boolean((window as unknown as { __test?: unknown }).__test),
      undefined,
      { timeout: 30_000 }
    );
    await page.waitForFunction(
      () =>
        Boolean(
          (window as unknown as { __test?: { mountFolderInPlace?: unknown } }).__test
            ?.mountFolderInPlace
        ),
      undefined,
      { timeout: 30_000 }
    );
    const reconciledRoot = await page.evaluate(async (dir: string) => {
      const bridge = (
        window as unknown as {
          __test: Pick<RendererTestApi, 'getWorkspaceFoldersForTest'> & {
            mountFolderInPlace: (path: string) => Promise<void>;
            waitForWorkspaceReconcileIdle: (workspaceRoot: string) => Promise<void>;
          };
        }
      ).__test;
      await bridge.mountFolderInPlace(dir);
      const fixtureName = dir.split(/[\\/]/).filter(Boolean).pop();
      const matchingRoots = (await bridge.getWorkspaceFoldersForTest()).filter(
        (folder) => !folder.pinned && folder.name === fixtureName
      );
      if (matchingRoots.length !== 1) {
        throw new Error(`expected one mounted fixture workspace, found ${matchingRoots.length}`);
      }
      const expectedRoot = matchingRoots[0].path;
      await bridge.waitForWorkspaceReconcileIdle(expectedRoot);
      return expectedRoot;
    }, workspace.dir);
    const activeRoots = await page.evaluate(() =>
      (
        window as unknown as { __test: { getWorkspaceRootPaths: () => string[] } }
      ).__test.getWorkspaceRootPaths()
    );
    expect(activeRoots).toContain(reconciledRoot);
    const cursor = collector.cursor();

    const result = await page.evaluate(async (path: string) => {
      const bridge = (
        window as unknown as {
          __test: {
            importFileIntoActiveWorkspace: (
              p: string
            ) => Promise<{ ok: boolean; targetRoot?: string }>;
          };
        }
      ).__test;
      return bridge.importFileIntoActiveWorkspace(path);
    }, sourcePath);
    expect(result.ok, 'the import bridge ran').toBe(true);
    if (!result.targetRoot) throw new Error('the import bridge did not resolve a target root');

    const started = await collector.waitForAcceptedEvent('import_started', {
      after: cursor,
      timeoutMs: 30_000,
    });
    const completed = await collector.waitForAcceptedEvent('import_completed', {
      after: cursor,
      timeoutMs: 30_000,
    });

    expect(started.properties?.feature_area).toBe('import');
    expect(started.properties?.source_system_type).toBe('file');
    expect(started.properties?.file_type_category).toBe('dna');

    expect(completed.properties?.feature_area).toBe('import');
    expect(completed.properties?.record_count_bucket).toBe('1');
    expect(String(completed.properties?.import_duration_bucket)).toMatch(
      /^(lt_1s|1_5s|5_30s|30s_plus)$/
    );

    expect(
      collector.findLeaks([secretName, secretSeq, 'BRCA1', 'PATIENT', sourcePath]),
      'no file name, path, or sequence on the wire'
    ).toEqual([]);

    const consentToast = page
      .locator('[data-testid="toast-info"]')
      .filter({ hasText: 'DNAForge shares optional usage analytics' });
    if (await consentToast.isVisible().catch(() => false)) {
      await consentToast.getByTestId('toast-dismiss').click();
    }
    await page.locator('[data-testid="lims-button"]').click();
    await expect(page.locator('[data-testid="lims-panel"]')).toBeVisible();
    await openImportWizard(page, 'strain');
    const limsSecretName = 'E2E2045_PATIENT_COHORT_SECRET.csv';
    await page.locator('[data-testid="lims-import-drop-input"]').setInputFiles({
      name: limsSecretName,
      mimeType: 'text/csv',
      buffer: Buffer.from(['Strain,Genotype', 'Telemetry strain,delta-lacZ'].join('\n')),
    });
    await expect(page.locator('[data-testid="lims-import-step-review"]')).toHaveAttribute(
      'data-active',
      'true',
      { timeout: 20_000 }
    );
    await expect(page.locator('[data-testid="lims-import-next"]')).toBeEnabled();
    await page.locator('[data-testid="lims-import-next"]').click();
    await expect(page.locator('[data-testid="lims-import-step-destination"]')).toHaveAttribute(
      'data-active',
      'true'
    );
    const limsApply = page.locator('[data-testid="lims-import-apply"]');
    if (await limsApply.isDisabled().catch(() => false)) {
      await page.locator('[data-testid^="lims-import-destination-folder-"]').first().click();
    }

    const limsCursor = collector.cursor();
    await limsApply.click();
    const limsStarted = await collector.waitForAcceptedEvent('import_started', {
      after: limsCursor,
      timeoutMs: 30_000,
    });
    let lastLimsState: {
      message: string | null;
      hasStarted: boolean;
      hasCompleted: boolean;
      events: Array<string | null>;
      files: string[];
      gitStatus: string;
      gitHead: string;
    } | null = null;
    try {
      await expect
        .poll(
          async () => {
            const events = collector.eventsSince(limsCursor).map((event) => event.event ?? null);
            lastLimsState = {
              message: await page
                .getByTestId('lims-message')
                .textContent({ timeout: 100 })
                .catch(() => null),
              hasStarted: events.includes('import_started'),
              hasCompleted: events.includes('import_completed'),
              events,
              files: readdirSync(workspace.dir, { recursive: true, withFileTypes: false })
                .map(String)
                .filter((path) => !path.startsWith('.git/'))
                .sort(),
              gitStatus: workspace.git('status --short'),
              gitHead: workspace.git('log -1 --pretty=%s'),
            };
            return (
              lastLimsState.message === '1 entities, 0 links, 0 skipped' &&
              lastLimsState.hasStarted &&
              lastLimsState.hasCompleted &&
              lastLimsState.gitHead === 'Import 1 strain record'
            );
          },
          {
            timeout: 60_000,
            intervals: [1_000],
            message: 'LIMS import reached its durable terminal state',
          }
        )
        .toBe(true);
    } catch (error) {
      throw new Error(
        `LIMS import did not reach its durable terminal state. Last state:\n${JSON.stringify(
          lastLimsState,
          null,
          2
        )}`,
        { cause: error }
      );
    }
    const limsCompleted = await collector.waitForAcceptedEvent('import_completed', {
      after: limsCursor,
      timeoutMs: 30_000,
    });
    expect(limsStarted.properties?.file_type_category).toBe('spreadsheet');
    expect(limsCompleted.properties?.file_type_category).toBe('spreadsheet');
    expect(limsCompleted.properties?.record_count_bucket).toBe('1');
    expect(
      collector.findLeaks([limsSecretName, 'PATIENT', 'COHORT', 'delta-lacZ']),
      'no LIMS file name or row content on the wire'
    ).toEqual([]);

    await installOpenDialogQueue(app, [[failedSequencePath]]);
    const failedSequenceCursor = collector.cursor();
    await clickApplicationMenuItemSoon(app, 'Import Files...');
    const importWizard = page.locator('[data-testid="import-wizard"]');
    await expect(importWizard).toBeVisible({ timeout: 15_000 });
    await expect(importWizard.locator('[data-testid="import-review-row"]')).toContainText(
      failedSequenceName
    );
    await importWizard.locator('[data-testid="import-destination-button"]').click();
    await page
      .locator('[data-testid="import-destination-tree"]')
      .getByTestId(`import-folder-picker-folder-${result.targetRoot}`)
      .click();
    await page.getByRole('button', { name: 'Use folder' }).click();
    const importConfirm = importWizard.locator('[data-testid="import-confirm"]');
    await expect(importWizard.getByTestId('import-readiness-summary')).toContainText(
      '1 cannot import'
    );
    await expect(importConfirm).toBeDisabled();
    expect(
      (await readOpenDialogCalls(app)).at(-1),
      'the Import Files application-menu item crossed the native dialog boundary'
    ).toMatchObject({
      title: null,
      properties: ['openFile', 'multiSelections'],
      returnedPaths: [failedSequencePath],
    });
    await collector.expectNoEvent(
      (event) =>
        [
          'import_started',
          'import_completed',
          'import_failed',
          'file_opened',
          'file_open_failed',
        ].includes(event.event ?? ''),
      { after: failedSequenceCursor, quietMs: 1000 }
    );
    expect(existsSync(join(result.targetRoot!, failedSequenceStem))).toBe(false);
    expect(existsSync(join(result.targetRoot!, failedSequenceName))).toBe(false);
    expect(readFileSync(failedSequencePath, 'utf8')).toBe(failedSequenceContent);
    expect(
      collector.findLeaks([
        failedSequenceName,
        failedSequencePath,
        failedSequenceContent,
        'SEQUENCE_PARSE_CANARY',
        failedParserMessage,
      ]),
      'no failed sequence name, path, bytes, or parser message on the wire'
    ).toEqual([]);
  } finally {
    if (app) await restoreOpenDialog(app).catch(() => undefined);
    await app?.close().catch(() => undefined);
    await collector.close().catch(() => undefined);
    if (previousBuildEnv) writeFileSync(BUILD_ENV_LOCAL, previousBuildEnv);
    else rmSync(BUILD_ENV_LOCAL, { force: true });
    rmSync(userDataDir, { recursive: true, force: true });
    rmSync(sourceDir, { recursive: true, force: true });
  }
});
