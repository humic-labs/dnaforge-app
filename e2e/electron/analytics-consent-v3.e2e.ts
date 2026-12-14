// @electron-lane linux
import { API_DIR } from './helpers/electron-application-paths';
import { resolveDevPython } from '../../apps/desktop/src/main/sidecar-binary';
import { annotationTargetDocumentRevision } from '../../apps/desktop/src/shared/annotation-target-document-revision';
import { createServer, type Server } from 'node:http';
import { once } from 'node:events';
import type { Page } from '@playwright/test';
import { findORFs, type ORF } from '@waypoint/sequence-utils';
import type { BrowserWindow } from 'electron';
import { mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { spawnSync } from 'node:child_process';
import { withElectronMainContextRetry } from './custom-reference-import/native-open-dialog';
import { sidecarControlPlaneEnv } from '../../apps/desktop/src/main/sidecar-control-plane-env';
import {
  expect,
  test as base,
  fileTreeItemByName,
  resolveSequenceDocumentId,
  waitForMainTestBridge,
  selectSettingsSection,
} from './electron-fixtures';
import type { PreidentityProbe } from '../../apps/desktop/src/lib/analytics-preidentity-diagnostics';
import type { AnalyticsIdentitySyncResult } from '../../apps/desktop/src/shared/analytics-types';
import {
  EXTERNAL_ACCESS_PROPERTY_KEYS,
  projectExternalAccessObservation,
} from '../../apps/desktop/src/shared/external-access-telemetry';
import {
  notebookPayloadPathsFromMarkdown,
  parseNotebookMarkdown,
  serializeNotebookMarkdown,
} from '../../apps/desktop/src/db/notebook-markdown-codec';
import {
  buildNotebookPackageMetadata,
  serializeNotebookPackageMetadata,
} from '../../apps/desktop/src/db/notebook-package';
import { preserveDigestClipboard } from './helpers/digest-clipboard-custody';
import { runNativeFixtureStatements } from './helpers/native-fixture-sql';
import type { TableData } from '../../apps/desktop/src/features/page/embeds/table/types';
import { getComposedSequenceForDesign } from '../../apps/desktop/src/features/design/restriction-digest';
import type { SequenceDesign } from '../../apps/desktop/src/features/design/types';
import { injectReadyAssembly } from './helpers/ready-assembly';
import {
  resolveMigratedFixtureSequence,
  sequenceFixtureCatalogPath,
  waitForPackagedSequence,
} from './helpers/workspace-file-tree-readiness';
import {
  dblclickOpenableFileTreeRow,
  waitForWorkspaceReconcileIdle,
} from './helpers/openable-workspace-sequence';
import {
  buildSequencePackageDocument,
  sequencePackagePaths,
  serializeSequencePackageDocument,
} from '../../apps/desktop/src/db/sequence-package';

type F27PreidentityOwner = NonNullable<
  ReturnType<
    typeof import('../../apps/desktop/src/lib/analytics').getAnalyticsPreidentityDiagnosticsForTest
  >
>;
interface F27HeldControl {
  owner: F27PreidentityOwner;
  native: AnalyticsIdentitySyncResult;
  retained: PreidentityProbe;
  armedAt: number;
}

interface CapturedPostHogEvent {
  event?: string;
  timestamp?: string;
  distinct_id?: string;
  properties?: Record<string, unknown>;
}

interface F27AuthorityResponse {
  apiKey?: string;
  grant?: { id: string; createdAt: string };
  status?: string;
  jobId?: string;
  grants?: Array<{ id: string; boundWorkspace?: string }>;
  error?: { code?: string };
  result?: { result?: { workspaceId?: string | null } };
}

interface PostHogTestCollector {
  url: string;
  cursor(): number;
  trafficCursor(): number;
  eventsSince(after?: number): CapturedPostHogEvent[];
  requestsSince(after?: number): Array<{
    index: number;
    responseStatus: number;
    decodeError: string;
    events: Array<{ value: CapturedPostHogEvent }>;
    parsed?: unknown;
    nestedReplay?: Array<{ value: unknown }>;
  }>;
  trafficSince(after?: number): Array<{ path: string; category?: string; parsed?: unknown }>;
  rateLimitNext(count?: number): void;
  waitForEvent(
    eventOrPredicate: string | ((event: CapturedPostHogEvent) => boolean),
    options?: { after?: number; timeoutMs?: number }
  ): Promise<CapturedPostHogEvent>;
  waitForAcceptedEvent(
    eventOrPredicate: string | ((event: CapturedPostHogEvent) => boolean),
    options?: { after?: number; timeoutMs?: number }
  ): Promise<CapturedPostHogEvent>;
  expectNoEvent(
    eventOrPredicate: string | ((event: CapturedPostHogEvent) => boolean),
    options?: { after?: number; quietMs?: number }
  ): Promise<void>;
  waitForTrafficQuiet(options?: {
    after?: number;
    quietMs?: number;
    timeoutMs?: number;
  }): Promise<number>;
  findLeaks(
    sentinels: string[],
    options?: { after?: number; trafficAfter?: number; ignoreReplay?: boolean }
  ): unknown[];
  close(): Promise<void>;
}

function hasReplayAttribute(value: unknown, name: string, expected: string): boolean {
  if (!value || typeof value !== 'object') return false;
  if (Array.isArray(value)) return value.some((entry) => hasReplayAttribute(entry, name, expected));
  const record = value as Record<string, unknown>;
  const attributes = record.attributes;
  if (
    attributes &&
    typeof attributes === 'object' &&
    (attributes as Record<string, unknown>)[name] === expected
  )
    return true;
  return Object.values(record).some((entry) => hasReplayAttribute(entry, name, expected));
}

function isObjectRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function hasMaskedReplayMutation(value: unknown, className: string, text: string): boolean {
  if (Array.isArray(value))
    return value.some((entry) => hasMaskedReplayMutation(entry, className, text));
  if (!isObjectRecord(value)) return false;
  if (
    value.type === 3 &&
    isObjectRecord(value.data) &&
    value.data.source === 0 &&
    Array.isArray(value.data.adds)
  ) {
    const adds = value.data.adds;
    if (
      adds.some((addition: unknown) => {
        if (!isObjectRecord(addition) || !isObjectRecord(addition.node)) return false;
        const node = addition.node;
        return (
          node.type === 2 &&
          node.tagName === 'output' &&
          isObjectRecord(node.attributes) &&
          node.attributes.class === className &&
          typeof node.id === 'number' &&
          Number.isInteger(node.id) &&
          adds.some(
            (child: unknown) =>
              isObjectRecord(child) &&
              child.parentId === node.id &&
              isObjectRecord(child.node) &&
              child.node.type === 3 &&
              child.node.textContent === text
          )
        );
      })
    )
      return true;
  }
  return Object.values(value).some((entry) => hasMaskedReplayMutation(entry, className, text));
}

function acceptedReplayAttribute(
  collector: PostHogTestCollector,
  after: number,
  name: string,
  value: string
): boolean {
  return collector
    .requestsSince(after)
    .some(
      (request) =>
        request.responseStatus >= 200 &&
        request.responseStatus < 300 &&
        !request.decodeError &&
        (hasReplayAttribute(request.parsed, name, value) ||
          request.nestedReplay?.some((entry) => hasReplayAttribute(entry.value, name, value)))
    );
}

type StartPostHogTestCollector = (options: {
  apiKey: string;
  allowedOrigin: string;
  ledgerPath?: string;
  onAllocated?: (metadata: { pid: number }) => void;
  onListening?: (metadata: { pid: number; port: number }) => void;
}) => Promise<PostHogTestCollector>;
type IsReplayPayload = (parsed: unknown) => boolean;

const importEsm = new Function('specifier', 'return import(specifier)') as (
  specifier: string
) => Promise<{
  startPostHogTestCollector: StartPostHogTestCollector;
  isReplayPayload: IsReplayPayload;
}>;

const POSTHOG_API_KEY = ['phc', 'e2e2001', 'electron', 'e2e'].join('_');
const CANARY_ID = '20010000-0000-4000-8000-000000000001';
const ACCOUNT_ID = '20010000-0000-4000-8000-000000000002';

const PRIVATE_FILE_NAME = 'E2E2001_FILENAME_SECRET.gb';
const PRIVATE_SEQUENCE = 'ATGCGTACGTTAGCTAGCATGCGTACGTAA';
interface PrivacyRuntime {
  collector: PostHogTestCollector;
  isReplayPayload: IsReplayPayload;
  startupCursor: number;
  startupTrafficCursor: number;
  feedbackPosts(): number;
  primary?: { error: unknown };
}
const test = base.extend<{ privacyRuntime: PrivacyRuntime; consentRegime: 'opt_in' | 'opt_out' }>({
  consentRegime: ['opt_in', { option: true }],
  privacyRuntime: async ({ startupMode, consentRegime }, use, testInfo) => {
    void startupMode;
    const keys = [
      'POSTHOG_API_KEY',
      'POSTHOG_HOST',
      'FEEDBACK_URL',
      'DNAFORGE_RELEASE_CHANNEL',
      'DNAFORGE_TELEMETRY_CANARY_ID',
      'DNAFORGE_ALLOW_SCENARIO_MUTATION',
      'DNAFORGE_ANALYTICS_CONSENT_REGIME',
      'ELECTRON_DISABLE_GPU',
    ] as const;
    const previous = keys.map((key) => ({
      key,
      descriptor: Object.getOwnPropertyDescriptor(process.env, key),
    }));
    let collector: PostHogTestCollector | undefined;
    let feedbackServer: Server | undefined;
    let runtime: PrivacyRuntime | undefined;
    let primary: { error: unknown } | undefined;
    const cleanupFailures: Array<{ stage: string; error: unknown }> = [];
    const collectorOwnership: {
      allocated?: { pid: number };
      listening?: { pid: number; port: number };
    } = {};
    let feedbackPosts = 0;
    try {
      const imported = await importEsm(
        pathToFileURL(join(__dirname, '../../tools/devops/analytics/posthog-test-collector.mjs'))
          .href
      );
      const ledgerPath = testInfo.outputPath('private-posthog-wire-ledger.jsonl');
      writeFileSync(ledgerPath, '', { flag: 'wx', mode: 0o600 });
      collector = await imported.startPostHogTestCollector({
        apiKey: POSTHOG_API_KEY,
        allowedOrigin: 'file://',
        ledgerPath,
        onAllocated: (metadata) => {
          collectorOwnership.allocated = metadata;
        },
        onListening: (metadata) => {
          collectorOwnership.listening = metadata;
        },
      });
      feedbackServer = createServer(async (request, response) => {
        response.setHeader('Content-Type', 'application/json');
        if (request.method === 'GET') {
          response.end(JSON.stringify({ protocol: 'dnaforge.feedback.v1' }));
          return;
        }
        let bytes = '';
        for await (const chunk of request) bytes += String(chunk);
        feedbackPosts++;
        const body = JSON.parse(bytes) as { submission_id: string };
        response.statusCode = 201;
        response.end(JSON.stringify({ submission_id: body.submission_id }));
      });
      const listening = once(feedbackServer, 'listening');
      feedbackServer.listen(0, '127.0.0.1');
      await listening;
      const address = feedbackServer.address();
      if (!address || typeof address === 'string')
        throw new Error('Contained feedback transport unavailable');
      Object.assign(process.env, {
        POSTHOG_API_KEY,
        POSTHOG_HOST: collector.url,
        FEEDBACK_URL: `http://127.0.0.1:${address.port}/contained-feedback`,
        DNAFORGE_RELEASE_CHANNEL: 'closed_beta',
        DNAFORGE_TELEMETRY_CANARY_ID: CANARY_ID,
        DNAFORGE_ALLOW_SCENARIO_MUTATION: '1',
        DNAFORGE_ANALYTICS_CONSENT_REGIME: consentRegime,
        ELECTRON_DISABLE_GPU: '1',
      });
      runtime = {
        collector,
        isReplayPayload: imported.isReplayPayload,
        startupCursor: collector.cursor(),
        startupTrafficCursor: collector.trafficCursor(),
        feedbackPosts: () => feedbackPosts,
      };
      await use(runtime);
    } catch (error) {
      primary = { error };
    } finally {
      try {
        await collector?.close();
      } catch (error) {
        cleanupFailures.push({ stage: 'collector-close', error });
      }
      let closed: Promise<void> | undefined;
      try {
        if (feedbackServer?.listening) {
          closed = new Promise<void>((resolve, reject) => {
            feedbackServer!.close((error) => (error ? reject(error) : resolve()));
          });
          void closed.catch(() => undefined);
        }
      } catch (error) {
        cleanupFailures.push({ stage: 'feedback-server-close', error });
      }
      try {
        feedbackServer?.closeAllConnections();
      } catch (error) {
        cleanupFailures.push({ stage: 'feedback-server-connections', error });
      }
      try {
        await closed;
      } catch (error) {
        cleanupFailures.push({ stage: 'feedback-server-close-callback', error });
      }
      for (const { key, descriptor } of previous) {
        try {
          if (descriptor) Object.defineProperty(process.env, key, descriptor);
          else delete process.env[key];
        } catch (error) {
          cleanupFailures.push({ stage: 'environment-restore', error });
        }
      }
      if (cleanupFailures.length) {
        try {
          await testInfo.attach('consent-transport-cleanup', {
            body: Buffer.from(
              JSON.stringify({
                collectorOwnership,
                stages: cleanupFailures.map(({ stage }) => stage),
              })
            ),
            contentType: 'application/json',
          });
        } catch (error) {
          cleanupFailures.push({ stage: 'cleanup-attachment', error });
        }
        try {
          for (const { stage } of cleanupFailures)
            testInfo.annotations.push({ type: 'cleanup-failure', description: stage });
        } catch (error) {
          cleanupFailures.push({ stage: 'cleanup-annotation', error });
        }
      }
    }
    if (primary) throw primary.error;
    if (!runtime?.primary && testInfo.errors.length === 0 && cleanupFailures.length) {
      if (cleanupFailures.length === 1) throw cleanupFailures[0].error;
      throw new AggregateError(
        cleanupFailures.map(({ error }) => error),
        'Consent transport cleanup unresolved'
      );
    }
  },
  workspace: async ({ privacyRuntime, workspace }, use) => {
    void privacyRuntime;
    writeFileSync(
      join(workspace.dir, PRIVATE_FILE_NAME),
      `LOCUS       E2E2001                 30 bp    DNA     linear\nORIGIN\n        1 ${PRIVATE_SEQUENCE.toLowerCase()}\n//\n`
    );
    workspace.git('add -- E2E2001_FILENAME_SECRET.gb');
    workspace.git('commit -m "Add synthetic telemetry privacy fixture"');
    await use(workspace);
  },
});
test.use({ sidecarOwnership: 'electron', startupMode: 'production-empty' });

const sdkTest = test.extend({
  workspace: async ({ workspace, privacyRuntime }, use) => {
    const rawPath = join(workspace.dir, PRIVATE_FILE_NAME);
    const paths = sequencePackagePaths(join(workspace.dir, 'E2E2001_FILENAME_SECRET'), {
      productFile: PRIVATE_FILE_NAME,
    });
    mkdirSync(paths.metaDir, { recursive: true });
    renameSync(rawPath, paths.productPath);
    writeFileSync(
      paths.metaPath,
      serializeSequencePackageDocument(
        buildSequencePackageDocument({
          id: randomUUID(),
          name: 'E2E2001_FILENAME_SECRET',
          product: { file: PRIVATE_FILE_NAME, topology: 'linear' },
        })
      )
    );
    workspace.git('add -A');
    workspace.git('commit -m "Prepare native telemetry privacy fixture"');
    await use(workspace);
    expect(privacyRuntime.collector.findLeaks([rawPath, paths.productPath])).toEqual([]);
  },
});

async function readSettings(page: Page): Promise<Record<string, string>> {
  return page.evaluate(async () => {
    const api = (
      window as unknown as {
        electronAPI: {
          db: { select: <T>(sql: string, params?: unknown[]) => Promise<T> };
        };
      }
    ).electronAPI;
    const rows = await api.db.select<Array<{ key: string; value: string }>>(
      "SELECT key, value FROM settings WHERE key IN ('analytics_consent', 'analytics_consent_version', 'analytics_consent_basis', 'analytics_banner_seen')"
    );
    return Object.fromEntries(rows.map((row) => [row.key, row.value]));
  });
}

async function openSettings(page: Page): Promise<void> {
  const panel = page.getByTestId('settings-panel');
  if (!(await panel.isVisible().catch(() => false)))
    await page.getByTestId('settings-button').click();
  await expect(panel).toBeVisible();
}

async function acceptUsageAnalyticsInSettings(page: Page): Promise<void> {
  const wasOpen = await page.getByTestId('settings-panel').isVisible();
  const previous = wasOpen
    ? await page.getByTestId('settings-section-picker').getAttribute('data-value')
    : null;
  await selectSettingsSection(page, 'about');
  const control = page.getByTestId('settings-usage-analytics').getByRole('switch');
  await expect(control).toBeEnabled();
  if ((await control.getAttribute('aria-checked')) !== 'true') await control.click();
  await expect(control).toHaveAttribute('aria-checked', 'true');
  await expect.poll(async () => (await readSettings(page)).analytics_consent).toBe('true');
  if (wasOpen && previous) await selectSettingsSection(page, previous);
  else await page.getByTestId('files-button').click();
}

async function readNativeIdentity(page: Page): Promise<{ pid: number; physicalProfile: string }> {
  const provenance = await page.evaluate(async () => {
    const value = await (
      window as unknown as {
        electronAPI: {
          runtime: {
            getProvenance(): Promise<{
              kind: string;
              pid: number | null;
              userDataPath: string | null;
            }>;
          };
        };
      }
    ).electronAPI.runtime.getProvenance();
    return { kind: value.kind, pid: value.pid, userDataPath: value.userDataPath };
  });
  if (
    provenance.kind !== 'electron-main' ||
    !Number.isSafeInteger(provenance.pid) ||
    !provenance.pid ||
    !provenance.userDataPath
  )
    throw new Error('Native runtime did not attest its process and physical profile');
  return { pid: provenance.pid, physicalProfile: realpathSync(provenance.userDataPath) };
}

test('real Electron restart recovers original accepted feedback receipts after global storage returns', async ({
  page,
  electronApp,
  relaunchElectron,
  privacyRuntime,
}, testInfo) => {
  const { collector } = privacyRuntime;
  const body = 'E2E3369_PRIVATE_RESTART_RECEIPT_BODY';
  type Held = {
    submission_id: string;
    timestamp: string;
    message: string;
    telemetry: { metricId: string; processId: string; contextId: string; consentScope: string };
    telemetry_receipts: { stage: string; occurredAtMs: number }[];
    payload_digest: string;
  };
  try {
    await acceptUsageAnalyticsInSettings(page);
    await expect
      .poll(() =>
        page.evaluate(async () => {
          const api = (
            window as unknown as {
              electronAPI: {
                db: {
                  select<T>(sql: string): Promise<T>;
                };
              };
            }
          ).electronAPI;
          return api.db.select<{ value: string }[]>(
            "SELECT value FROM settings WHERE key = 'analytics_optional_context_v1'"
          );
        })
      )
      .toHaveLength(1);
    const profile = await electronApp.evaluate(({ app }) => app.getPath('userData'));
    const queueFile = join(profile, 'pending-feedback.json');
    const profileClass = await page.evaluate(() => window.electronAPI.runtime.getProfile());
    if (
      profileClass.kind !== 'scenario-e2e' ||
      !profileClass.isE2e ||
      !profileClass.scenarioMutationAllowed
    )
      throw new Error('Feedback fault injection requires the owned disposable test profile.');
    const physicalProfile = realpathSync(profile);
    const database = realpathSync(join(physicalProfile, 'dnaforge.db'));
    if (database !== join(physicalProfile, 'dnaforge.db'))
      throw new Error('Feedback fault injection refused a database outside its physical profile.');
    const renameOutbox = (
      source: 'analytics_event_outbox' | 'e2e3369_held_outbox',
      destination: 'analytics_event_outbox' | 'e2e3369_held_outbox'
    ) => {
      const renamed = spawnSync(
        resolveDevPython(API_DIR),
        [
          '-c',
          [
            'import json, sqlite3, sys',
            'value=json.load(sys.stdin)',
            'source=value["source"]; destination=value["destination"]',
            'assert (source,destination) in (("analytics_event_outbox","e2e3369_held_outbox"),("e2e3369_held_outbox","analytics_event_outbox")), "Wrong feedback fixture table pair"',
            'db=sqlite3.connect("file:"+value["database"]+"?mode=rw", uri=True)',
            'assert db.execute("SELECT name FROM sqlite_master WHERE type=\'table\' AND name=?", (source,)).fetchall() == [(source,)], "Fixture source table is absent"',
            'assert db.execute("SELECT name FROM sqlite_master WHERE type=\'table\' AND name=?", (destination,)).fetchall() == [], "Fixture destination table already exists"',
            'db.execute("ALTER TABLE "+source+" RENAME TO "+destination)',
            'assert db.execute("SELECT name FROM sqlite_master WHERE type=\'table\' AND name=?", (destination,)).fetchall() == [(destination,)], "Fixture table rename was not applied"',
            'db.commit(); db.close()',
            'print("FEEDBACK_OUTBOX_FIXTURE_RENAMED")',
          ].join('\n'),
        ],
        {
          input: JSON.stringify({ database, source, destination }),
          encoding: 'utf8',
          timeout: 10_000,
        }
      );
      if (renamed.status !== 0 || renamed.stdout.trim() !== 'FEEDBACK_OUTBOX_FIXTURE_RENAMED')
        throw new Error('The owned feedback outbox fixture table rename did not commit.');
    };
    renameOutbox('analytics_event_outbox', 'e2e3369_held_outbox');
    const after = collector.cursor();
    await page.getByRole('button', { name: 'Send feedback', exact: true }).click();
    await page.getByRole('textbox', { name: 'Feedback message' }).fill(body);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await expect(page.getByTestId('feedback-composer')).toBeHidden();
    const held = JSON.parse(readFileSync(queueFile, 'utf8')) as Held[];
    expect(held).toHaveLength(1);
    const saved = held[0]!;
    expect(saved.message).toBe('');
    expect(saved.telemetry_receipts.map((receipt) => receipt.stage)).toEqual([
      'accepted_intent',
      'durable_queue',
      'backend_accepted',
    ]);
    expect(privacyRuntime.feedbackPosts()).toBe(1);
    await collector.expectNoEvent('feedback_stage', { after, quietMs: 250 });
    renameOutbox('e2e3369_held_outbox', 'analytics_event_outbox');
    const originalPID = electronApp.process().pid;
    const restartedApp = await relaunchElectron(undefined, 'app');
    expect(restartedApp.process().pid).not.toBe(originalPID);
    const restarted = await restartedApp.firstWindow();
    await expect(restarted.getByTestId('files-button')).toBeVisible();
    await collector.waitForAcceptedEvent(
      (event) =>
        event.event === 'feedback_stage' &&
        event.properties?.operation_id === saved.submission_id &&
        event.properties?.feedback_stage === 'backend_accepted',
      { after }
    );
    await collector.waitForTrafficQuiet({ after, quietMs: 500 });
    const events = collector
      .eventsSince(after)
      .filter(
        (event) =>
          event.event === 'feedback_stage' && event.properties?.operation_id === saved.submission_id
      );
    expect(events).toHaveLength(3);
    for (const receipt of saved.telemetry_receipts) {
      const event = events.find((event) => event.properties?.feedback_stage === receipt.stage)!;
      expect(event.properties).toMatchObject({
        occurred_at_ms: receipt.occurredAtMs,
        origin_started_at_ms: Date.parse(saved.timestamp),
        $session_id: saved.telemetry.processId,
        feedback_origin: 'restored',
      });
      expect(event.distinct_id ?? event.properties?.distinct_id).toBe(saved.telemetry.metricId);
    }
    await expect.poll(() => JSON.parse(readFileSync(queueFile, 'utf8'))).toEqual([]);
    const sent = await restarted.evaluate(async (id) => {
      const api = (
        window as unknown as {
          electronAPI: { db: { select<T>(sql: string, params: string[]): Promise<T> } };
        }
      ).electronAPI;
      return api.db.select<{ created_at_ms: number; sent_at_ms: number | null }[]>(
        'SELECT created_at_ms, sent_at_ms FROM analytics_event_outbox WHERE reference_id = ? ORDER BY created_at_ms',
        [id]
      );
    }, saved.submission_id);
    expect(sent).toHaveLength(3);
    expect(sent.every((row) => row.sent_at_ms !== null)).toBe(true);
    expect(privacyRuntime.feedbackPosts()).toBe(1);
    expect(
      collector.findLeaks([
        body,
        profile,
        saved.telemetry.contextId,
        saved.telemetry.consentScope,
        saved.payload_digest,
      ])
    ).toEqual([]);
    await restarted.screenshot({ path: testInfo.outputPath('feedback-restart-recovered.png') });
  } catch (error) {
    privacyRuntime.primary ??= { error };
    throw error;
  }
});

test.describe('consent regime boundaries', () => {
  test.use({ consentRegime: 'opt_out' });

  test('real-Electron Save history and exact reopen use one privacy-safe native receipt', async ({
    page,
    workspace,
    privacyRuntime,
  }, testInfo) => {
    const { collector } = privacyRuntime;
    const sourcePath = join(workspace.dir, PRIVATE_FILE_NAME);
    try {
      await expect(page.getByTestId('files-button')).toBeVisible();
      await acceptUsageAnalyticsInSettings(page);
      await page.evaluate(async (root) => {
        const bridge = window.__test!;
        if (!bridge.mountFolderInPlace || !bridge.waitForWorkspaceReconcileIdle)
          throw new Error('The maintained workspace test bridge is unavailable.');
        await bridge.mountFolderInPlace(root);
        await bridge.waitForWorkspaceReconcileIdle(root);
      }, workspace.dir);
      await page.getByTestId('files-button').click();
      if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true')
        await page.getByTestId('files-button').click();
      const root = page.locator(`[data-workspace-root-path=${JSON.stringify(workspace.dir)}]`);
      const rootRow = root.getByRole('treeitem').first();
      await expect(rootRow).toBeVisible();
      if ((await rootRow.getAttribute('aria-expanded')) !== 'true') await rootRow.click();
      const file = fileTreeItemByName(page, PRIVATE_FILE_NAME);
      await dblclickOpenableFileTreeRow(file);
      const documentId = await resolveSequenceDocumentId(page, sourcePath, 'registered');
      const productPath = resolveMigratedFixtureSequence(workspace.dir, sourcePath);
      const catalogPath = sequenceFixtureCatalogPath(workspace.dir, sourcePath);
      const readHead = () =>
        page.evaluate(
          (path) => window.electronAPI.shell.readGitHead(path, crypto.randomUUID()),
          productPath
        );
      const originalHeadBytes = await readHead();
      const saveCursor = collector.cursor();
      await page.getByTestId('sequence-edit-button').click();
      await page
        .getByTestId('sequence-canvas-interactive')
        .click({ position: { x: 100, y: 50 }, force: true });
      await page.keyboard.type('AATT');
      const editedBases = await page.evaluate(
        (id) => window.__test!.getSequenceStore().getSequence(id)?.sequence,
        documentId
      );
      expect(editedBases).toBeTruthy();
      await testInfo.attach('before-native-save', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      await page.getByTestId('edit-mode-save-btn').click();
      await expect(page.getByTestId('edit-mode-bar')).toHaveCount(0);
      const savedSnapshot = await page.evaluate(
        (id) => window.__test!.getSequenceStore().getSequence(id),
        documentId
      );
      const saveReceipt = await collector.waitForAcceptedEvent(
        (event) =>
          event.event === 'workflow_action_observed' &&
          event.properties?.workflow === 'content' &&
          event.properties?.workflow_action === 'save' &&
          event.properties?.action_phase !== 'start' &&
          event.properties?.outcome_kind === 'saved',
        { after: saveCursor, timeoutMs: 15_000 }
      );
      expect(saveReceipt.properties).toMatchObject({
        wrote: true,
        dirty: false,
        attempt_count: 1,
        revision_relation: 'acknowledged',
        record_history_status: 'committed',
        operation_id: expect.stringMatching(/^[a-f0-9-]{36}$/),
        native_action_id: expect.stringMatching(/^[a-f0-9-]{36}$/),
        artifact_correlation_id: expect.stringMatching(/^[a-f0-9-]{36}$/),
      });
      const committedBytes = await readHead();
      expect(committedBytes).toBe(readFileSync(productPath, 'utf8'));
      expect(committedBytes).not.toBe(originalHeadBytes);
      const tabId = await page.evaluate(
        (id) =>
          window
            .__test!.getCanvasState()
            .panels.flatMap((panel) => panel.tabs)
            .find((tab) => tab.type === 'sequence' && tab.entityId === id)?.id,
        documentId
      );
      if (!tabId) throw new Error('Saved sequence tab identity is missing.');
      await page.getByTestId(`tab-${tabId}`).hover();
      await page.getByTestId(`tab-close-${tabId}`).click();
      await expect(page.getByTestId('sequence-loaded')).toHaveCount(0);
      await waitForWorkspaceReconcileIdle(page, workspace.dir);
      await dblclickOpenableFileTreeRow(file);
      expect(await resolveSequenceDocumentId(page, catalogPath)).toBe(documentId);
      expect(
        await page.evaluate(
          (id) => window.__test!.getSequenceStore().getSequence(id)?.sequence,
          documentId
        )
      ).toBe(editedBases);
      const reopenedSnapshot = await page.evaluate(
        (id) => window.__test!.getSequenceStore().getSequence(id),
        documentId
      );
      if (!savedSnapshot || !reopenedSnapshot)
        throw new Error('Saved and reopened snapshots are required.');
      expect(await annotationTargetDocumentRevision(reopenedSnapshot)).toBe(
        await annotationTargetDocumentRevision(savedSnapshot)
      );
      const reopenReceipt = await collector.waitForAcceptedEvent(
        (event) =>
          event.event === 'workflow_action_observed' &&
          event.properties?.operation_id === saveReceipt.properties?.operation_id &&
          event.properties?.outcome_kind === 'reopened_confirmed',
        { after: saveCursor, timeoutMs: 15_000 }
      );
      expect(reopenReceipt.properties).toMatchObject({
        artifact_correlation_id: saveReceipt.properties?.artifact_correlation_id,
        native_action_id: saveReceipt.properties?.native_action_id,
      });
      await collector.waitForTrafficQuiet({ quietMs: 500, timeoutMs: 10_000 });
      expect(
        collector
          .eventsSince(saveCursor)
          .filter(
            (event) =>
              event.event === 'workflow_action_observed' &&
              event.properties?.workflow_action === 'save' &&
              event.properties?.action_phase !== 'start' &&
              event.properties?.operation_id === saveReceipt.properties?.operation_id
          )
      ).toHaveLength(1);
      for (const receipt of [saveReceipt, reopenReceipt])
        for (const privateValue of [
          documentId,
          sourcePath,
          productPath,
          PRIVATE_FILE_NAME,
          editedBases!,
        ])
          expect(JSON.stringify(receipt.properties)).not.toContain(privateValue);
      await testInfo.attach('after-native-save-and-reopen', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      await testInfo.attach('native-save-history-reopen-oracle.json', {
        body: JSON.stringify({
          saved: savedSnapshot,
          reopened: reopenedSnapshot,
          committedBytesMatch: committedBytes === readFileSync(productPath, 'utf8'),
          saveReceipt,
          reopenReceipt,
        }),
        contentType: 'application/json',
      });
    } catch (error) {
      privacyRuntime.primary ??= { error };
      throw error;
    }
  });

  {
    const test = sdkTest;
    test('real-Electron telemetry preserves semantic events under gesture burst and revokes cleanly', async ({
      workspace,
      electronApp,
      privacyRuntime,
    }, testInfo) => {
      test.setTimeout(150_000);
      const app = electronApp;
      const { collector, isReplayPayload, startupCursor, startupTrafficCursor } = privacyRuntime;
      const forbiddenInput = 'E2E2001_PRIVATE_SEQUENCE_ATGCGT_COOKIE_SESSION_SECRET';
      const forbiddenFileName = PRIVATE_FILE_NAME;
      const forbiddenFilePath = sequencePackagePaths(
        join(workspace.dir, 'E2E2001_FILENAME_SECRET'),
        {
          productFile: forbiddenFileName,
        }
      ).productPath;
      const forbiddenSequence = PRIVATE_SEQUENCE;
      const forbiddenAnonymousAnnotationName = 'E2E1765_PRIVATE_ANONYMOUS_ANNOTATION';
      const forbiddenAnnotationName = 'E2E1765_PRIVATE_MEANINGFUL_ANNOTATION';
      const collectorFailures: string[] = [];
      const rateLimitMessages: string[] = [];
      let toolboxPollCursor = 0;
      let toolboxPollTimelineStart = 0;
      let toolboxObservation:
        | Promise<
            [
              PromiseSettledResult<{
                poll: Awaited<ReturnType<Page['waitForResponse']>>;
                timing: {
                  startedAt: number;
                  finishedAt: number;
                  startTime: number;
                  endTime: number;
                  duration: number;
                };
              }>,
            ]
          >
        | undefined;
      try {
        const page = await app.firstWindow();
        const collectorRequestStarts: Array<{
          path: string;
          observedAt: number;
          startedAt: number;
        }> = [];
        page.on('request', (request) => {
          if (request.url().startsWith(collector.url))
            collectorRequestStarts.push({
              path: new URL(request.url()).pathname,
              observedAt: Date.now(),
              startedAt: request.timing().startTime,
            });
        });
        page.on('requestfailed', (request) => {
          if (request.url().startsWith(collector.url)) {
            collectorFailures.push(`${request.url()}: ${request.failure()?.errorText ?? 'failed'}`);
          }
        });
        page.on('response', (response) => {
          if (response.url().startsWith(collector.url) && response.status() >= 400) {
            collectorFailures.push(`${response.status()} ${response.url()}`);
          }
        });
        page.on('console', (message) => {
          if (/rate.?limit/i.test(message.text())) rateLimitMessages.push(message.text());
        });
        await page.waitForLoadState('domcontentloaded');
        await page.waitForSelector('[data-testid="files-button"]', { timeout: 30_000 });
        const ownedWindowId = await withElectronMainContextRetry(async () => {
          const owner = await app.browserWindow(page);
          try {
            return await owner.evaluate((win: BrowserWindow) => win.id);
          } finally {
            await owner.dispose();
          }
        });
        await page.waitForFunction(
          () =>
            typeof (
              window as unknown as {
                __test?: { mountFolderInPlace?: unknown };
              }
            ).__test?.mountFolderInPlace === 'function'
        );
        await page.evaluate(async (path) => {
          await (
            window as unknown as {
              __test: { mountFolderInPlace(path: string): Promise<void> };
            }
          ).__test.mountFolderInPlace(path);
        }, workspace.dir);

        const consentToast = page
          .locator('[data-testid="toast-info"]')
          .filter({ hasText: 'DNAForge shares usage analytics and crash reports' });
        await expect(consentToast).toBeVisible({ timeout: 15_000 });
        await expect(consentToast).toContainText('You can turn this off in Settings.');
        await expect(
          consentToast.getByRole('button', { name: 'Share optional analytics' })
        ).toHaveCount(0);
        await expect(consentToast.getByRole('button', { name: 'Turn off' })).toHaveCount(0);
        await expect(consentToast.getByRole('button', { name: 'Privacy details' })).toBeVisible();
        await expect(consentToast).toHaveAttribute('data-toast-dismiss-on', 'surface');
        await expect
          .poll(() => readSettings(page))
          .toMatchObject({
            analytics_banner_seen: 'false',
            analytics_consent: 'true',
            analytics_consent_version: '3',
          });

        const bridgeState = await page.evaluate(async () => {
          const analytics = (
            window as unknown as {
              electronAPI: {
                analytics: {
                  getRuntimeConfig(): Promise<Record<string, unknown> | null>;
                  getOptIn(): Promise<boolean>;
                };
              };
            }
          ).electronAPI.analytics;
          return {
            config: await analytics.getRuntimeConfig(),
            optedIn: await analytics.getOptIn(),
          };
        });
        expect(bridgeState).toMatchObject({
          optedIn: true,
          config: {
            apiKey: POSTHOG_API_KEY,
            host: collector.url,
            appVersion: expect.stringMatching(/^\d+\.\d+\.\d+/),
            platformFamily: expect.stringMatching(/^(macos|windows|linux)$/),
            environment: 'test',
            releaseChannel: 'closed_beta',
            pseudonymousInstallId: expect.stringMatching(/^[0-9a-f-]{36}$/),
            isSynthetic: true,
            telemetryCanaryId: CANARY_ID,
            telemetryActor: 'canary',
          },
        });

        const sessionStarted = await collector.waitForEvent('app_session_started', {
          after: startupCursor,
          timeoutMs: 15_000,
        });
        const startupScreen = await collector.waitForEvent(
          (event: { event?: string; properties?: Record<string, unknown> }) =>
            event.event === 'screen_viewed' && event.properties?.source_surface === 'startup',
          { after: startupCursor, timeoutMs: 15_000 }
        );
        const sharedInstallId = sessionStarted.properties?.pseudonymous_install_id;
        expect(sharedInstallId).toMatch(/^[0-9a-f-]{36}$/);
        for (const event of [sessionStarted, startupScreen]) {
          expect(event.properties).toMatchObject({
            app_version: expect.stringMatching(/^\d+\.\d+\.\d+/),
            platform_family: expect.stringMatching(/^(macos|windows|linux)$/),
            environment: 'test',
            release_channel: 'closed_beta',
            pseudonymous_install_id: sharedInstallId,
            is_synthetic: true,
            telemetry_canary_id: CANARY_ID,
            telemetry_actor: 'canary',
          });
        }
        const workspaceOpened = await collector.waitForEvent('workspace_opened', {
          after: startupCursor,
          timeoutMs: 15_000,
        });
        expect(workspaceOpened.properties).toMatchObject({
          pseudonymous_install_id: sharedInstallId,
          telemetry_canary_id: CANARY_ID,
          telemetry_actor: 'canary',
        });
        const workspaceDeliveryCursor = collector.cursor();
        await collector.expectNoEvent('workspace_opened', {
          after: workspaceDeliveryCursor,
          quietMs: 1_500,
        });
        expect(
          collector.eventsSince(startupCursor).filter((event) => event.event === 'workspace_opened')
        ).toHaveLength(1);
        await consentToast
          .getByText('DNAForge shares usage analytics and crash reports', { exact: false })
          .click();
        await expect(consentToast).toBeHidden({ timeout: 2_000 });
        await expect
          .poll(() => readSettings(page))
          .toMatchObject({ analytics_banner_seen: 'true' });

        await expect
          .poll(
            () =>
              page.evaluate(() => {
                const store = (
                  window as unknown as {
                    __workspaceStore: { getState(): { folders: { name: string }[] } };
                  }
                ).__workspaceStore;
                return store
                  .getState()
                  .folders.some((folder) => folder.name === 'DNAForge Samples');
              }),
            { timeout: 40_000 }
          )
          .toBe(true);
        await expect(page.getByTestId('pending-import-row')).toHaveCount(0, { timeout: 40_000 });
        await page.evaluate(async (root) => {
          const bridge = (
            window as unknown as {
              __test: {
                getWorkspaceRootPaths(): string[];
                waitForWorkspaceReconcileIdle(root: string): Promise<void>;
              };
            }
          ).__test;
          if (!bridge.getWorkspaceRootPaths().includes(root))
            throw new Error('Owned privacy workspace is not mounted');
          await bridge.waitForWorkspaceReconcileIdle(root);
        }, workspace.dir);

        const fileCursor = collector.cursor();
        const forbiddenFile = fileTreeItemByName(page, forbiddenFileName);
        await page.getByTestId('files-button').click();
        if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true') {
          await page.getByTestId('files-button').click();
        }
        const fixtureRoot = page.locator(
          `[data-workspace-root-path=${JSON.stringify(workspace.dir)}]`
        );
        await expect(fixtureRoot).toBeVisible();
        const rootRow = fixtureRoot.getByRole('treeitem').first();
        if ((await rootRow.getAttribute('aria-expanded')) !== 'true') await rootRow.click();
        await expect(forbiddenFile).toBeVisible({ timeout: 15_000 });
        await forbiddenFile.dblclick();
        await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({
          timeout: 15_000,
        });
        const fileOpened = await collector.waitForEvent('file_opened', {
          after: fileCursor,
          timeoutMs: 15_000,
        });
        expect(fileOpened.properties).toMatchObject({
          file_type_category: 'dna',
          pseudonymous_install_id: sharedInstallId,
        });
        expect(JSON.stringify(fileOpened.properties)).not.toContain(forbiddenFileName);
        const nativeHead = await page.evaluate(async (path) => {
          const api = (
            window as unknown as {
              electronAPI: {
                shell: {
                  readGitHead(path: string, requestId: string): Promise<string | null>;
                };
              };
            }
          ).electronAPI;
          return api.shell.readGitHead(path, crypto.randomUUID());
        }, forbiddenFilePath);
        expect(nativeHead).toBe(readFileSync(forbiddenFilePath, 'utf8'));

        await page.evaluate(
          ({ path, name, sequence }) => {
            const marker = document.createElement('div');
            marker.dataset.analyticsLeakSentinel = 'true';
            marker.dataset.entryPath = path;
            marker.dataset.entryName = name;
            marker.dataset.rowSequence = sequence;
            marker.title = path;
            document.body.appendChild(marker);
          },
          { path: forbiddenFilePath, name: forbiddenFileName, sequence: forbiddenSequence }
        );

        const anonymousMeaningfulCursor = collector.cursor();
        await page.getByTestId('toolbar-auto-annotate').click();
        await expect(page.getByTestId('add-annotation-button')).toBeVisible({ timeout: 10_000 });
        await page.getByTestId('add-annotation-button').click();
        await page.getByTestId('add-name-input').fill(forbiddenAnonymousAnnotationName);
        await page.getByTestId('add-start-input').fill('12');
        await page.getByTestId('add-end-input').fill('20');
        await page.getByTestId('add-save-button').click();
        await expect(page.getByTestId('annotation-add-form')).toBeHidden({ timeout: 5_000 });
        await collector.waitForAcceptedEvent(
          (event) =>
            event.event === 'workflow_action_observed' &&
            event.properties?.workflow === 'annotation' &&
            event.properties?.workflow_action === 'create' &&
            event.properties?.workflow_status === 'created',
          { after: anonymousMeaningfulCursor, timeoutMs: 15_000 }
        );
        await collector.expectNoEvent('meaningful_activity_completed', {
          after: anonymousMeaningfulCursor,
          quietMs: 500,
        });
        await page.getByTestId('toolbar-auto-annotate').click();
        await expect(page.getByTestId('add-annotation-button')).toBeHidden({ timeout: 5_000 });

        const identityCursor = collector.cursor();
        await page.evaluate((accountId) => {
          (
            window as unknown as {
              __test: {
                setAuthState(state: {
                  status: 'signed-in';
                  session: {
                    accountId: string;
                    desktopSessionId: string;
                    channel: string;
                    accessTokenExpiresAt: string;
                  };
                }): void;
              };
            }
          ).__test.setAuthState({
            status: 'signed-in',
            session: {
              accountId,
              desktopSessionId: 'e2e2001-e2e-session',
              channel: 'test',
              accessTokenExpiresAt: new Date(Date.now() + 60_000).toISOString(),
            },
          });
        }, ACCOUNT_ID);
        await collector.waitForEvent(
          (event: { event?: string; properties?: Record<string, unknown> }) =>
            event.event === '$identify' && event.properties?.distinct_id === ACCOUNT_ID,
          { after: identityCursor, timeoutMs: 15_000 }
        );

        const meaningfulCursor = collector.cursor();
        await page.getByTestId('toolbar-auto-annotate').click();
        await expect(page.getByTestId('add-annotation-button')).toBeVisible({ timeout: 10_000 });
        await page.getByTestId('add-annotation-button').click();
        await expect(page.getByTestId('annotation-add-form')).toBeVisible({ timeout: 5_000 });
        await page.getByTestId('add-name-input').fill(forbiddenAnnotationName);
        await page.getByTestId('add-start-input').fill('2');
        await page.getByTestId('add-end-input').fill('10');
        await expect(page.getByTestId('add-save-button')).toBeEnabled();
        await page.getByTestId('add-save-button').click();
        await expect(page.getByTestId('annotation-add-form')).toBeHidden({ timeout: 5_000 });

        await collector.waitForAcceptedEvent(
          (event) =>
            event.event === 'workflow_action_observed' &&
            event.properties?.workflow === 'annotation' &&
            event.properties?.workflow_action === 'create' &&
            event.properties?.workflow_status === 'created',
          { after: meaningfulCursor, timeoutMs: 15_000 }
        );
        await collector.waitForTrafficQuiet({ quietMs: 500, timeoutMs: 10_000 });
        const meaningfulEvents = collector
          .eventsSince(meaningfulCursor)
          .filter((event) => event.event === 'meaningful_activity_completed');
        expect(meaningfulEvents).toHaveLength(0);
        expect(
          collector
            .eventsSince(meaningfulCursor)
            .some(
              (event) =>
                event.event === 'telemetry_payload_rejected' &&
                event.properties?.rejected_event === 'meaningful_activity_completed'
            )
        ).toBe(false);

        const privateFeedbackDecoy = 'E2E3369_PRIVATE_FEEDBACK_DECOY';
        const feedbackSemanticDecoy = 'E2E3369_PRIVATE_SEMANTIC_BODY_DECOY';
        const publicReplayBarrier = 'Public feedback collection barrier complete';
        const maskedPublicReplayBarrier = '****** ******** ********** ******* ********';
        const publicReplayProbeClass = 'e2e3369-public-replay-mutation';
        await collector.waitForTrafficQuiet({ quietMs: 500, timeoutMs: 10_000 });
        await page.evaluate(() => {
          const root = document.createElement('section');
          root.dataset.testid = 'e2e3369-public-collection-fixture';
          root.style.cssText =
            'position:fixed;right:8px;top:40px;z-index:99999;background:white;color:black';
          for (const phase of ['before', 'after']) {
            const button = document.createElement('button');
            button.type = 'button';
            button.dataset.testid = `e2e3369-public-collection-${phase}`;
            button.textContent = `Public feedback control ${phase}`;
            button.setAttribute(
              'data-ph-capture-attribute-action',
              phase === 'before' ? 'open' : 'close'
            );
            button.setAttribute('data-ph-capture-attribute-surface', 'static_page');
            root.appendChild(button);
          }
          const replayText = document.createElement('span');
          replayText.dataset.testid = 'e2e3369-public-replay-content';
          root.appendChild(replayText);
          document.body.appendChild(root);
        });
        try {
          const acceptedPublicControl = async (phase: 'before' | 'after', after: number) => {
            const testId = `e2e3369-public-collection-${phase}`;
            const action = phase === 'before' ? 'open' : 'close';
            await page.getByTestId(testId).click();
            await Promise.all([
              collector.waitForAcceptedEvent(
                (event) =>
                  event.event === 'interaction_observed' &&
                  event.properties?.event_type === 'click' &&
                  event.properties?.target_test_id === testId,
                { after, timeoutMs: 15_000 }
              ),
              collector.waitForAcceptedEvent(
                (event) => {
                  if (event.event !== '$autocapture') return false;
                  const properties = event.properties;
                  if (properties?.action === action && properties.surface === 'static_page')
                    return true;
                  const elements = properties?.$elements;
                  return (
                    Array.isArray(elements) &&
                    elements.some(
                      (element: unknown) =>
                        typeof element === 'object' &&
                        element !== null &&
                        'tag_name' in element &&
                        element.tag_name === 'button' &&
                        'action' in element &&
                        element.action === action &&
                        'surface' in element &&
                        element.surface === 'static_page'
                    )
                  );
                },
                { after, timeoutMs: 15_000 }
              ),
            ]);
          };
          await acceptedPublicControl('before', collector.cursor());
          const privateCursor = collector.cursor();
          const privateTrafficCursor = collector.trafficCursor();
          await page.getByRole('button', { name: 'Send feedback', exact: true }).click();
          const feedbackInput = page.getByRole('textbox', { name: 'Feedback message' });
          await feedbackInput.fill(privateFeedbackDecoy);
          await feedbackInput.press('End');
          await feedbackInput.evaluate((input) => {
            for (const type of [
              'click',
              'auxclick',
              'contextmenu',
              'keydown',
              'dragstart',
              'drop',
              'focusin',
            ]) {
              input.dispatchEvent(
                type === 'keydown'
                  ? new KeyboardEvent(type, {
                      key: 'z',
                      code: 'KeyZ',
                      bubbles: true,
                      composed: true,
                    })
                  : new Event(type, { bubbles: true, composed: true })
              );
            }
          });
          await page.getByRole('button', { name: 'Cancel', exact: true }).click();
          await expect(feedbackInput).toBeHidden();

          const feedbackReceiptCursor = collector.cursor();
          await page.getByRole('button', { name: 'Send feedback', exact: true }).click();
          await feedbackInput.fill(feedbackSemanticDecoy);
          await page.getByRole('button', { name: 'Send', exact: true }).click();
          await expect(page.getByTestId('feedback-composer')).toBeHidden();
          const feedbackAccepted = await collector.waitForAcceptedEvent(
            (event) =>
              event.event === 'feedback_stage' &&
              event.properties?.feedback_stage === 'backend_accepted',
            { after: feedbackReceiptCursor, timeoutMs: 15_000 }
          );
          await collector.waitForTrafficQuiet({ quietMs: 500, timeoutMs: 10_000 });
          const feedbackEvents = collector
            .eventsSince(feedbackReceiptCursor)
            .filter((event) => event.event === 'feedback_stage');
          expect(feedbackEvents.map((event) => event.properties?.feedback_stage)).toEqual([
            'accepted_intent',
            'durable_queue',
            'backend_accepted',
          ]);
          expect(new Set(feedbackEvents.map((event) => event.properties?.operation_id)).size).toBe(
            1
          );
          for (const event of feedbackEvents) {
            expect(event.properties).toMatchObject({
              identity_kind: 'anonymous',
              feedback_origin: 'current',
              feedback_origin_class: 'synthetic',
            });
            expect(event.distinct_id ?? event.properties?.distinct_id).not.toBe(ACCOUNT_ID);
            expect(event.properties?.$insert_id).toMatch(/^[0-9a-f-]{36}$/);
          }
          expect(Number(feedbackAccepted.properties?.origin_started_at_ms)).toBeLessThanOrEqual(
            Number(feedbackAccepted.properties?.occurred_at_ms)
          );
          expect(Number(feedbackAccepted.properties?.occurred_at_ms)).toBeLessThanOrEqual(
            Number(feedbackAccepted.properties?.emitted_at_ms)
          );

          await acceptedPublicControl('after', collector.cursor());
          const publicReplayCursor = collector.cursor();
          await page.getByTestId('e2e3369-public-replay-content').evaluate(
            (element, { text, className }) => {
              const output = document.createElement('output');
              output.className = className;
              output.textContent = text;
              element.replaceChildren(output);
            },
            { text: publicReplayBarrier, className: publicReplayProbeClass }
          );
          toolboxPollCursor = collector.cursor();
          toolboxPollTimelineStart = await page.evaluate(() => performance.now());
          toolboxObservation = Promise.allSettled([
            (async () => {
              const poll = await page.waitForResponse(
                (response) => {
                  const url = new URL(response.url());
                  return (
                    ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
                    url.pathname === '/toolbox/status' &&
                    response.request().method() === 'GET'
                  );
                },
                { timeout: 35_000 }
              );
              const toolboxResource = {
                url: poll.url(),
                after: toolboxPollTimelineStart,
              };
              await page.waitForFunction(
                ({ url, after }) =>
                  performance
                    .getEntriesByName(url, 'resource')
                    .some((entry) => (entry as PerformanceResourceTiming).responseEnd >= after),
                toolboxResource
              );
              const timing = await page.evaluate(({ url, after }) => {
                const entry = performance
                  .getEntriesByName(url, 'resource')
                  .filter((entry) => (entry as PerformanceResourceTiming).responseEnd >= after)
                  .at(-1) as PerformanceResourceTiming | undefined;
                if (!entry) throw new Error('Observed toolbox resource timing disappeared');
                return {
                  startedAt: performance.timeOrigin + entry.startTime,
                  finishedAt: performance.timeOrigin + entry.responseEnd,
                  startTime: Math.round(entry.startTime),
                  endTime: Math.round(entry.responseEnd),
                  duration: entry.duration,
                };
              }, toolboxResource);

              return { poll, timing };
            })(),
          ]);
          await expect
            .poll(
              () =>
                collector
                  .requestsSince(publicReplayCursor)
                  .some(
                    (request) =>
                      request.responseStatus >= 200 &&
                      request.responseStatus < 300 &&
                      !request.decodeError &&
                      request.events.some(({ value }) => value.event === '$snapshot') &&
                      [
                        request.parsed,
                        ...(request.nestedReplay ?? []).map((entry) => entry.value),
                      ].some((value) =>
                        hasMaskedReplayMutation(
                          value,
                          publicReplayProbeClass,
                          maskedPublicReplayBarrier
                        )
                      )
                  ),
              {
                message:
                  'accepted decoded rrweb must contain the fresh post-control masked output mutation',
                timeout: 15_000,
              }
            )
            .toBe(true);
          expect(
            collector.findLeaks([publicReplayBarrier], {
              after: privateCursor,
              trafficAfter: privateTrafficCursor,
            }),
            'public barrier text must remain masked'
          ).toEqual([]);

          const privateFeedbackOrigin = (event: CapturedPostHogEvent): boolean => {
            const properties = event.properties;
            if (event.event === 'interaction_observed') {
              return (
                properties?.target_test_id === 'feedback-message' ||
                properties?.target_label === 'Feedback message' ||
                properties?.target_tag === 'textarea'
              );
            }
            const elements = properties?.$elements;
            if (event.event !== '$autocapture' || !Array.isArray(elements)) return false;
            const target: unknown = elements[0];
            return (
              typeof target === 'object' &&
              target !== null &&
              'tag_name' in target &&
              target.tag_name === 'textarea'
            );
          };
          await collector.expectNoEvent(privateFeedbackOrigin, {
            after: privateCursor,
            quietMs: 1_000,
          });
          expect(collector.findLeaks([privateFeedbackDecoy, feedbackSemanticDecoy])).toEqual([]);
        } finally {
          await page
            .evaluate(() =>
              document.querySelector('[data-testid="e2e3369-public-collection-fixture"]')?.remove()
            )
            .catch(() => {});
        }

        const burstCursor = collector.cursor();
        const burstTrafficCursor = collector.trafficCursor();
        await page.evaluate(() => {
          const form = document.createElement('form');
          form.dataset.testid = 'telemetry-click-burst-form';
          form.style.position = 'fixed';
          form.style.right = '8px';
          form.style.bottom = '8px';
          form.style.zIndex = '99999';
          form.addEventListener('submit', (event) => event.preventDefault());
          const button = document.createElement('button');
          button.type = 'submit';
          button.dataset.testid = 'telemetry-click-burst-submit';
          button.textContent = 'Telemetry burst';
          const select = document.createElement('select');
          select.dataset.testid = 'telemetry-click-burst-select';
          for (const value of ['alpha', 'beta']) {
            const option = document.createElement('option');
            option.value = value;
            option.textContent = value;
            select.appendChild(option);
          }
          const input = document.createElement('input');
          input.dataset.testid = 'telemetry-burst-input';
          form.append(button, select, input);
          document.body.appendChild(form);
        });
        const burstInput = page.getByTestId('telemetry-burst-input');
        const box = await burstInput.boundingBox();
        expect(box).not.toBeNull();
        await page.mouse.move((box?.x ?? 0) + 1, (box?.y ?? 0) + 1);
        await burstInput.evaluate((input) => {
          for (let index = 0; index < 74; index += 1) {
            input.dispatchEvent(
              new MouseEvent('mousemove', {
                bubbles: true,
                clientX: index % 15,
                clientY: index % 7,
              })
            );
          }
        });
        for (let index = 0; index < 8; index += 1) {
          await page.getByTestId('telemetry-click-burst-submit').click();
        }
        for (let index = 0; index < 4; index += 1) {
          await page
            .getByTestId('telemetry-click-burst-select')
            .selectOption(index % 2 === 0 ? 'beta' : 'alpha');
        }
        await burstInput.fill(forbiddenInput);
        await page.keyboard.press('End');
        await page.keyboard.type('X');

        await collector.waitForEvent(
          () =>
            collector.eventsSince(burstCursor).filter((event) => event.event === '$autocapture')
              .length >= 8,
          { after: burstCursor, timeoutMs: 15_000 }
        );
        await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 10_000 });

        const burstEvents = collector.eventsSince(burstCursor);
        const burstEventCounts = Object.fromEntries(
          Array.from(
            burstEvents.reduce((counts, event) => {
              if (typeof event.event !== 'string')
                throw new Error('Captured event name is missing.');
              counts.set(event.event, (counts.get(event.event) ?? 0) + 1);
              return counts;
            }, new Map<string, number>())
          ).sort(([left], [right]) => left.localeCompare(right))
        );
        const burstAutocaptureEvents = burstEvents.filter(
          (event: { event?: string }) => event.event === '$autocapture'
        );
        const burstGestureEvents = burstEvents.filter(
          (event: { event?: string }) =>
            event.event === '$autocapture' || event.event === 'interaction_observed'
        );
        expect(
          burstEvents.some((event: { event?: string }) => event.event === 'interaction_observed')
        ).toBe(true);
        expect(burstAutocaptureEvents.length).toBeGreaterThanOrEqual(8);
        expect(
          burstGestureEvents.length,
          `gesture burst event counts: ${JSON.stringify(burstEventCounts)}`
        ).toBeGreaterThanOrEqual(8);
        expect(
          burstEvents.filter((event) => event.event === 'telemetry_payload_rejected'),
          `gesture burst event counts: ${JSON.stringify(burstEventCounts)}`
        ).toEqual([]);
        expect(
          collector
            .trafficSince(burstTrafficCursor)
            .filter(
              (request) => request.category === 'ingestion' && !isReplayPayload(request.parsed)
            ).length
        ).toBeLessThanOrEqual(6);
        expect(
          collector
            .trafficSince(startupTrafficCursor)
            .some((request) => isReplayPayload(request.parsed))
        ).toBe(true);
        expect(
          collector.findLeaks([forbiddenInput], { ignoreReplay: true }),
          'typed secrets must not appear on custom events'
        ).toEqual([]);
        expect(collector.findLeaks([privateFeedbackDecoy, feedbackSemanticDecoy])).toEqual([]);
        expect(rateLimitMessages).toEqual([]);
        expect(collectorFailures).toEqual([]);

        const toolCursor = collector.cursor();
        await page.getByTestId('ai-tools-button').click();
        const chatInput = page.getByTestId('ai-input');
        await expect(chatInput).toBeVisible({ timeout: 10_000 });
        const toolOpened = await collector.waitForEvent(
          (event: { event?: string; properties?: Record<string, unknown> }) =>
            event.event === 'tool_opened' && event.properties?.tool_id === 'agent_chat',
          { after: toolCursor, timeoutMs: 15_000 }
        );
        expect(toolOpened.properties).toMatchObject({
          pseudonymous_install_id: sharedInstallId,
          telemetry_canary_id: CANARY_ID,
          telemetry_actor: 'canary',
        });

        const workflowCursor = collector.cursor();
        const workflowTurnId = '20010000-0000-4000-8000-000000000010';
        await page.evaluate(
          async ({ turnId, workspacePath }) => {
            const chatStore = (
              window as unknown as {
                __chatStore: {
                  getState(): {
                    currentConversationId: string | null;
                    _convStates: Map<string, Record<string, unknown>>;
                    newConversation(path: string | null): Promise<string>;
                  };
                  setState(state: Record<string, unknown>): void;
                };
              }
            ).__chatStore;
            const conversationId = await chatStore.getState().newConversation(workspacePath);
            const state = chatStore.getState();
            const prior = state._convStates.get(conversationId) ?? {};
            const turn = {
              id: turnId,
              conversationId,
              routeKind: 'provider',
              hostId: 'direct-api:anthropic',
              provider: 'anthropic',
              model: 'test-model',
              transport: null,
              authorityProfileId: null,
              permissionMode: null,
              routeSnapshotJson: '{}',
              status: 'running',
              terminalReason: null,
              error: null,
              startedAt: Date.now(),
              completedAt: null,
            };
            const next = {
              ...prior,
              turns: { [turnId]: turn },
              activeTurnId: turnId,
              isLoading: true,
              isStreaming: true,
            };
            const conversations = new Map(state._convStates);
            conversations.set(conversationId, next);
            chatStore.setState({ _convStates: conversations, ...next });
          },
          { turnId: workflowTurnId, workspacePath: workspace.dir }
        );
        const workflowStart = await collector.waitForEvent(
          (event) =>
            event.event === 'workflow_action_observed' &&
            event.properties?.action_phase === 'start' &&
            event.properties?.action_id === workflowTurnId,
          { after: workflowCursor, timeoutMs: 15_000 }
        );
        expect(workflowStart.properties?.workflow).toBe('ask_ai');
        await page.evaluate((turnId) => {
          const chatStore = (
            window as unknown as {
              __chatStore: {
                getState(): {
                  currentConversationId: string | null;
                  _convStates: Map<string, { turns?: Record<string, Record<string, unknown>> }>;
                };
                setState(state: Record<string, unknown>): void;
              };
            }
          ).__chatStore;
          const state = chatStore.getState();
          const conversationId = state.currentConversationId;
          const prior = conversationId ? state._convStates.get(conversationId) : undefined;
          const running = prior?.turns?.[turnId];
          if (!conversationId || !prior || !running)
            throw new Error('running telemetry turn missing');
          const next = {
            ...prior,
            turns: {
              ...prior.turns,
              [turnId]: {
                ...running,
                status: 'completed',
                terminalReason: 'completed',
                completedAt: Date.now(),
              },
            },
            activeTurnId: null,
            isLoading: false,
            isStreaming: false,
          };
          const conversations = new Map(state._convStates);
          conversations.set(conversationId, next);
          chatStore.setState({ _convStates: conversations, ...next });
        }, workflowTurnId);
        const workflowResult = await collector.waitForEvent(
          (event) =>
            event.event === 'workflow_action_observed' &&
            event.properties?.action_phase === 'result' &&
            event.properties?.action_id === workflowTurnId,
          { after: workflowCursor, timeoutMs: 15_000 }
        );
        expect(workflowResult.properties).toMatchObject({
          success: true,
          workflow_status: 'completed',
        });
        if (!toolboxObservation) throw new Error('Toolbox background observation was not admitted');
        const [toolboxPollResult, toolboxHomeResult] = await Promise.all([
          toolboxObservation.then(([result]) => result),
          Promise.allSettled([
            (async () => {
              await collector.expectNoEvent('meaningful_activity_completed', {
                after: workflowCursor,
                quietMs: 500,
              });
              await page.getByTestId('home-button').click();
              await expect(page.getByTestId('home-panel')).toBeVisible({ timeout: 10_000 });
            })(),
          ]).then(([result]) => result),
        ]);
        if (toolboxHomeResult.status === 'rejected') throw toolboxHomeResult.reason;
        if (toolboxPollResult.status === 'rejected') throw toolboxPollResult.reason;
        const toolboxPoll = toolboxPollResult.value.poll;
        expect(await toolboxPoll.finished()).toBeNull();
        expect(toolboxPoll.status()).toBe(200);
        const toolboxTiming = toolboxPollResult.value.timing;
        const toolboxPollStartedAt = toolboxTiming.startedAt;
        const toolboxPollFinishedAt = toolboxTiming.finishedAt;
        await testInfo.attach('F27-native-rate-limit-poll-clock.json', {
          body: JSON.stringify({
            source: 'renderer_resource_timing',
            ...toolboxTiming,
            protocolStartedAt: toolboxPoll.request().timing().startTime,
            method: toolboxPoll.request().method(),
            status: toolboxPoll.status(),
          }),
          contentType: 'application/json',
        });
        const containsToolboxNetworkRecord = (value: unknown): boolean => {
          if (Array.isArray(value)) return value.some(containsToolboxNetworkRecord);
          if (!value || typeof value !== 'object') return false;
          const record = value as Record<string, unknown>;
          if (
            record.plugin === 'rrweb/network@1' &&
            record.payload &&
            typeof record.payload === 'object'
          ) {
            const requests = (record.payload as { requests?: unknown }).requests;
            if (
              Array.isArray(requests) &&
              requests.some((request: unknown) => {
                if (!request || typeof request !== 'object') return false;
                const timing = request as {
                  name?: unknown;
                  timestamp?: unknown;
                  initiatorType?: unknown;
                  entryType?: unknown;
                  responseStatus?: unknown;
                  startTime?: unknown;
                  endTime?: unknown;
                  duration?: unknown;
                };
                return (
                  timing.name === 'dnaforge:' &&
                  timing.initiatorType === 'fetch' &&
                  timing.entryType === 'resource' &&
                  timing.responseStatus === 200 &&
                  typeof timing.timestamp === 'number' &&
                  timing.startTime === toolboxTiming.startTime &&
                  timing.endTime === toolboxTiming.endTime &&
                  typeof timing.duration === 'number' &&
                  Math.abs(timing.duration - toolboxTiming.duration) <= 2
                );
              })
            )
              return true;
          }
          return Object.values(record).some(containsToolboxNetworkRecord);
        };
        await expect
          .poll(
            () =>
              collector
                .requestsSince(toolboxPollCursor)
                .some(
                  (request) =>
                    request.responseStatus >= 200 &&
                    request.responseStatus < 300 &&
                    !request.decodeError &&
                    isReplayPayload(request.parsed) &&
                    [
                      request.parsed,
                      ...(request.nestedReplay ?? []).map((entry) => entry.value),
                    ].some(containsToolboxNetworkRecord)
                ),
            { timeout: 15_000 }
          )
          .toBe(true);
        await testInfo.attach('F27-native-rate-limit-background-poll-barrier.json', {
          body: JSON.stringify({
            producer: 'toolbox_status',
            responseStatus: toolboxPoll.status(),
            startedAt: toolboxPollStartedAt,
            finishedAt: toolboxPollFinishedAt,
            acceptedReplayObserved: true,
          }),
          contentType: 'application/json',
        });
        await collector.waitForAcceptedEvent(
          (event) =>
            event.event === 'project_lifecycle_observed' &&
            event.properties?.project_source === 'sample' &&
            event.properties?.workspace_source === 'automatic_sample' &&
            event.properties?.project_phase === 'indexed',
          { after: startupCursor, timeoutMs: 40_000 }
        );
        await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 10_000 });
        const rateLimitCursor = collector.cursor();
        const failureCursor = collectorFailures.length;
        collector.rateLimitNext(1);
        await page.getByTestId('ai-tools-button').click();
        await collector.waitForEvent(
          (event) => event.event === 'tool_opened' && event.properties?.tool_id === 'agent_chat',
          { after: rateLimitCursor, timeoutMs: 15_000 }
        );
        await collector.waitForTrafficQuiet({ quietMs: 7_000, timeoutMs: 15_000 });
        const rejectedRequests = collector.requestsSince(rateLimitCursor);
        expect(rejectedRequests.filter((request) => request.responseStatus === 429)).toHaveLength(
          1
        );
        expect(rejectedRequests.length).toBeLessThanOrEqual(8);

        await page.getByTestId('settings-button').click();
        await collector.waitForAcceptedEvent(
          (event) => event.event === 'tool_opened' && event.properties?.tool_id === 'settings',
          { after: rateLimitCursor, timeoutMs: 30_000 }
        );
        await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 30_000 });
        const rateLimitRequests = collector.requestsSince(rateLimitCursor);
        expect(rateLimitRequests.some((request) => request.responseStatus === 429)).toBe(true);
        expect(rateLimitRequests.some((request) => request.responseStatus === 200)).toBe(true);
        const eventIdsIn = (parsed: unknown): string[] => {
          const batch = Array.isArray(parsed)
            ? parsed
            : Array.isArray((parsed as { batch?: unknown } | null)?.batch)
              ? (parsed as { batch: unknown[] }).batch
              : [parsed];
          return batch.flatMap((event) => {
            const id = (event as { uuid?: unknown } | null)?.uuid;
            return typeof id === 'string' ? [id] : [];
          });
        };
        const rejectedEventIds = new Set(
          rateLimitRequests
            .filter((request) => request.responseStatus === 429)
            .flatMap((request) => eventIdsIn(request.parsed))
        );
        expect(rejectedEventIds.size).toBeGreaterThan(0);
        expect(
          rateLimitRequests
            .filter((request) => request.responseStatus !== 429)
            .flatMap((request) => eventIdsIn(request.parsed))
            .filter((id) => rejectedEventIds.has(id))
        ).toEqual([]);
        expect(
          collectorFailures.slice(failureCursor).filter((failure) => !failure.startsWith('429 '))
        ).toEqual([]);

        await collector.waitForTrafficQuiet({ quietMs: 1_500, timeoutMs: 30_000 });
        const replayRecords = collector
          .eventsSince(startupCursor)
          .filter((event) => event.event === '$snapshot')
          .flatMap((event) => {
            const data = event.properties?.$snapshot_data;
            return Array.isArray(data) ? data : [data];
          }) as Array<{ type?: number; data?: { node?: unknown } } | undefined>;
        expect(replayRecords.some((record) => record?.type === 2 && record.data?.node)).toBe(true);
        expect(JSON.stringify(replayRecords)).toContain('****');
        expect(
          collector.findLeaks([
            forbiddenInput,
            forbiddenFileName,
            forbiddenFilePath,
            forbiddenSequence,
            forbiddenAnnotationName,
            forbiddenAnonymousAnnotationName,
          ]),
          'session replay and events must not carry user content'
        ).toEqual([]);

        await openSettings(page);
        await page.getByTestId('settings-nav-about').click();
        const privacySection = page.getByTestId('settings-section-privacy');
        await expect(
          privacySection.getByRole('link', { name: 'Read our Privacy Policy' })
        ).toHaveAttribute('href', 'https://dnaforge.com/privacy');
        await expect(privacySection.getByTestId('bind-earlier-activity')).toHaveCount(0);
        const analyticsSwitch = privacySection.getByRole('switch', {
          name: 'Share usage analytics and crash reports',
        });
        await expect(analyticsSwitch).toHaveAttribute('aria-checked', 'true');

        const revokeRequestedAt = Date.now();
        await analyticsSwitch.click();
        await expect(analyticsSwitch).toHaveAttribute('aria-checked', 'false');
        const revokeAcknowledgedAt = Date.now();
        await expect.poll(() => readSettings(page)).toMatchObject({ analytics_consent: 'false' });
        await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 10_000 });

        const revokedTrafficCursor = collector.trafficCursor();
        await page.reload();
        await page.waitForLoadState('domcontentloaded');
        await page.waitForSelector('[data-testid="files-button"]', { timeout: 30_000 });
        await expect(consentToast).toHaveCount(0);
        await page.getByTestId('ai-tools-button').click();
        await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 10_000 });
        await testInfo.attach('revocation-request-timing.json', {
          body: JSON.stringify({
            revokeRequestedAt,
            revokeAcknowledgedAt,
            requests: collectorRequestStarts.filter(
              (request) => request.observedAt >= revokeRequestedAt
            ),
            lateTrafficCount: collector.trafficSince(revokedTrafficCursor).length,
          }),
          contentType: 'application/json',
        });
        expect(collector.trafficSince(revokedTrafficCursor)).toEqual([]);

        await app.evaluate(() => {
          process.env.DNAFORGE_ANALYTICS_CONSENT_REGIME = 'opt_in';
        });
        const defaultConsentAt = Date.now();
        await runNativeFixtureStatements(app, [
          {
            sql: "INSERT OR REPLACE INTO settings (key, value, updated_at) VALUES ('analytics_consent', 'true', ?), ('analytics_consent_version', '3', ?), ('analytics_consent_basis', 'default', ?)",
            params: [defaultConsentAt, defaultConsentAt, defaultConsentAt],
          },
        ]);
        const optInCursor = collector.cursor();
        const optInTrafficCursor = collector.trafficCursor();
        await page.reload();
        await page.waitForLoadState('domcontentloaded');
        await page.waitForSelector('[data-testid="files-button"]', { timeout: 30_000 });
        const consentRequest = page
          .locator('[data-testid="toast-info"]')
          .filter({ hasText: 'Nothing is shared unless you allow it' });
        await expect(consentRequest).toBeVisible({ timeout: 15_000 });
        await expect(consentRequest.getByRole('button', { name: "Don't share" })).toBeVisible();
        await expect(consentRequest.getByRole('button', { name: 'Privacy details' })).toBeVisible();
        await page.getByTestId('ai-tools-button').click();
        await collector.waitForTrafficQuiet({ quietMs: 2_000, timeoutMs: 30_000 });
        expect(collector.trafficSince(optInTrafficCursor)).toEqual([]);

        await openSettings(page);
        await page.getByTestId('settings-nav-about').click();
        await expect(analyticsSwitch).toHaveAttribute('aria-checked', 'false');
        await consentRequest.getByRole('button', { name: 'Share', exact: true }).click();
        await expect(analyticsSwitch).toHaveAttribute('aria-checked', 'true');
        await collector.waitForEvent('app_session_started', {
          after: optInCursor,
          timeoutMs: 20_000,
        });
        await expect
          .poll(() => readSettings(page))
          .toMatchObject({
            analytics_consent: 'true',
            analytics_consent_version: '3',
            analytics_consent_basis: 'explicit',
          });
        const restoredIdentityCursor = collector.cursor();
        await page.evaluate((accountId) => {
          (
            window as unknown as {
              __test: {
                setAuthState(state: {
                  status: 'signed-in';
                  session: {
                    accountId: string;
                    desktopSessionId: string;
                    channel: string;
                    accessTokenExpiresAt: string;
                  };
                }): void;
              };
            }
          ).__test.setAuthState({
            status: 'signed-in',
            session: {
              accountId,
              desktopSessionId: 'e2e2001-e2e-session',
              channel: 'test',
              accessTokenExpiresAt: new Date(Date.now() + 60_000).toISOString(),
            },
          });
        }, ACCOUNT_ID);
        await collector.waitForEvent(
          (event: { event?: string; properties?: Record<string, unknown> }) =>
            event.event === '$identify' && event.properties?.distinct_id === ACCOUNT_ID,
          { after: restoredIdentityCursor, timeoutMs: 15_000 }
        );

        const nativeCursor = collector.cursor();
        const [, rendererPid] = await Promise.all([
          page.waitForEvent('crash'),
          app.evaluate(({ BrowserWindow }, windowId) => {
            const owner = BrowserWindow.fromId(windowId);
            if (!owner || owner.isDestroyed()) throw new Error('Owned window is unavailable');
            const pid = owner.webContents.getOSProcessId();
            if (!Number.isSafeInteger(pid) || pid <= 0)
              throw new Error('Owned renderer process is unavailable');
            process.kill(pid, 'SIGKILL');
            return pid;
          }, ownedWindowId),
        ]);
        const nativeEvent = await collector.waitForEvent('desktop_main_error_captured', {
          after: nativeCursor,
          timeoutMs: 15_000,
        });
        expect(nativeEvent.distinct_id ?? nativeEvent.properties?.distinct_id).toBe(ACCOUNT_ID);
        expect(nativeEvent.properties).toMatchObject({
          pseudonymous_install_id: sharedInstallId,
          telemetry_canary_id: CANARY_ID,
          telemetry_actor: 'canary',
        });
        expect(nativeEvent.properties).toMatchObject({
          feature_area: 'reliability',
          fatal: true,
          handled: false,
        });
        expect(['killed', 'crashed']).toContain(nativeEvent.properties?.error_class);
        const mainVersion = await withElectronMainContextRetry(() =>
          app.evaluate(({ app }) => app.getVersion())
        );
        expect(app.process().signalCode).toBeNull();
        expect(app.process().exitCode).toBeNull();
        expect(
          collector.findLeaks([
            forbiddenInput,
            forbiddenFileName,
            forbiddenFilePath,
            forbiddenSequence,
            forbiddenAnnotationName,
            forbiddenAnonymousAnnotationName,
          ])
        ).toEqual([]);
        await testInfo.attach('native-renderer-crash-telemetry', {
          body: Buffer.from(
            JSON.stringify({ rendererPid, mainPid: app.process().pid, mainVersion, nativeEvent })
          ),
          contentType: 'application/json',
        });
      } catch (error) {
        privacyRuntime.primary ??= { error };
        try {
          await testInfo.attach('privacy-control-boundaries', {
            body: Buffer.from(
              JSON.stringify({
                events: collector
                  .eventsSince(startupCursor)
                  .filter((event) => event.event !== '$snapshot'),
                requests: collector
                  .requestsSince(startupCursor)
                  .map(({ index, responseStatus, decodeError, events }) => ({
                    index,
                    responseStatus,
                    decodeError,
                    eventNames: events.map(({ value }) => value.event),
                  })),
                gitStatus: workspace.git('status --porcelain'),
                gitCommits: workspace.git('log -3 --format=%h:%s'),
                annotationReachedFile: readFileSync(forbiddenFilePath, 'utf8').includes(
                  forbiddenAnonymousAnnotationName
                ),
              })
            ),
            contentType: 'application/json',
          });
        } catch (_error) {
          void _error;
        }
        throw error;
      } finally {
        if (toolboxObservation) await toolboxObservation;
      }
    });
  }
});

test.describe('native sequence query observation', () => {
  test.use({ consentRegime: 'opt_out' });

  test('real-Electron sequence query generations preserve joins and stop on revocation', async ({
    workspace,
    electronApp: app,
    privacyRuntime,
  }, testInfo) => {
    test.setTimeout(60_000);
    const { collector, startupCursor } = privacyRuntime;
    try {
      const page = await app.firstWindow();
      await page.waitForSelector('[data-testid="files-button"]', { timeout: 30_000 });
      await page.waitForFunction(
        () =>
          typeof (
            window as unknown as {
              __test?: { mountFolderInPlace?: unknown };
            }
          ).__test?.mountFolderInPlace === 'function'
      );
      await page.evaluate(async (root) => {
        await (
          window as unknown as {
            __test: { mountFolderInPlace(root: string): Promise<void> };
          }
        ).__test.mountFolderInPlace(root);
      }, workspace.dir);
      await waitForWorkspaceReconcileIdle(page, workspace.dir);
      await page.getByTestId('files-button').click();
      if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true')
        await page.getByTestId('files-button').click();
      const root = page.locator(`[data-workspace-root-path=${JSON.stringify(workspace.dir)}]`);
      const rootRow = root.getByRole('treeitem').first();
      await expect(rootRow).toBeVisible();
      if ((await rootRow.getAttribute('aria-expanded')) !== 'true') await rootRow.click();
      const file = fileTreeItemByName(page, PRIVATE_FILE_NAME);
      await dblclickOpenableFileTreeRow(file);
      const viewer = page.getByTestId('sequence-viewer-container');
      await expect(viewer).toBeVisible();
      const session = await collector.waitForEvent('app_session_started', {
        after: startupCursor,
        timeoutMs: 15_000,
      });
      const installId = session.properties?.pseudonymous_install_id;
      expect(installId).toMatch(/^[0-9a-f-]{36}$/);
      await viewer.click({ position: { x: 24, y: 24 } });
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f');
      const search = page.getByRole('search', { name: 'Find in sequence' });
      const input = search.getByLabel('Search pattern');
      const rows = page.getByTestId('findbar-shell').getByTestId('findbar-aa-result-row');
      await expect(input).toBeVisible();
      const cursor = collector.cursor();
      await input.evaluate((element: HTMLInputElement) => {
        const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
        if (!setValue) throw new Error('Native input value setter is unavailable');
        for (const query of ['ATGCGT', 'CCCCCC']) {
          setValue.call(element, query);
          element.dispatchEvent(new Event('input', { bubbles: true }));
        }
      });
      await collector.waitForEvent(
        (event) =>
          event.event === 'sequence_search_observed' &&
          event.properties?.action_phase === 'result' &&
          event.properties?.sequence_search_result === 'empty',
        { after: cursor, timeoutMs: 15_000 }
      );
      await expect(rows).toHaveCount(0);
      await input.fill('ATGCGT');
      await expect(rows).toHaveCount(2);
      await collector.waitForEvent(
        (event) =>
          event.event === 'sequence_search_observed' &&
          event.properties?.action_phase === 'result' &&
          event.properties?.sequence_search_result === 'matches',
        { after: cursor, timeoutMs: 15_000 }
      );
      await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 10_000 });
      const events = collector
        .eventsSince(cursor)
        .filter((event) => event.event === 'sequence_search_observed');
      expect(events).toHaveLength(6);
      const properties = events.map((event) => event.properties ?? {});
      expect(properties.map((value) => value.action_phase)).toEqual([
        'start',
        'cancel',
        'start',
        'result',
        'start',
        'result',
      ]);
      expect(properties.map((value) => value.sequence_search_result)).toEqual([
        'pending',
        'superseded',
        'pending',
        'empty',
        'pending',
        'matches',
      ]);
      for (const value of properties) {
        expect(value).toMatchObject({
          feature_area: 'scientific_workflow',
          workflow: 'search',
          workflow_action: 'search',
          sequence_search_source: 'in_memory',
          sequence_search_mode: 'nucleotide',
          sequence_search_topology: 'linear',
          sequence_search_query_length_bucket: '2_10',
          sequence_search_sequence_length_bucket: '11_100',
          pseudonymous_install_id: installId,
          telemetry_canary_id: CANARY_ID,
          telemetry_actor: 'canary',
        });
        expect(value.action_id).toMatch(/^[0-9a-f-]{36}$/);
        expect(
          Object.keys(value)
            .filter((key) => key.startsWith('sequence_search_'))
            .sort()
        ).toEqual([
          'sequence_search_match_count_bucket',
          'sequence_search_mode',
          'sequence_search_query_length_bucket',
          'sequence_search_result',
          'sequence_search_sequence_length_bucket',
          'sequence_search_source',
          'sequence_search_topology',
        ]);
        for (const key of [
          'query',
          'sequence',
          'queryLength',
          'sequenceLength',
          'result_count',
          'start',
          'end',
          'path',
          'filename',
          'value_delivered',
          'usable_result',
        ])
          expect(value).not.toHaveProperty(key);
      }
      const actionIds = new Set<unknown>();
      const effectIds = new Set<unknown>();
      for (const [startIndex, terminalIndex] of [
        [0, 1],
        [2, 3],
        [4, 5],
      ]) {
        const start = properties[startIndex];
        const terminal = properties[terminalIndex];
        if (!start || !terminal) throw new Error('Native query generation pair is missing');
        expect(terminal.action_id).toBe(start.action_id);
        expect(terminal.effect_id).toMatch(/^[0-9a-f-]{36}$/);
        expect(terminal.effect_id).not.toBe(start.action_id);
        expect(start).not.toHaveProperty('effect_id');
        expect(terminal.duration_ms).toEqual(expect.any(Number));
        expect(terminal.duration_ms).toBeGreaterThanOrEqual(0);
        actionIds.add(start.action_id);
        effectIds.add(terminal.effect_id);
      }
      expect(actionIds.size).toBe(3);
      expect(effectIds.size).toBe(3);
      expect(properties[3]).toMatchObject({ sequence_search_match_count_bucket: '0' });
      expect(properties[5]).toMatchObject({ sequence_search_match_count_bucket: '2_10' });
      expect(JSON.stringify(events)).not.toContain('ATGCGT');
      expect(JSON.stringify(events)).not.toContain('CCCCCC');
      await input.press('Escape');
      await expect(search).toBeHidden();
      await openSettings(page);
      await page.getByTestId('settings-nav-about').click();
      const control = page.getByTestId('settings-section-privacy').getByRole('switch', {
        name: 'Share usage analytics and crash reports',
      });
      await expect(control).toHaveAttribute('aria-checked', 'true');
      await control.click();
      await expect(control).toHaveAttribute('aria-checked', 'false');
      await expect.poll(() => readSettings(page)).toMatchObject({ analytics_consent: 'false' });
      await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 10_000 });
      const revokedCursor = collector.trafficCursor();
      await page.getByTestId('files-button').click();
      await file.dblclick();
      await viewer.click({ position: { x: 24, y: 24 } });
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f');
      await input.fill('ATGCGT');
      await expect(rows).toHaveCount(2);
      await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 10_000 });
      const revokedTraffic = collector.trafficSince(revokedCursor);
      await testInfo.attach('native-sequence-query-revocation-boundary', {
        body: Buffer.from(
          JSON.stringify({
            events,
            requestsAfterRevocation: revokedTraffic.map(({ path, category }) => ({
              path,
              category,
            })),
            replacementBoundary: 'two input events in one renderer task; SDK clocks untouched',
          })
        ),
        contentType: 'application/json',
      });
      expect(revokedTraffic).toHaveLength(0);
      expect(
        collector.findLeaks([PRIVATE_FILE_NAME, PRIVATE_SEQUENCE, 'ATGCGT', 'CCCCCC'])
      ).toEqual([]);
      const runtime = await withElectronMainContextRetry(() =>
        app.evaluate(({ app }) => ({
          version: app.getVersion(),
          mainPid: process.pid,
        }))
      );
      await testInfo.attach('native-sequence-query-generations', {
        body: Buffer.from(JSON.stringify({ runtime, events, generations: 3, revokedTraffic: 0 })),
        contentType: 'application/json',
      });
    } catch (error) {
      privacyRuntime.primary ??= { error };
      throw error;
    }
  });
});

test.describe('native Find target presentation', () => {
  test.use({ consentRegime: 'opt_out' });

  test('real-Electron Find target presentation joins distinct same-target navigation to its query', async ({
    workspace,
    electronApp: app,
    privacyRuntime,
  }, testInfo) => {
    test.setTimeout(60_000);
    const { collector, startupCursor } = privacyRuntime;
    try {
      const page = await app.firstWindow();
      await page.waitForSelector('[data-testid="files-button"]', { timeout: 30_000 });
      await page.waitForFunction(
        () =>
          typeof (window as unknown as { __test?: { mountFolderInPlace?: unknown } }).__test
            ?.mountFolderInPlace === 'function'
      );
      await page.evaluate(async (root) => {
        await (
          window as unknown as { __test: { mountFolderInPlace(root: string): Promise<void> } }
        ).__test.mountFolderInPlace(root);
      }, workspace.dir);
      await waitForWorkspaceReconcileIdle(page, workspace.dir);
      await page.getByTestId('files-button').click();
      if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true')
        await page.getByTestId('files-button').click();
      const root = page.locator(`[data-workspace-root-path=${JSON.stringify(workspace.dir)}]`);
      const rootRow = root.getByRole('treeitem').first();
      await expect(rootRow).toBeVisible();
      if ((await rootRow.getAttribute('aria-expanded')) !== 'true') await rootRow.click();
      await dblclickOpenableFileTreeRow(fileTreeItemByName(page, PRIVATE_FILE_NAME));
      await selectNativeOrfSurface(page, 'sequence_canvas');
      const viewer = page.getByTestId('sequence-viewer-container');
      await expect(viewer.getByTestId('sequence-canvas-main')).toBeVisible();
      await collector.waitForEvent('app_session_started', { after: startupCursor });
      await viewer.click({ position: { x: 24, y: 24 } });
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f');
      const search = page.getByRole('search', { name: 'Find in sequence' });
      const input = search.getByLabel('Search pattern');
      const rows = page.getByTestId('findbar-shell').getByTestId('findbar-aa-result-row');
      const cursor = collector.cursor();
      const navigation = () =>
        collector
          .eventsSince(cursor)
          .filter((event) => event.event === 'sequence_search_navigation_observed');
      await input.fill('CCCCCC');
      await collector.waitForEvent(
        (event) =>
          event.event === 'sequence_search_observed' &&
          event.properties?.sequence_search_result === 'empty',
        { after: cursor }
      );
      await expect(rows).toHaveCount(0);
      expect(navigation()).toEqual([]);
      await input.fill(PRIVATE_SEQUENCE);
      await expect(rows).toHaveCount(1);
      const query = await collector.waitForEvent(
        (event) =>
          event.event === 'sequence_search_observed' &&
          event.properties?.sequence_search_result === 'matches',
        { after: cursor }
      );
      const parent = query.properties?.action_id;
      expect(parent).toMatch(/^[0-9a-f-]{36}$/);
      const actions = [
        async () => undefined,
        async () => search.getByRole('button', { name: 'Next match', exact: true }).click(),
        async () => search.getByRole('button', { name: 'Previous match', exact: true }).click(),
        async () => rows.first().click(),
      ];
      for (const [index, action] of actions.entries()) {
        await action();
        await expect
          .poll(
            () => navigation().filter((event) => event.properties?.action_phase === 'result').length
          )
          .toBe(index + 1);
      }
      await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 10_000 });
      const events = navigation();
      expect(events).toHaveLength(8);
      const ids = new Set<unknown>();
      for (let index = 0; index < events.length; index += 2) {
        const startEvent = events[index];
        const terminalEvent = events[index + 1];
        if (!startEvent || !terminalEvent) throw new Error('Native navigation pair is missing');
        const start = startEvent.properties ?? {};
        const terminal = terminalEvent.properties ?? {};
        expect(start).toMatchObject({
          action_phase: 'start',
          parent_action_id: parent,
          sequence_search_navigation_result: 'pending',
        });
        expect(terminal).toMatchObject({
          action_phase: 'result',
          action_id: start.action_id,
          parent_action_id: parent,
          workflow_action: 'view',
          workflow_status: 'viewed',
          sequence_search_navigation_result: 'presented',
          sequence_search_navigation_surface: 'sequence_canvas',
        });
        expect(start.action_id).toMatch(/^[0-9a-f-]{36}$/);
        expect(start.action_id).not.toBe(parent);
        ids.add(start.action_id);
        for (const properties of [start, terminal]) {
          expect(
            Object.keys(properties)
              .filter((key) => key.startsWith('sequence_search_'))
              .sort()
          ).toEqual(['sequence_search_navigation_result', 'sequence_search_navigation_surface']);
          for (const key of [
            'query',
            'sequence',
            'position',
            'start',
            'end',
            'result_count',
            'path',
            'filename',
            'usable_result',
            'value_delivered',
          ])
            expect(properties).not.toHaveProperty(key);
        }
      }
      expect(ids.size).toBe(4);
      expect(
        collector
          .eventsSince(cursor)
          .filter(
            (event) =>
              event.event === 'meaningful_activity_completed' &&
              ids.has(event.properties?.action_id)
          )
      ).toEqual([]);
      expect(
        collector.findLeaks([PRIVATE_FILE_NAME, PRIVATE_SEQUENCE, 'CCCCCC'], { after: cursor })
      ).toEqual([]);
      await testInfo.attach('native-find-target-presentation', {
        body: Buffer.from(
          JSON.stringify({
            query,
            navigation: events,
            distinctNavigationOwners: ids.size,
            canvasVisible: true,
          })
        ),
        contentType: 'application/json',
      });
      await testInfo.attach('native-find-target-visible-canvas', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
    } catch (error) {
      privacyRuntime.primary ??= { error };
      throw error;
    }
  });
});

test.describe('native Tracks Find target presentation', () => {
  test.use({ consentRegime: 'opt_out' });

  test('real-Electron Tracks Find target presentation joins distinct same-target navigation to its query', async ({
    workspace,
    electronApp: app,
    privacyRuntime,
  }, testInfo) => {
    test.setTimeout(60_000);
    const { collector, startupCursor } = privacyRuntime;
    try {
      const page = await app.firstWindow();
      await page.waitForSelector('[data-testid="files-button"]', { timeout: 30_000 });
      await page.waitForFunction(
        () =>
          typeof (window as unknown as { __test?: { mountFolderInPlace?: unknown } }).__test
            ?.mountFolderInPlace === 'function'
      );
      await page.evaluate(async (root) => {
        await (
          window as unknown as { __test: { mountFolderInPlace(root: string): Promise<void> } }
        ).__test.mountFolderInPlace(root);
      }, workspace.dir);
      const assembly = await injectReadyAssembly(page, 'realAssemblyGibsonPcrPcr', workspace.dir);
      const design = await page.evaluate((id): SequenceDesign => {
        const bridge = window as unknown as {
          __test: { getDesignStore(): { designs: Record<string, SequenceDesign> } };
        };
        const current = bridge.__test.getDesignStore().designs[id];
        if (!current) throw new Error('Owned native Tracks Find assembly is unavailable');
        return current;
      }, assembly.id);
      const PRIVATE_FILE_NAME = `realAssemblyGibsonPcrPcr-${assembly.id}.wpdesign.json`;
      const PRIVATE_SEQUENCE = getComposedSequenceForDesign(design);
      const EMPTY_QUERY = 'C'.repeat(30);
      await selectNativeOrfSurface(page, 'sequence_tracks');
      const viewer = page.getByTestId('sequence-viewer-container');
      await expect(viewer.getByTestId('sequence-viewer-1d')).toBeVisible();
      await expect(viewer).toHaveAttribute('data-sequence-view-mode', 'tracks');
      await collector.waitForEvent('app_session_started', { after: startupCursor });
      const tracksPointer = viewer.getByTestId('sequence-viewer-1d-pointer');
      await tracksPointer.focus();
      await expect(tracksPointer).toBeFocused();
      await expect(viewer).toHaveAttribute('data-sequence-view-mode', 'tracks');
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f');
      await expect(viewer).toHaveAttribute('data-sequence-view-mode', 'tracks');
      const search = page.getByRole('search', { name: 'Find in sequence' });
      const input = search.getByLabel('Search pattern');
      const rows = page.getByTestId('findbar-shell').getByTestId('findbar-aa-result-row');
      const cursor = collector.cursor();
      const navigation = () =>
        collector
          .eventsSince(cursor)
          .filter((event) => event.event === 'sequence_search_navigation_observed');
      await input.fill(EMPTY_QUERY);
      await collector.waitForEvent(
        (event) =>
          event.event === 'sequence_search_observed' &&
          event.properties?.sequence_search_result === 'empty',
        { after: cursor }
      );
      await expect(rows).toHaveCount(0);
      expect(navigation()).toEqual([]);
      await input.fill(PRIVATE_SEQUENCE);
      await expect(rows).toHaveCount(1);
      const query = await collector.waitForEvent(
        (event) =>
          event.event === 'sequence_search_observed' &&
          event.properties?.sequence_search_result === 'matches',
        { after: cursor }
      );
      const parent = query.properties?.action_id;
      expect(parent).toMatch(/^[0-9a-f-]{36}$/);
      const actions = [
        async () => undefined,
        async () => search.getByRole('button', { name: 'Next match', exact: true }).click(),
        async () => search.getByRole('button', { name: 'Previous match', exact: true }).click(),
        async () => rows.first().click(),
      ];
      for (const [index, action] of actions.entries()) {
        await action();
        await expect
          .poll(
            () => navigation().filter((event) => event.properties?.action_phase === 'result').length
          )
          .toBe(index + 1);
      }
      await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 10_000 });
      const events = navigation();
      expect(events).toHaveLength(8);
      const ids = new Set<unknown>();
      for (let index = 0; index < events.length; index += 2) {
        const startEvent = events[index];
        const terminalEvent = events[index + 1];
        if (!startEvent || !terminalEvent) throw new Error('Native navigation pair is missing');
        const start = startEvent.properties ?? {};
        const terminal = terminalEvent.properties ?? {};
        expect(start).toMatchObject({
          action_phase: 'start',
          parent_action_id: parent,
          sequence_search_navigation_result: 'pending',
        });
        expect(terminal).toMatchObject({
          action_phase: 'result',
          action_id: start.action_id,
          parent_action_id: parent,
          workflow_action: 'view',
          workflow_status: 'viewed',
          sequence_search_navigation_result: 'presented',
          sequence_search_navigation_surface: 'sequence_tracks',
        });
        expect(start.action_id).toMatch(/^[0-9a-f-]{36}$/);
        expect(start.action_id).not.toBe(parent);
        ids.add(start.action_id);
        for (const properties of [start, terminal]) {
          expect(
            Object.keys(properties)
              .filter((key) => key.startsWith('sequence_search_'))
              .sort()
          ).toEqual(['sequence_search_navigation_result', 'sequence_search_navigation_surface']);
          for (const key of [
            'query',
            'sequence',
            'position',
            'start',
            'end',
            'result_count',
            'path',
            'filename',
            'usable_result',
            'value_delivered',
          ])
            expect(properties).not.toHaveProperty(key);
        }
      }
      expect(ids.size).toBe(4);
      expect(
        collector
          .eventsSince(cursor)
          .filter(
            (event) =>
              event.event === 'meaningful_activity_completed' &&
              ids.has(event.properties?.action_id)
          )
      ).toEqual([]);
      expect(
        collector.findLeaks([PRIVATE_FILE_NAME, PRIVATE_SEQUENCE, EMPTY_QUERY, assembly.name], {
          after: cursor,
        })
      ).toEqual([]);
      await testInfo.attach('native-tracks-find-target-presentation', {
        body: Buffer.from(
          JSON.stringify({
            query,
            navigation: events,
            distinctNavigationOwners: ids.size,
            tracksVisible: true,
          })
        ),
        contentType: 'application/json',
      });
      await testInfo.attach('native-tracks-find-target-visible-canvas', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
    } catch (error) {
      privacyRuntime.primary ??= { error };
      throw error;
    }
  });
});

test.describe('native ORF detection observation', () => {
  test.use({ consentRegime: 'opt_out' });

  test('real-Electron ORF detection joins actual worker and cached reuse while revocation stops telemetry', async ({
    workspace,
    electronApp: app,
    privacyRuntime,
  }, testInfo) => {
    const { collector, startupCursor } = privacyRuntime;
    const fileName = 'native-orf-observation.gb';
    const sequence = 'atg'.repeat(40) + 'taa';
    const sourcePath = join(workspace.dir, fileName);
    writeFileSync(
      sourcePath,
      [
        'LOCUS       native-orf-observation 123 bp    DNA     linear   SYN 30-OCT-2026',
        'FEATURES             Location/Qualifiers',
        'ORIGIN',
        `        1 ${sequence}`,
        '//',
        '',
      ].join('\n'),
      { flag: 'wx' }
    );
    const sourceBefore = readFileSync(sourcePath);
    const page = await app.firstWindow();
    type OrfObservationCustody = {
      worker: typeof Worker;
      restore: () => void;
    };
    try {
      await page.waitForSelector('[data-testid="files-button"]', { timeout: 30_000 });
      await page.waitForFunction(
        () =>
          typeof (window as unknown as { __test?: { mountFolderInPlace?: unknown } }).__test
            ?.mountFolderInPlace === 'function'
      );
      await page.evaluate(() => {
        const target = window as typeof window & {
          __webglExposeForTests?: boolean;
          __orfDetectorEvents?: Array<Record<string, unknown>>;
          __orfObservationCustody?: OrfObservationCustody;
        };
        if (target.__orfObservationCustody) throw new Error('ORF diagnostic custody is occupied');
        const expose = target.__webglExposeForTests;
        const events = target.__orfDetectorEvents;
        target.__orfObservationCustody = {
          worker: window.Worker,
          restore: () => {
            target.__webglExposeForTests = expose;
            target.__orfDetectorEvents = events;
          },
        };
        target.__webglExposeForTests = true;
        target.__orfDetectorEvents = [];
        localStorage.setItem('waypoint-orf-visible', 'false');
        localStorage.setItem('waypoint-orf-min-length', '100');
      });
      await page.evaluate(async (root) => {
        await (
          window as unknown as {
            __test: { mountFolderInPlace(root: string): Promise<void> };
          }
        ).__test.mountFolderInPlace(root);
      }, workspace.dir);
      await waitForWorkspaceReconcileIdle(page, workspace.dir);
      await acceptUsageAnalyticsInSettings(page);
      await page.getByTestId('files-button').click();
      if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true')
        await page.getByTestId('files-button').click();
      const root = page.locator(`[data-workspace-root-path=${JSON.stringify(workspace.dir)}]`);
      const rootRow = root.getByRole('treeitem').first();
      await expect(rootRow).toBeVisible();
      if ((await rootRow.getAttribute('aria-expanded')) !== 'true') await rootRow.click();
      const file = fileTreeItemByName(page, fileName);
      await dblclickOpenableFileTreeRow(file);
      await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
      const status = page.getByTestId('orf-detection-status');
      await expect(status).toHaveCount(0);
      await collector.waitForAcceptedEvent('app_session_started', { after: startupCursor });
      const toggle = async () => {
        await page.getByTestId('toolbar-view-gear').click();
        await page.getByTestId('toolbar-toggle-orfs').click();
      };
      const closeControls = () => page.getByTestId('toolbar-view-gear').click();
      const cursor = collector.cursor();
      await toggle();
      await expect(status).toHaveAttribute('data-state', 'ready-results');
      await expect(status).toHaveText('1 open reading frame');
      await collector.waitForAcceptedEvent(
        (event) =>
          event.event === 'sequence_orf_detection_observed' &&
          event.properties?.action_phase === 'result' &&
          event.properties?.orf_detection_source === 'worker',
        { after: cursor }
      );
      await closeControls();
      await toggle();
      await expect(status).toHaveCount(0);
      await closeControls();
      await toggle();
      await expect(status).toHaveAttribute('data-state', 'ready-results');
      await expect(status).toHaveText('1 open reading frame');
      await collector.waitForAcceptedEvent(
        (event) =>
          event.event === 'sequence_orf_detection_observed' &&
          event.properties?.action_phase === 'result' &&
          event.properties?.orf_detection_source === 'cache',
        { after: cursor }
      );
      await closeControls();
      await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 10_000 });
      const events = collector
        .eventsSince(cursor)
        .filter((event) => event.event === 'sequence_orf_detection_observed');
      expect(events).toHaveLength(4);
      const starts = events.filter((event) => event.properties?.action_phase === 'start');
      const results = events.filter((event) => event.properties?.action_phase === 'result');
      expect(starts).toHaveLength(2);
      expect(results).toHaveLength(2);
      expect(new Set(starts.map((event) => event.properties?.action_id)).size).toBe(2);
      for (const source of ['worker', 'cache']) {
        const start = starts.find(
          (event) => event.properties?.orf_detection_source === source
        )?.properties;
        const end = results.find(
          (event) => event.properties?.orf_detection_source === source
        )?.properties;
        expect(start).toBeDefined();
        expect(end).toMatchObject({
          action_id: start?.action_id,
          app_session_id: start?.app_session_id,
          episode_correlation_id: start?.episode_correlation_id,
          workflow: 'content',
          workflow_action: 'compute',
          orf_detection_result: 'results',
          orf_detection_result_count_bucket: '1',
          orf_detection_sequence_length_bucket: '100_plus',
          success: true,
          telemetry_actor: 'canary',
          telemetry_canary_id: CANARY_ID,
          event_version: 1,
        });
        expect(start?.action_id).toMatch(/^[0-9a-f-]{36}$/);
        expect(end?.effect_id).toMatch(/^[0-9a-f-]{36}$/);
        expect(end?.effect_id).not.toBe(start?.action_id);
        expect(end?.duration_ms).toBeGreaterThanOrEqual(0);
      }
      for (const event of events) {
        const properties = event.properties ?? {};
        expect(
          Object.keys(properties)
            .filter((key) => key.startsWith('orf_detection_'))
            .sort()
        ).toEqual([
          'orf_detection_result',
          'orf_detection_result_count_bucket',
          'orf_detection_sequence_length_bucket',
          'orf_detection_source',
        ]);
        for (const key of [
          'sequence',
          'geneticCodeKey',
          'orf',
          'path',
          'filename',
          'result_count',
          'error_message',
          'value_delivered',
          'usable_result',
        ])
          expect(properties).not.toHaveProperty(key);
      }
      const physical = await page.evaluate(() => {
        const target = window as typeof window & {
          __orfDetectorEvents?: Array<Record<string, unknown>>;
          __orfObservationCustody?: OrfObservationCustody;
        };
        const events = target.__orfDetectorEvents ?? [];
        const starts = events.filter((event) => event.event === 'worker-detect-start');
        return {
          nativeWorkerUnmodified: window.Worker === target.__orfObservationCustody?.worker,
          actualWorkerCompleted: starts.some((start) =>
            events.some(
              (event) =>
                event.event === 'done' &&
                event.jobId === start.jobId &&
                event.source === 'worker-packed' &&
                event.count === 1
            )
          ),
          workerRequests: starts.length,
          committedResults: events.filter((event) => event.event === 'commit').length,
        };
      });
      expect(physical).toMatchObject({
        nativeWorkerUnmodified: true,
        actualWorkerCompleted: true,
        workerRequests: 1,
        committedResults: 2,
      });
      await openSettings(page);
      await page.getByTestId('settings-nav-about').click();
      const consent = page
        .getByTestId('settings-section-privacy')
        .getByRole('switch', { name: 'Share usage analytics and crash reports' });
      await expect(consent).toHaveAttribute('aria-checked', 'true');
      await consent.click();
      await expect.poll(() => readSettings(page)).toMatchObject({ analytics_consent: 'false' });
      await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 10_000 });
      const revokedCursor = collector.trafficCursor();
      await page.getByTestId('files-button').click();
      await file.dblclick();
      await expect(status).toHaveAttribute('data-state', 'ready-results');
      await toggle();
      await expect(status).toHaveCount(0);
      await closeControls();
      await toggle();
      await expect(status).toHaveAttribute('data-state', 'ready-results');
      await expect(status).toHaveText('1 open reading frame');
      await closeControls();
      await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 10_000 });
      expect(collector.trafficSince(revokedCursor)).toHaveLength(0);
      expect(
        collector.findLeaks([fileName, sequence, sequence.toUpperCase(), PRIVATE_SEQUENCE])
      ).toEqual([]);
      expect(
        readFileSync((await waitForPackagedSequence(workspace.dir, sourcePath)).product)
      ).toEqual(sourceBefore);
      const runtime = await withElectronMainContextRetry(() =>
        app.evaluate(({ app }) => ({ version: app.getVersion(), mainPid: process.pid }))
      );
      await testInfo.attach('native-orf-detection-observation', {
        body: Buffer.from(
          JSON.stringify({
            runtime,
            events,
            nativeWorkerUnmodified: true,
            actualWorkerCompleted: true,
            cacheReadmissionCompleted: true,
            physicalResultAfterRevocation: true,
            requestsAfterRevocation: 0,
            fileBytesUnchanged: true,
            displayObservationClaimed: false,
          })
        ),
        contentType: 'application/json',
      });
    } catch (error) {
      privacyRuntime.primary ??= { error };
      throw error;
    } finally {
      if (!page.isClosed())
        await page.evaluate(() => {
          const target = window as typeof window & {
            __orfObservationCustody?: OrfObservationCustody;
          };
          target.__orfObservationCustody?.restore();
          delete target.__orfObservationCustody;
        });
    }
  });
});

test.describe('native translation copy observation', () => {
  test.use({ consentRegime: 'opt_out' });

  test('real-Electron translation copy joins physical delivery and stops telemetry after revocation', async ({
    workspace,
    electronApp: app,
    privacyRuntime,
  }, testInfo) => {
    const { collector, startupCursor } = privacyRuntime;
    const expectedTranslation = 'MRTLASMRT*';
    const controlText = 'e2e3366-owned-copy-observation-control';
    const sourcePath = join(workspace.dir, PRIVATE_FILE_NAME);
    const sourceBefore = readFileSync(sourcePath);
    const restoreClipboard = await preserveDigestClipboard([controlText, expectedTranslation]);
    try {
      const page = await app.firstWindow();
      await page.waitForSelector('[data-testid="files-button"]', { timeout: 30_000 });
      await page.waitForFunction(
        () =>
          typeof (
            window as unknown as {
              __test?: { mountFolderInPlace?: unknown };
            }
          ).__test?.mountFolderInPlace === 'function'
      );
      await page.evaluate(async (root) => {
        await (
          window as unknown as {
            __test: { mountFolderInPlace(root: string): Promise<void> };
          }
        ).__test.mountFolderInPlace(root);
      }, workspace.dir);
      await waitForWorkspaceReconcileIdle(page, workspace.dir);
      await acceptUsageAnalyticsInSettings(page);
      await page.getByTestId('files-button').click();
      if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true')
        await page.getByTestId('files-button').click();
      const root = page.locator(`[data-workspace-root-path=${JSON.stringify(workspace.dir)}]`);
      const rootRow = root.getByRole('treeitem').first();
      await expect(rootRow).toBeVisible();
      if ((await rootRow.getAttribute('aria-expanded')) !== 'true') await rootRow.click();
      const file = fileTreeItemByName(page, PRIVATE_FILE_NAME);
      await dblclickOpenableFileTreeRow(file);
      const viewer = page.getByTestId('sequence-viewer-container');
      await expect(viewer).toBeVisible();
      await collector.waitForAcceptedEvent('app_session_started', { after: startupCursor });
      const copyFrame = async () => {
        await viewer.click();
        await page.keyboard.press('ControlOrMeta+a');
        await expect(page.getByTestId('selection-length')).toHaveText('30 bp');
        const canvas = page.getByTestId('sequence-canvas-interactive');
        const copy = page.getByRole('menuitem', { name: 'Copy Translation', exact: true });
        for (const position of [
          { x: 120, y: 50 },
          { x: 300, y: 50 },
          { x: 500, y: 50 },
        ]) {
          await canvas.click({ button: 'right', position, force: true });
          if ((await copy.count()) > 0) break;
          await page.keyboard.press('Escape');
        }
        await copy.click();
        const dialog = page.getByTestId('copy-translation-dialog');
        await expect(dialog).toBeVisible();
        const frame = dialog.getByTestId('translation-frame-forward-1');
        await expect(frame).toContainText(expectedTranslation);
        await frame.click();
        await expect(dialog).toBeHidden();
        await expect
          .poll(() => app.evaluate(({ clipboard }) => clipboard.readText()))
          .toBe(expectedTranslation);
        await restoreClipboard.claimSyntheticText(expectedTranslation);
      };
      const seedControl = async () => {
        await app.evaluate(({ clipboard }, text) => clipboard.writeText(text), controlText);
        await restoreClipboard.claimSyntheticText(controlText);
        expect(await app.evaluate(({ clipboard }) => clipboard.readText())).toBe(controlText);
      };
      await seedControl();
      const cursor = collector.cursor();
      await copyFrame();
      await collector.waitForAcceptedEvent(
        (event) =>
          event.event === 'sequence_translation_copy_observed' &&
          event.properties?.action_phase === 'result',
        { after: cursor }
      );
      await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 10_000 });
      const events = collector
        .eventsSince(cursor)
        .filter((event) => event.event === 'sequence_translation_copy_observed');
      expect(events).toHaveLength(2);
      const [start, end] = events.map((event) => event.properties ?? {});
      expect(start).toMatchObject({ action_phase: 'start', translation_copy_result: 'pending' });
      expect(end).toMatchObject({
        action_phase: 'result',
        translation_copy_result: 'delivered',
        action_id: start.action_id,
        app_session_id: start.app_session_id,
        episode_correlation_id: start.episode_correlation_id,
      });
      expect(start.action_id).toMatch(/^[0-9a-f-]{36}$/);
      expect(end.effect_id).toMatch(/^[0-9a-f-]{36}$/);
      expect(end.effect_id).not.toBe(start.action_id);
      expect(end.duration_ms).toBeGreaterThanOrEqual(0);
      for (const properties of [start, end]) {
        expect(properties).toMatchObject({
          workflow: 'content',
          workflow_action: 'copy',
          translation_copy_strand: 'forward',
          translation_copy_frame: '1',
          translation_copy_code: 'standard',
          translation_copy_length_bucket: '6_20',
          telemetry_actor: 'canary',
          telemetry_canary_id: CANARY_ID,
          event_version: 1,
        });
        expect(
          Object.keys(properties)
            .filter((key) => key.startsWith('translation_copy_'))
            .sort()
        ).toEqual([
          'translation_copy_code',
          'translation_copy_frame',
          'translation_copy_length_bucket',
          'translation_copy_result',
          'translation_copy_strand',
        ]);
        for (const key of [
          'translation',
          'sequence',
          'path',
          'filename',
          'length',
          'codonCount',
          'error_message',
          'value_delivered',
          'usable_result',
        ])
          expect(properties).not.toHaveProperty(key);
      }
      await openSettings(page);
      await page.getByTestId('settings-nav-about').click();
      const consent = page
        .getByTestId('settings-section-privacy')
        .getByRole('switch', { name: 'Share usage analytics and crash reports' });
      await expect(consent).toHaveAttribute('aria-checked', 'true');
      await consent.click();
      await expect.poll(() => readSettings(page)).toMatchObject({ analytics_consent: 'false' });
      await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 10_000 });
      const revokedCursor = collector.trafficCursor();
      await page.getByTestId('files-button').click();
      await file.dblclick();
      await seedControl();
      await copyFrame();
      await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 10_000 });
      expect(collector.trafficSince(revokedCursor)).toHaveLength(0);
      expect(
        collector.findLeaks([PRIVATE_FILE_NAME, PRIVATE_SEQUENCE, expectedTranslation])
      ).toEqual([]);
      expect(
        readFileSync((await waitForPackagedSequence(workspace.dir, sourcePath)).product)
      ).toEqual(sourceBefore);
      const runtime = await withElectronMainContextRetry(() =>
        app.evaluate(({ app }) => ({ version: app.getVersion(), mainPid: process.pid }))
      );
      await testInfo.attach('native-translation-copy-observation', {
        body: Buffer.from(
          JSON.stringify({
            runtime,
            events,
            physicalReadbackMatched: true,
            distinctOwnedControlReplaced: true,
            productionClipboardUnmodified: true,
            physicalCopyAfterRevocation: true,
            requestsAfterRevocation: 0,
            fileBytesUnchanged: true,
          })
        ),
        contentType: 'application/json',
      });
    } catch (error) {
      privacyRuntime.primary ??= { error };
      throw error;
    } finally {
      await restoreClipboard();
    }
  });
});

const it = test.extend({ consentRegime: 'opt_out' });

it('F27 actual credential component excludes nonfunctional reveal from authored SDK and replay', async ({
  electronApp: app,
  privacyRuntime,
  relaunchElectron,
}, testInfo) => {
  test.setTimeout(300_000);
  const { collector, startupCursor } = privacyRuntime;
  const labelSentinel = 'F27_NONFUNCTIONAL_DISPLAY_GRANT';
  const keyboardSentinel = 'F27_NONFUNCTIONAL_PRIVATE_KEY_EVENT';
  let attemptedGrantRequests = 0;
  try {
    let page = await app.firstWindow();
    const blockManagementRequests = () =>
      page.route('**/agent-grants**', async (route) => {
        attemptedGrantRequests += 1;
        await route.abort('blockedbyclient');
      });
    await blockManagementRequests();
    await page.waitForSelector('[data-testid="files-button"]', { timeout: 30_000 });
    const diagnosticCapability = await page.evaluate(() => {
      const owner = window as unknown as {
        electronAPI: {
          runtime: {
            getProfile(): {
              kind: string;
              isElectron: boolean;
              isE2e: boolean;
              scenarioMutationAllowed: boolean;
            };
          };
        };
        __test: { analyticsPreidentity(): unknown; getAuthState(): { status: string } };
      };
      const profile = owner.electronAPI.runtime.getProfile();
      return {
        kind: profile.kind,
        isElectron: profile.isElectron,
        isE2e: profile.isE2e,
        scenarioMutationAllowed: profile.scenarioMutationAllowed,
        preidentityDiagnosticsAvailable: owner.__test.analyticsPreidentity() !== null,
        authClass: owner.__test.getAuthState().status,
      };
    });
    await testInfo.attach('F27-native-privacy-diagnostic-capability.json', {
      body: JSON.stringify(diagnosticCapability, null, 2),
      contentType: 'application/json',
    });
    await acceptUsageAnalyticsInSettings(page);
    await page.evaluate(async () => {
      const fixture = { writes: [] as string[] };
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (value: string) => {
            fixture.writes.push(value);
          },
        },
      });
      (window as unknown as { __f27ClipboardFixture: typeof fixture }).__f27ClipboardFixture =
        fixture;
    });
    await openSettings(page);
    await page.getByTestId('settings-nav-ai').click();
    const grants = page.getByTestId('agent-integrations-section-grants');
    await expect(grants.getByText('Dev sample data', { exact: true })).toBeVisible();
    await expect(grants).toHaveAttribute('data-analytics-block', 'true');
    await expect(grants).toHaveClass(/ph-no-capture/);
    await grants.getByTestId('agent-grant-script-options').click();
    await grants.getByRole('button', { name: 'Create script key', exact: true }).click();
    await grants.getByLabel('Script key name').fill(labelSentinel);
    await grants.getByRole('button', { name: 'Create', exact: true }).click();
    const key = grants.getByTestId('agent-grant-created-key');
    await expect(key).toBeVisible();
    const nonfunctionalSentinel = (await key.textContent())?.trim();
    expect(nonfunctionalSentinel).toMatch(/^dna_mock_[A-Za-z0-9]+$/);
    if (!nonfunctionalSentinel?.startsWith('dna_mock_')) {
      throw new Error('Expected the nonfunctional display-only grant seam');
    }
    expect(attemptedGrantRequests).toBe(0);

    const isPublicSdkControl = (event: CapturedPostHogEvent): boolean => {
      const elements = event.properties?.$elements;
      if (event.event !== '$autocapture' || !Array.isArray(elements)) return false;
      const projected =
        event.properties?.action === 'accept' &&
        event.properties?.surface === 'static_page' &&
        elements.some((element: unknown) =>
          Boolean(
            element &&
            typeof element === 'object' &&
            (element as Record<string, unknown>).tag_name === 'button'
          )
        );
      const elementAttributes = elements.some((element: unknown) => {
        if (!element || typeof element !== 'object') return false;
        const value = element as Record<string, unknown>;
        return value.action === 'accept' && value.surface === 'static_page';
      });
      return projected || elementAttributes;
    };

    let replayBarrierSequence = 0;
    const publicBarrier = async (phase: string, privateCursor?: number): Promise<void> => {
      const cursor = collector.cursor();
      const publicText = `F27_PUBLIC_REPLAY_BARRIER_${phase}`;
      const replayValue = String(27000000 + ++replayBarrierSequence);
      await page.evaluate(
        ({ text, replayValue }) => {
          document.getElementById('f27-public-control')?.remove();
          const button = document.createElement('button');
          button.id = 'f27-public-control';
          button.dataset.testid = 'f27-public-control';
          button.setAttribute('data-ph-capture-attribute-action', 'accept');
          button.setAttribute('data-ph-capture-attribute-surface', 'static_page');
          button.textContent = text;
          button.setAttribute('aria-valuenow', replayValue);
          Object.assign(button.style, {
            position: 'fixed',
            top: '1px',
            left: '1px',
            zIndex: '2147483647',
          });
          document.body.appendChild(button);
        },
        { text: publicText, replayValue }
      );
      await page.getByTestId('f27-public-control').click();
      const authored = await collector.waitForAcceptedEvent(
        (event) =>
          event.event === 'interaction_observed' &&
          event.properties?.target_test_id === 'f27-public-control',
        { after: cursor, timeoutMs: 15_000 }
      );
      expect(authored.properties).not.toHaveProperty('target_text');
      expect(authored.properties).not.toHaveProperty('target_label');
      await collector
        .waitForAcceptedEvent(isPublicSdkControl, { after: cursor, timeoutMs: 15_000 })
        .catch(async (error) => {
          const events = collector.eventsSince(cursor);
          const publicShapes = events
            .filter((event) => event.event === '$autocapture')
            .map((event) => {
              const elements = event.properties?.$elements;
              return {
                actionIsAccept: event.properties?.action === 'accept',
                surfaceIsStaticPage: event.properties?.surface === 'static_page',
                elements: Array.isArray(elements)
                  ? elements.map((element) => {
                      const value =
                        element && typeof element === 'object'
                          ? (element as Record<string, unknown>)
                          : {};
                      return {
                        isButton: value.tag_name === 'button',
                        actionIsAccept: value.action === 'accept',
                        surfaceIsStaticPage: value.surface === 'static_page',
                      };
                    })
                  : null,
              };
            });
          await testInfo.attach('F27-public-sdk-control-shape.json', {
            body: JSON.stringify(
              {
                requestCount: collector.requestsSince(cursor).length,
                authoredControls: events.filter(
                  (event) =>
                    event.event === 'interaction_observed' &&
                    event.properties?.target_test_id === 'f27-public-control'
                ).length,
                publicShapes,
              },
              null,
              2
            ),
            contentType: 'application/json',
          });
          throw error;
        });
      await expect
        .poll(() => acceptedReplayAttribute(collector, cursor, 'aria-valuenow', replayValue), {
          timeout: 20_000,
          message: 'fresh structural rrweb must cross the installed recorder',
        })
        .toBe(true);
      expect(
        collector.findLeaks([publicText], { after: cursor }),
        'public control text must remain masked'
      ).toEqual([]);
      expect(collector.requestsSince(cursor).every((request) => !request.decodeError)).toBe(true);
      if (privateCursor !== undefined) {
        const phaseEvents = collector.eventsSince(privateCursor);
        expect(
          phaseEvents
            .filter((event) => event.event === 'interaction_observed')
            .every((event) => event.properties?.target_test_id === 'f27-public-control'),
          'private component/ancestor/child raw metadata must not be captured'
        ).toBe(true);
        expect(
          phaseEvents.filter((event) => event.event === '$autocapture').every(isPublicSdkControl),
          'private component autocapture must not cross the SDK batch'
        ).toBe(true);
      }
      expect(
        collector.findLeaks([
          nonfunctionalSentinel,
          labelSentinel,
          keyboardSentinel,
          'Bench script key',
          '/Users/researcher/plasmids',
        ])
      ).toEqual([]);
    };

    await publicBarrier('BEFORE_PRIVATE');
    const privateRoutes = async (): Promise<void> => {
      await key.evaluate((code, keyEvent) => {
        const root = code.closest('[data-testid="agent-integrations-section-grants"]');
        if (!root) throw new Error('Actual credential wrapper is absent');
        const copy = root.querySelector('[aria-label="Copy external access key"]');
        const outer = root.closest('[data-testid="settings-ai-tool-access"]');
        if (!outer || !copy?.querySelector('svg')) {
          throw new Error('Actual credential ancestor/copy-icon route is absent');
        }
        const targets = [
          code,
          code.parentElement,
          root,
          outer,
          copy,
          copy?.querySelector('svg'),
          copy?.querySelector('path'),
        ];
        for (const target of targets) {
          if (!target) continue;
          for (const name of ['click', 'auxclick', 'contextmenu', 'focusin', 'dragstart', 'drop']) {
            target.dispatchEvent(new MouseEvent(name, { bubbles: true, composed: true }));
          }
          target.dispatchEvent(
            new KeyboardEvent('keydown', { bubbles: true, composed: true, key: keyEvent })
          );
        }
        const selection = window.getSelection();
        const range = document.createRange();
        range.selectNodeContents(code);
        selection?.removeAllRanges();
        selection?.addRange(range);
        document.dispatchEvent(new Event('selectionchange'));
        selection?.removeAllRanges();
      }, keyboardSentinel);
      await grants.getByRole('button', { name: 'Copy external access key' }).click();
      expect(
        await page.evaluate((expected) => {
          const fixture = (window as unknown as { __f27ClipboardFixture: { writes: string[] } })
            .__f27ClipboardFixture;
          return fixture.writes.length > 0 && fixture.writes.every((value) => value === expected);
        }, nonfunctionalSentinel)
      ).toBe(true);
      await expect(key).toHaveText(nonfunctionalSentinel);
    };
    const privateCursor = collector.cursor();
    await privateRoutes();
    await publicBarrier('AFTER_PRIVATE', privateCursor);

    const sampleMounted = await collector.waitForAcceptedEvent(
      (event) =>
        event.event === 'project_lifecycle_observed' &&
        event.properties?.project_source === 'sample' &&
        event.properties?.workspace_source === 'automatic_sample' &&
        event.properties?.project_phase === 'mounted',
      { after: startupCursor, timeoutMs: 40_000 }
    );
    expect(sampleMounted.properties?.operation_id).toMatch(/^[0-9a-f-]{36}$/);
    await page.evaluate(async () => {
      const owner = window as unknown as {
        __workspaceStore: { getState(): { folders: { path: string; name: string }[] } };
        __test: { waitForWorkspaceReconcileIdle(root: string): Promise<void> };
      };
      const samples = owner.__workspaceStore
        .getState()
        .folders.filter((folder) => folder.name === 'DNAForge Samples');
      if (samples.length !== 1) throw new Error('F27 requires its one mounted Samples root');
      await owner.__test.waitForWorkspaceReconcileIdle(samples[0].path);
    });
    await collector.waitForAcceptedEvent(
      (event) =>
        event.event === 'project_lifecycle_observed' &&
        event.properties?.operation_id === sampleMounted.properties?.operation_id &&
        event.properties?.project_source === 'sample' &&
        event.properties?.workspace_source === 'automatic_sample' &&
        event.properties?.project_phase === 'indexed',
      { after: startupCursor, timeoutMs: 40_000 }
    );
    await page.evaluate(async () => {
      await (
        window as unknown as { __test: { setAnalyticsConsent(value: boolean): Promise<boolean> } }
      ).__test.setAnalyticsConsent(false);
    });
    await expect.poll(() => readSettings(page)).toMatchObject({ analytics_consent: 'false' });
    await privateRoutes();
    await page.evaluate(async () => {
      await (
        window as unknown as { __test: { setAnalyticsConsent(value: boolean): Promise<boolean> } }
      ).__test.setAnalyticsConsent(true);
    });
    await publicBarrier('AFTER_REENABLE');
    expect(attemptedGrantRequests).toBe(0);
    const clipboardCursor = collector.cursor();
    const copyControl = grants.getByRole('button', { name: 'Copy external access key' });
    const grantRows = grants.locator('[data-testid^="agent-grant-row-"]');
    const initialGrantRows = await grantRows.count();
    const keepSameReveal = async () => {
      await expect(key).toHaveText(nonfunctionalSentinel);
      await expect(grantRows).toHaveCount(initialGrantRows);
      expect(attemptedGrantRequests).toBe(0);
    };
    const controlClipboard = async (mode: 'pending' | 'unsupported' | 'fulfilled') => {
      await page.evaluate((mode) => {
        const fixture: { writes: string[]; finish?: () => void; refuse?: () => void } = {
          writes: [],
        };
        (window as unknown as { __f27E3Clipboard: typeof fixture }).__f27E3Clipboard = fixture;
        Object.defineProperty(navigator, 'clipboard', {
          configurable: true,
          value:
            mode === 'unsupported'
              ? undefined
              : {
                  writeText: (value: string): Promise<void> => {
                    fixture.writes.push(value);
                    if (mode === 'fulfilled') return Promise.resolve();
                    return new Promise<void>((resolve, reject) => {
                      fixture.finish = resolve;
                      fixture.refuse = () =>
                        reject(new Error('F27_NONFUNCTIONAL_CLIPBOARD_REFUSAL'));
                    });
                  },
                },
        });
      }, mode);
    };
    const settleClipboard = async (outcome: 'finish' | 'refuse') => {
      await page.evaluate((outcome) => {
        const fixture = (
          window as unknown as {
            __f27E3Clipboard: { finish?: () => void; refuse?: () => void };
          }
        ).__f27E3Clipboard;
        const settle = fixture[outcome];
        if (!settle) throw new Error('Contained clipboard write is not pending');
        settle();
      }, outcome);
    };

    await controlClipboard('pending');
    await copyControl.click();
    await expect(copyControl).toBeDisabled();
    await expect(copyControl).toHaveAttribute('aria-busy', 'true');
    await expect(copyControl).toHaveAttribute('title', 'Copying key…');
    await expect(grants.getByText('Key copied.', { exact: true })).toHaveCount(0);
    await keepSameReveal();
    await settleClipboard('finish');
    await expect(copyControl).toBeEnabled();
    await expect(copyControl).toHaveAttribute('title', 'Key copied');
    await keepSameReveal();

    await controlClipboard('pending');
    await copyControl.click();
    await expect(copyControl).toBeDisabled();
    await settleClipboard('refuse');
    await expect(grants.getByRole('alert')).toHaveText(/Could not copy the key/);
    await expect(grants).not.toContainText('F27_NONFUNCTIONAL_CLIPBOARD_REFUSAL');
    await expect(copyControl).toBeEnabled();
    await expect(copyControl).toHaveAttribute('title', 'Retry copy');
    await expect(grants.getByText('Key copied.', { exact: true })).toHaveCount(0);
    await keepSameReveal();
    await copyControl.click();
    await expect(copyControl).toBeDisabled();
    await settleClipboard('finish');
    await expect(copyControl).toHaveAttribute('title', 'Key copied');
    expect(
      await page.evaluate((expected) => {
        const writes = (window as unknown as { __f27E3Clipboard: { writes: string[] } })
          .__f27E3Clipboard.writes;
        return writes.length === 2 && writes.every((value) => value === expected);
      }, nonfunctionalSentinel)
    ).toBe(true);
    await keepSameReveal();

    await controlClipboard('unsupported');
    await copyControl.click();
    await expect(grants.getByRole('alert')).toHaveText(/Could not copy the key/);
    await expect(copyControl).toHaveAttribute('title', 'Retry copy');
    await expect(grants.getByText('Key copied.', { exact: true })).toHaveCount(0);
    await keepSameReveal();
    await controlClipboard('fulfilled');
    await copyControl.click();
    await expect(copyControl).toHaveAttribute('title', 'Key copied');
    await keepSameReveal();
    await publicBarrier('AFTER_CLIPBOARD_OUTCOMES', clipboardCursor);
    expect(collector.findLeaks(['F27_NONFUNCTIONAL_CLIPBOARD_REFUSAL'])).toEqual([]);
    await page.getByTestId('f27-public-control').evaluate((control) => control.remove());
    await expect(page.getByTestId('f27-public-control')).toHaveCount(0);
    const heldCursor = collector.cursor();
    const held = await page.evaluate(async () => {
      const windowOwner = window as unknown as {
        __test: {
          getAuthState(): { status: string };
          setAuthState(state: { status: 'signed-out' }): void;
          analyticsPreidentity(): F27PreidentityOwner | null;
        };
        __f27HeldControl?: F27HeldControl;
        __f27ClipboardFixture?: { writes: string[] };
      };
      if (windowOwner.__test.getAuthState().status !== 'signed-out')
        throw new Error('F27 requires its original signed-out synthetic profile');
      const owner = windowOwner.__test.analyticsPreidentity();
      if (!owner) throw new Error('Main-approved preidentity owner unavailable');
      const baseline = owner.read();
      if (!baseline.ready || baseline.pendingCount !== 0)
        throw new Error('F27 requires an empty ready renderer before its hold');
      const clipboard = { writes: [] as string[] };
      windowOwner.__f27ClipboardFixture = clipboard;
      Object.defineProperty(navigator, 'clipboard', {
        configurable: true,
        value: {
          writeText: async (value: string) => {
            clipboard.writes.push(value);
          },
        },
      });
      const armedAt = performance.now();
      owner.armNext();
      windowOwner.__test.setAuthState({ status: 'signed-out' });
      const native = await owner.waitForNativeResult();
      const beforeControl = owner.read();
      const control = document.createElement('button');
      control.dataset.testid = 'f17-preidentity-public-control';
      control.textContent = 'F27_PUBLIC_PREIDENTITY_RETAINED';
      control.setAttribute('data-ph-capture-attribute-action', 'accept');
      control.setAttribute('data-ph-capture-attribute-surface', 'static_page');
      document.body.appendChild(control);
      control.dispatchEvent(new MouseEvent('click', { bubbles: true }));
      const retained = owner.read();
      windowOwner.__f27HeldControl = { owner, native, retained, armedAt };
      return { baseline, beforeControl, retained, native };
    });
    try {
      expect(held.native.accepted).toBe(true);
      expect(held.native.authority.executionMode).toBe('synthetic');
      expect(held.beforeControl.ready).toBe(false);
      expect(held.beforeControl.pendingCount).toBe(0);
      expect(held.retained.pendingCount).toBe(1);
      expect(held.retained.publicControlCount).toBe(1);
      expect(held.retained.syntheticSentinelPresent).toBe(false);
      expect(held.retained.occurrenceClockRange).not.toBeNull();
      await privateRoutes();
      const released = await page.evaluate(async () => {
        const state = (window as unknown as { __f27HeldControl: F27HeldControl }).__f27HeldControl;
        const afterPrivate = state.owner.read();
        const originalResult = await state.owner.release();
        return {
          afterPrivate,
          sameNativeResult: originalResult === state.native,
          elapsedMs: performance.now() - state.armedAt,
        };
      });
      await testInfo.attach('F27-preidentity-native-publication-and-clock.json', {
        body: JSON.stringify({ held, released }, null, 2),
        contentType: 'application/json',
      });
      expect(released.sameNativeResult).toBe(true);
      expect(released.elapsedMs).toBeLessThan(2_000);
      const accepted = await collector.waitForAcceptedEvent(
        (event) =>
          event.event === 'interaction_observed' &&
          event.properties?.target_test_id === 'f17-preidentity-public-control',
        { after: heldCursor, timeoutMs: 15_000 }
      );
      await testInfo.attach('F27-held-wire-closed-shapes.json', {
        body: JSON.stringify(
          collector
            .eventsSince(heldCursor)
            .filter((event) => event.event === 'interaction_observed')
            .map((event) => ({
              event: 'interaction_observed',
              kind: [
                'click',
                'auxclick',
                'contextmenu',
                'keydown',
                'wheel',
                'dragstart',
                'drop',
                'focusin',
              ].includes(String(event.properties?.event_type))
                ? event.properties?.event_type
                : 'other',
              publicControl: event.properties?.target_test_id === 'f17-preidentity-public-control',
              targetTag: [
                'button',
                'input',
                'div',
                'span',
                'code',
                'body',
                'a',
                'unknown',
              ].includes(String(event.properties?.target_tag))
                ? event.properties?.target_tag
                : 'other',
              occurredAtMs:
                typeof event.properties?.occurred_at_ms === 'number'
                  ? event.properties.occurred_at_ms
                  : null,
            }))
        ),
        contentType: 'application/json',
      });
      expect(released.afterPrivate).toEqual(held.retained);
      expect(Date.parse(accepted.timestamp ?? '')).toBe(held.retained.occurrenceClockRange!.first);
      expect(held.retained.occurrenceClockRange!.last).toBe(
        held.retained.occurrenceClockRange!.first
      );
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (
                window as unknown as { __f27HeldControl: F27HeldControl }
              ).__f27HeldControl.owner.read().ready
          )
        )
        .toBe(true);
      await publicBarrier('AFTER_PREIDENTITY_RELEASE');
      const heldEvents = collector.eventsSince(heldCursor);
      expect(
        heldEvents
          .filter((event) => event.event === 'interaction_observed')
          .every((event) =>
            ['f17-preidentity-public-control', 'f27-public-control'].includes(
              String(event.properties?.target_test_id)
            )
          )
      ).toBe(true);
      expect(
        heldEvents.filter((event) => event.event === '$autocapture').every(isPublicSdkControl)
      ).toBe(true);
    } finally {
      await page.evaluate(() => {
        const owner = window as unknown as { __f27HeldControl?: F27HeldControl };
        owner.__f27HeldControl?.owner.dispose();
        delete owner.__f27HeldControl;
        document.querySelector('[data-testid="f17-preidentity-public-control"]')?.remove();
      });
    }

    const retryCursor = collector.cursor();
    collector.rateLimitNext(1);
    await page.getByTestId('f27-public-control').click();
    await expect
      .poll(
        () =>
          collector.requestsSince(retryCursor).some((request) => request.responseStatus === 429),
        { timeout: 15_000 }
      )
      .toBe(true);
    await page.evaluate(async () => {
      await (
        window as unknown as {
          __test: { setAnalyticsConsent(enabled: boolean): Promise<boolean> };
        }
      ).__test.setAnalyticsConsent(false);
    });
    await expect.poll(() => readSettings(page)).toMatchObject({ analytics_consent: 'false' });
    const stoppedCursor = collector.cursor();
    const originalPID = app.process().pid;
    const originalIdentity = await readNativeIdentity(page);
    expect(originalIdentity.pid).toBe(originalPID);
    const originalPhysicalProfile = originalIdentity.physicalProfile;
    const restarted = await relaunchElectron(undefined, 'app');
    expect(restarted.process().pid).not.toBe(originalPID);
    page = await restarted.firstWindow();
    await blockManagementRequests();
    await page.waitForSelector('[data-testid="files-button"]', { timeout: 30_000 });
    const restartedIdentity = await readNativeIdentity(page);
    expect(restartedIdentity.pid).toBe(restarted.process().pid);
    const restartedPhysicalProfile = restartedIdentity.physicalProfile;
    expect(restartedPhysicalProfile).toBe(originalPhysicalProfile);
    await expect.poll(() => readSettings(page)).toMatchObject({ analytics_consent: 'false' });
    await collector.expectNoEvent(() => true, { after: stoppedCursor, quietMs: 1_500 });
    await page.evaluate(async () => {
      await (
        window as unknown as {
          __test: { setAnalyticsConsent(enabled: boolean): Promise<boolean> };
        }
      ).__test.setAnalyticsConsent(true);
    });
    await publicBarrier('AFTER_DURABLE_OPT_OUT_RESTART_REENABLE');
    await openSettings(page);
    await page.getByTestId('settings-nav-ai').click();
    const reopenedGrants = page.getByTestId('agent-integrations-section-grants');
    await reopenedGrants.getByTestId('agent-grant-script-options').click();
    await expect(reopenedGrants.getByTestId('agent-grant-created-key')).toHaveCount(0);
    expect(attemptedGrantRequests).toBe(0);
    await testInfo.attach('F27-real-restart-and-one-time-reveal.json', {
      body: JSON.stringify(
        {
          originalPID,
          restartedPID: restarted.process().pid,
          samePhysicalProfile: restartedPhysicalProfile === originalPhysicalProfile,
          oneTimeRevealAbsent:
            (await reopenedGrants.getByTestId('agent-grant-created-key').count()) === 0,
          managementRequests: attemptedGrantRequests,
        },
        null,
        2
      ),
      contentType: 'application/json',
    });

    const purgeCursor = collector.cursor();
    const purgedHold = await page.evaluate(async () => {
      const bridge = (
        window as unknown as {
          __test: {
            getAuthState(): { status: string };
            setAuthState(state: { status: 'signed-out' }): void;
            setAnalyticsConsent(enabled: boolean): Promise<boolean>;
            analyticsPreidentity(): F27PreidentityOwner | null;
          };
        }
      ).__test;
      if (bridge.getAuthState().status !== 'signed-out')
        throw new Error('Restart must retain the original signed-out class');
      const owner = bridge.analyticsPreidentity();
      if (!owner) throw new Error('Restarted main-approved diagnostic unavailable');
      const baseline = owner.read();
      if (!baseline.ready || baseline.pendingCount !== 0)
        throw new Error('Restarted renderer is not an empty ready owner');
      const armedAt = performance.now();
      const control = document.createElement('button');
      control.dataset.testid = 'f17-preidentity-public-control';
      control.textContent = 'F27_PUBLIC_HELD_OPT_OUT_CONTROL';
      document.body.appendChild(control);
      try {
        owner.armNext();
        bridge.setAuthState({ status: 'signed-out' });
        const native = await owner.waitForNativeResult();
        control.dispatchEvent(new MouseEvent('click', { bubbles: true }));
        const retained = owner.read();
        await bridge.setAnalyticsConsent(false);
        const purged = owner.read();
        let cancelled = false;
        try {
          await owner.release();
        } catch (error) {
          cancelled =
            error instanceof Error &&
            error.message === 'Preidentity diagnostic transition cancelled';
        }
        return { native, retained, purged, cancelled, elapsedMs: performance.now() - armedAt };
      } finally {
        owner.dispose();
        control.remove();
      }
    });
    await testInfo.attach('F27-preidentity-real-opt-out-purge.json', {
      body: JSON.stringify(purgedHold, null, 2),
      contentType: 'application/json',
    });
    expect(purgedHold.native.accepted).toBe(true);
    expect(purgedHold.native.authority.executionMode).toBe('synthetic');
    expect(purgedHold.retained.ready).toBe(false);
    expect(purgedHold.retained.pendingCount).toBe(1);
    expect(purgedHold.retained.publicControlCount).toBe(1);
    expect(purgedHold.purged.pendingCount).toBe(0);
    expect(purgedHold.purged.consentClass).toBe('off');
    expect(purgedHold.cancelled).toBe(true);
    expect(purgedHold.elapsedMs).toBeLessThan(2_000);
    await expect.poll(() => readSettings(page)).toMatchObject({ analytics_consent: 'false' });
    await collector.expectNoEvent(
      (event) =>
        event.event === 'interaction_observed' &&
        event.properties?.target_test_id === 'f17-preidentity-public-control',
      { after: purgeCursor, quietMs: 1_500 }
    );
    await page.evaluate(async () => {
      await (
        window as unknown as {
          __test: { setAnalyticsConsent(enabled: boolean): Promise<boolean> };
        }
      ).__test.setAnalyticsConsent(true);
    });
    await publicBarrier('AFTER_HELD_PURGE_REENABLE');
    expect(
      collector.findLeaks([
        nonfunctionalSentinel,
        labelSentinel,
        keyboardSentinel,
        'F27_NONFUNCTIONAL_CLIPBOARD_REFUSAL',
      ])
    ).toEqual([]);
  } catch (value) {
    privacyRuntime.primary ??= { error: value };
    throw value;
  }
});

test('F27 native registration read recovery keeps one mounted polling owner', async ({
  electronApp: app,
  privacyRuntime,
}, testInfo) => {
  test.setTimeout(90_000);
  const page = await app.firstWindow();
  await page.waitForSelector('[data-testid="files-button"]', { timeout: 30_000 });
  const profile = await page.evaluate(() =>
    (
      window as unknown as {
        electronAPI: { runtime: { getProfile(): { kind: string; isE2e: boolean } } };
      }
    ).electronAPI.runtime.getProfile()
  );
  expect(profile).toMatchObject({ kind: 'scenario-e2e', isE2e: true });
  await waitForMainTestBridge(app);
  await app.evaluate(({ ipcMain }) => {
    if (process.env.WAYPOINT_TEST !== '1') throw new Error('Owned test process required');
    const handlers = (
      ipcMain as unknown as {
        _invokeHandlers?: Map<string, (...args: unknown[]) => unknown>;
      }
    )._invokeHandlers;
    const getChannel = 'agentSdk:getExternalMcpRegistration';
    const refreshChannel = 'agentSdk:refreshExternalMcpRegistration';
    const get = handlers?.get(getChannel);
    const refresh = handlers?.get(refreshChannel);
    if (!handlers || !get || !refresh)
      throw new Error('Installed Electron handler registry unavailable');
    const state = {
      gets: 0,
      refreshes: 0,
      failReads: true,
      getTimes: [] as number[],
      lastState: 'unobserved',
      restore: () => {
        ipcMain.removeHandler(getChannel);
        ipcMain.removeHandler(refreshChannel);
        ipcMain.handle(getChannel, get);
        ipcMain.handle(refreshChannel, refresh);
        return handlers.get(getChannel) === get && handlers.get(refreshChannel) === refresh;
      },
    };
    (
      globalThis as unknown as { __f27RegistrationReadProbe: typeof state }
    ).__f27RegistrationReadProbe = state;
    ipcMain.removeHandler(getChannel);
    ipcMain.removeHandler(refreshChannel);
    ipcMain.handle(getChannel, async (...args: unknown[]) => {
      state.gets += 1;
      state.getTimes.push(performance.now());
      if (state.failReads) throw new Error('F27_NONFUNCTIONAL_NATIVE_READ_FAILURE');
      const result = await Reflect.apply(get, undefined, args);
      state.lastState =
        result && typeof result === 'object' && 'state' in result
          ? String(result.state)
          : 'unobserved';
      return result;
    });
    ipcMain.handle(refreshChannel, (...args: unknown[]) => {
      state.refreshes += 1;
      return Reflect.apply(refresh, undefined, args);
    });
  });
  const read = async () => {
    await waitForMainTestBridge(app);
    return withElectronMainContextRetry(() =>
      app.evaluate(() => {
        const state = (
          globalThis as unknown as {
            __f27RegistrationReadProbe: {
              gets: number;
              refreshes: number;
              lastState: string;
              getTimes: number[];
            };
          }
        ).__f27RegistrationReadProbe;
        return {
          gets: state.gets,
          refreshes: state.refreshes,
          lastState: state.lastState,
          getTimes: [...state.getTimes],
        };
      })
    );
  };
  const failReads = (value: boolean) =>
    withElectronMainContextRetry(() =>
      app.evaluate((_electron, value) => {
        (
          globalThis as unknown as { __f27RegistrationReadProbe: { failReads: boolean } }
        ).__f27RegistrationReadProbe.failReads = value;
      }, value)
    );
  let primary: { error: unknown } | undefined;
  let cleanupFailure: { error: unknown } | undefined;
  try {
    await openSettings(page);
    await page.getByTestId('settings-nav-ai').click();
    const issues = page.getByTestId('external-app-registration-issues');
    await expect(issues).toHaveText(/Could not check access/);
    const failed = await read();
    await failReads(false);
    await expect.poll(async () => (await read()).gets, { timeout: 20_000 }).toBe(failed.gets + 1);
    await expect(issues).toHaveCount(0);
    const recovered = await read();
    expect(recovered.lastState).toBe('development-build');
    expect(recovered.refreshes).toBe(0);

    await page.getByTestId('files-button').click();
    await expect(page.getByTestId('settings-panel')).toHaveCount(0);
    await failReads(true);
    await openSettings(page);
    await page.getByTestId('settings-nav-ai').click();
    await expect(issues).toHaveText(/Could not check access/);
    const beforeRetry = await read();
    await issues.getByRole('button', { name: 'Retry connection' }).click();
    await expect(issues).toHaveCount(0);
    await failReads(false);
    await expect
      .poll(async () => (await read()).gets, { timeout: 20_000 })
      .toBe(beforeRetry.gets + 1);
    const afterRetry = await read();
    expect(afterRetry.refreshes).toBe(1);
    expect(afterRetry.lastState).toBe('development-build');

    await page.getByTestId('files-button').click();
    await expect(page.getByTestId('settings-panel')).toHaveCount(0);
    const beforeUnmountWait = await read();
    const unmountedAt = performance.now();
    await expect
      .poll(
        async () => {
          expect(await read()).toEqual(beforeUnmountWait);
          return performance.now() - unmountedAt;
        },
        { timeout: 20_000, intervals: [100] }
      )
      .toBeGreaterThanOrEqual(15_250);
    expect(await read()).toEqual(beforeUnmountWait);
    await testInfo.attach('F27-native-registration-recovery.json', {
      body: JSON.stringify(
        {
          failed,
          recovered,
          beforeRetry,
          afterRetry,
          afterUnmount: await read(),
          nativeReplyClass: 'development-build',
        },
        null,
        2
      ),
      contentType: 'application/json',
    });
  } catch (error) {
    primary = { error };
    privacyRuntime.primary ??= primary;
    throw error;
  } finally {
    try {
      await withElectronMainContextRetry(() =>
        app.evaluate(() => {
          const owner = globalThis as unknown as {
            __f27RegistrationReadProbe?: { restore(): boolean };
          };
          if (owner.__f27RegistrationReadProbe?.restore() !== true) {
            throw new Error('Original native registration handlers were not restored exactly.');
          }
        })
      );
    } catch (error) {
      if (!primary) cleanupFailure = { error };
      else {
        try {
          await testInfo.attach('F27-native-registration-cleanup-failed', {
            body: 'Original handler restore failed; primary retained.',
            contentType: 'text/plain',
          });
        } catch (_error) {
          void _error;
        }
      }
    }
  }
  if (cleanupFailure) {
    privacyRuntime.primary ??= cleanupFailure;
    throw cleanupFailure.error;
  }
});

test('F27 native access lifecycle separates committed authority execution consent and restart', async ({
  workspace,
  electronApp: originalApp,
  privacyRuntime,
  relaunchElectron,
}, testInfo) => {
  test.setTimeout(150_000);
  const { collector } = privacyRuntime;
  let page = await originalApp.firstWindow();
  const grants: string[] = [];
  const privateValues = [
    'F27_PRIVATE_SCRIPT_LABEL',
    'F27_PRIVATE_LOCAL_LABEL',
    workspace.dir,
    'F27_PRIVATE_DENIED_DESIGN',
    'F27_PRIVATE_OFF_CONSENT',
  ];
  let primary: { error: unknown } | undefined;
  let nativeWindowControlled = false;
  let cleanupFailed = false;
  const restoreWindowEffects = () =>
    withElectronMainContextRetry(() =>
      originalApp.evaluate(({ BrowserWindow }) => {
        const owner = globalThis as unknown as {
          __f27WindowEffects?: { windowId: number; restore(): void };
        };
        const state = owner.__f27WindowEffects;
        if (!state) return;
        const window = BrowserWindow.fromId(state.windowId);
        if (!window || window.isDestroyed())
          throw new Error('Isolated window effect owner changed before restoration');
        state.restore();
        delete owner.__f27WindowEffects;
      })
    );
  const request = async (path: string, method = 'GET', body?: unknown, key?: string) =>
    page.evaluate(
      async ({ path, method, body, key }) => {
        const api = (
          window as unknown as { electronAPI: { config: { getApiUrl(): Promise<string> } } }
        ).electronAPI;
        const baseUrl = await api.config.getApiUrl();
        const response = await fetch(`${baseUrl}${path}`, {
          method,
          headers: {
            'Content-Type': 'application/json',
            ...(key ? { 'X-DNAForge-API-Key': key } : {}),
          },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        });
        return { status: response.status, body: (await response.json()) as F27AuthorityResponse };
      },
      { path, method, body, key }
    );
  const setConsent = (value: boolean) =>
    page.evaluate(async (value) => {
      await (
        window as unknown as { __test: { setAnalyticsConsent(value: boolean): Promise<boolean> } }
      ).__test.setAnalyticsConsent(value);
    }, value);
  const create = async (path: string, body: unknown) => {
    const response = await request(path, 'POST', body);
    expect(response.status).toBe(200);
    const value = response.body as { apiKey: string; grant: { id: string; createdAt: string } };
    if (
      typeof value.apiKey !== 'string' ||
      !value.apiKey.startsWith('dna_key_') ||
      !value.grant?.id
    )
      throw new Error('Native management did not return a real isolated grant');
    grants.push(value.grant.id);
    privateValues.push(value.apiKey, value.grant.id);
    return value;
  };
  const call = async (key: string, toolName: string, args: Record<string, unknown>) => {
    let response = await request('/mcp/call', 'POST', { tool_name: toolName, args }, key);
    const jobId = response.body.jobId;
    if (typeof jobId === 'string') privateValues.push(jobId);
    const pending = () =>
      response.status === 202 || ['queued', 'running'].includes(String(response.body.status));
    if (pending()) {
      if (typeof jobId !== 'string')
        throw new Error('Native request did not return a job identity');
      await expect
        .poll(
          async () => {
            response = await request(
              `/mcp/jobs/${encodeURIComponent(jobId)}`,
              'GET',
              undefined,
              key
            );
            return pending();
          },
          { timeout: 20_000, intervals: [50] }
        )
        .toBe(false);
    }
    return response;
  };
  const accepted = (
    after: number,
    stage: string,
    result: string,
    properties: Record<string, unknown> = {}
  ) =>
    collector.waitForAcceptedEvent(
      (event) =>
        event.event === 'external_access_lifecycle_observed' &&
        event.properties?.access_stage === stage &&
        event.properties?.access_result === result &&
        Object.entries(properties).every(([key, value]) => event.properties?.[key] === value),
      { after, timeoutMs: 15_000 }
    );
  const observe = (...args: Parameters<typeof accepted>) =>
    accepted(...args).then(
      (event) => ({ status: 'accepted' as const, event }),
      (error: unknown) => ({ status: 'failed' as const, error })
    );
  const receipt = async (pending: ReturnType<typeof observe>) => {
    const result = await pending;
    if (result.status === 'failed') throw result.error;
    return result.event;
  };
  try {
    await expect(page.getByTestId('files-button')).toBeVisible({ timeout: 30_000 });
    await expect.poll(async () => (await request('/ready')).status, { timeout: 20_000 }).toBe(200);
    await page.evaluate(async (path) => {
      await (
        window as unknown as { __test: { mountFolderInPlace(path: string): Promise<void> } }
      ).__test.mountFolderInPlace(path);
    }, workspace.dir);
    await acceptUsageAnalyticsInSettings(page);
    const start = collector.cursor();
    const trafficStart = collector.trafficCursor();
    const script = await create('/agent-grants/api-keys', {
      label: privateValues[0],
      scopes: ['read-workspace'],
    });
    const created = await accepted(start, 'grant_create', 'created');
    expect(created.properties?.occurred_at_ms).toBe(Date.parse(script.grant.createdAt));
    expect(created.properties?.access_scope_class).toBe('read');
    expect(created.properties?.access_expiry_class).toBe('none');

    const workspaceReadCursor = collector.cursor();
    const actualWorkspace = await call(script.apiKey, 'get_workspace', {});
    expect(actualWorkspace.body.status).toBe('completed');
    const workspaceReadReceipt = observe(workspaceReadCursor, 'request_outcome', 'allowed', {
      access_transport: 'http',
    });
    const actualWorkspaceId = actualWorkspace.body.result?.result?.workspaceId;
    if (typeof actualWorkspaceId !== 'string' || actualWorkspaceId.length === 0)
      throw new Error('Native workspace read did not return an active workspace identity');
    privateValues.push(actualWorkspaceId);

    const localCursor = collector.cursor();
    const local = await create('/agent-grants/local-mcp', { label: privateValues[1] });
    const localCreatedReceipt = observe(localCursor, 'grant_create', 'created', {
      access_transport: 'stdio',
    });
    const boundCursor = collector.cursor();
    expect(
      (
        await request('/agent-grants/local-mcp/bind', 'POST', {
          grantId: local.grant.id,
          workspaceId: actualWorkspaceId,
          workspaceLabel: actualWorkspaceId,
        })
      ).status
    ).toBe(200);
    const boundReceipt = observe(boundCursor, 'workspace_bind', 'bound');
    const localCreated = await receipt(localCreatedReceipt);
    expect(localCreated.properties?.access_transport).toBe('stdio');
    expect(localCreated.properties?.access_expiry_class).toBe('twelve_hours');
    await receipt(boundReceipt);
    await receipt(workspaceReadReceipt);

    const profileClass = await page.evaluate(() =>
      (
        window as unknown as {
          electronAPI: {
            runtime: {
              getProfile(): { kind: string; isE2e: boolean; scenarioMutationAllowed: boolean };
            };
          };
        }
      ).electronAPI.runtime.getProfile()
    );
    expect(profileClass).toMatchObject({
      kind: 'scenario-e2e',
      isE2e: true,
      scenarioMutationAllowed: true,
    });
    nativeWindowControlled = true;
    await withElectronMainContextRetry(() =>
      originalApp.evaluate(({ BrowserWindow }) => {
        if (process.env.WAYPOINT_TEST !== '1' || BrowserWindow.getAllWindows().length !== 1)
          throw new Error('Expected the single isolated test window');
        const window = BrowserWindow.getAllWindows()[0];
        const owner = globalThis as unknown as {
          __f27WindowEffects?: { windowId: number; attempts: number; restore(): void };
        };
        if (owner.__f27WindowEffects) {
          if (owner.__f27WindowEffects.windowId !== window.id)
            throw new Error('Isolated window effect owner changed during installation');
          return;
        }
        const original = { show: window.show, focus: window.focus, restore: window.restore };
        const state = {
          windowId: window.id,
          attempts: 0,
          restore: () => Object.assign(window, original),
        };
        owner.__f27WindowEffects = state;
        window.show = () => {
          state.attempts++;
        };
        window.focus = () => {
          state.attempts++;
        };
        window.restore = () => {
          state.attempts++;
        };
      })
    );
    const wrongTarget = `${workspace.dir}/F27_PRIVATE_WRONG_TARGET`;
    privateValues.push(wrongTarget, 'F27_PRIVATE_WRONG_TARGET');
    expect(
      (
        await request('/agent-grants/local-mcp/bind', 'POST', {
          grantId: local.grant.id,
          workspaceId: wrongTarget,
          workspaceLabel: 'F27_PRIVATE_WRONG_TARGET',
        })
      ).status
    ).toBe(200);
    const wrongCursor = collector.cursor();
    const wrong = await call(local.apiKey, 'get_workspace', {});
    expect(wrong.body.status).toBe('failed');
    expect(wrong.body.error?.code).toBe('WRONG_WORKSPACE');
    const wrongPending = observe(wrongCursor, 'request_outcome', 'refused', {
      access_transport: 'stdio',
    });
    expect(
      (
        await request('/agent-grants/local-mcp/bind', 'POST', {
          grantId: local.grant.id,
          workspaceId: actualWorkspaceId,
          workspaceLabel: actualWorkspaceId,
        })
      ).status
    ).toBe(200);
    const intended = await call(local.apiKey, 'get_workspace', {});
    expect(intended.body.status).toBe('completed');
    const focusAttempts = await withElectronMainContextRetry(() =>
      originalApp.evaluate(() => {
        const state = (globalThis as unknown as { __f27WindowEffects?: { attempts: number } })
          .__f27WindowEffects;
        if (!state) throw new Error('Window effect containment missing');
        return state.attempts;
      })
    );
    await restoreWindowEffects();
    nativeWindowControlled = false;
    expect(focusAttempts).toBe(0);

    const allowedCursor = collector.cursor();
    const read = await call(script.apiKey, 'get_workspace', {});
    expect(read.status).toBe(200);
    expect(read.body.status).toBe('completed');
    const admittedPending = observe(allowedCursor, 'request_admitted', 'admitted', {
      access_transport: 'http',
    });
    const allowedPending = observe(allowedCursor, 'request_outcome', 'allowed', {
      access_transport: 'http',
    });
    const deniedCursor = collector.cursor();
    const denied = await call(script.apiKey, 'create_design', {
      name: privateValues[3],
      open: false,
    });
    expect(denied.body.status).toBe('failed');
    expect(denied.body.error?.code).toBe('INSUFFICIENT_SCOPE');
    const refusedPending = observe(deniedCursor, 'request_outcome', 'refused', {
      access_transport: 'http',
      access_authority: 'committed_action',
      access_execution: 'failed',
    });

    const expired = await create('/agent-grants/api-keys', {
      label: 'F27_PRIVATE_EXPIRY_FIXTURE',
      scopes: ['read-workspace'],
    });
    privateValues.push('F27_PRIVATE_EXPIRY_FIXTURE');
    const fixture = await withElectronMainContextRetry(() => {
      const child = originalApp.process();
      if (child.exitCode !== null || child.signalCode !== null || child.killed)
        throw new Error('Original native access process exited before fixture metadata read');
      return originalApp.evaluate(({ app }) => ({
        isPackaged: app.isPackaged,
        userDataPath: app.getPath('userData'),
        env: {
          DNAFORGE_SIDECAR_DB_PATH: process.env.DNAFORGE_SIDECAR_DB_PATH,
          DNAFORGE_GRANT_ENVIRONMENT_ID: process.env.DNAFORGE_GRANT_ENVIRONMENT_ID,
          DNAFORGE_SIDECAR_ENVIRONMENT_ID: process.env.DNAFORGE_SIDECAR_ENVIRONMENT_ID,
        },
      }));
    });
    const controlEnv = sidecarControlPlaneEnv({
      ...fixture,
      apiDir: API_DIR,
    });
    const database = fixture.env.DNAFORGE_SIDECAR_DB_PATH ?? controlEnv.DNAFORGE_SIDECAR_DB_PATH;
    if (!database || !realpathSync(database).startsWith(realpathSync(fixture.userDataPath) + '/'))
      throw new Error('Expiry fixture refused a database outside its physical test profile');
    const expire = spawnSync(
      resolveDevPython(API_DIR),
      [
        '-c',
        [
          'import json, sqlite3, sys',
          'value=json.load(sys.stdin)',
          'db=sqlite3.connect("file:"+value["database"]+"?mode=rw", uri=True)',
          'row=db.execute("SELECT kind,origin,revoked FROM agent_identity WHERE id=?", (value["grant"],)).fetchone()',
          'assert row == ("http-api-key", "tool-key", 0), "Wrong synthetic fixture identity"',
          'changed=db.execute("UPDATE agent_identity SET expires_at=? WHERE id=? AND revoked=0", ("2000-01-01T00:00:00Z", value["grant"]))',
          'assert changed.rowcount == 1, "Fixture expiry did not commit"',
          'db.commit(); db.close()',
          'print("EXPIRED_FIXTURE_COMMITTED")',
        ].join('\n'),
      ],
      {
        input: JSON.stringify({ database, grant: expired.grant.id }),
        encoding: 'utf8',
        timeout: 10_000,
      }
    );
    expect(expire.status).toBe(0);
    expect(expire.stdout.trim()).toBe('EXPIRED_FIXTURE_COMMITTED');
    const expiryCursor = collector.cursor();
    const expiryDenied = await call(expired.apiKey, 'get_workspace', {});
    expect(expiryDenied.status).toBe(401);
    expect(expiryDenied.body.error?.code).toBe('GRANT_EXPIRED');
    const expiryPending = observe(expiryCursor, 'request_outcome', 'refused', {
      access_expiry_class: 'expired',
    });
    const wrongReceipt = await receipt(wrongPending);
    expect(wrongReceipt.properties?.access_transport).toBe('stdio');
    const admitted = await receipt(admittedPending);
    const allowed = await receipt(allowedPending);
    expect(allowed.properties?.operation_id).toBe(admitted.properties?.operation_id);
    expect(admitted.properties?.access_execution).toBe('queued');
    expect(allowed.properties?.access_execution).toBe('completed');
    const refused = await receipt(refusedPending);
    expect(refused.properties?.access_authority).toBe('committed_action');
    expect(refused.properties?.access_execution).toBe('failed');
    const expiryReceipt = await receipt(expiryPending);
    expect(expiryReceipt.properties?.access_expiry_class).toBe('expired');

    const originalPid = originalApp.process().pid;
    const originalIdentity = await readNativeIdentity(page);
    expect(originalIdentity.pid).toBe(originalPid);
    const originalProfile = originalIdentity.physicalProfile;
    const restarted = await relaunchElectron(undefined, 'app');
    expect(restarted.process().pid).not.toBe(originalPid);
    page = await restarted.firstWindow();
    await expect(page.getByTestId('files-button')).toBeVisible({ timeout: 30_000 });
    const restartedIdentity = await readNativeIdentity(page);
    expect(restartedIdentity.pid).toBe(restarted.process().pid);
    expect(restartedIdentity.physicalProfile).toBe(originalProfile);
    await expect.poll(async () => (await request('/ready')).status, { timeout: 20_000 }).toBe(200);
    const afterRestart = await call(script.apiKey, 'get_workspace', {});
    expect(afterRestart.body.status).toBe('completed');
    const expiredAfterRestart = await call(expired.apiKey, 'get_workspace', {});
    expect(expiredAfterRestart.status).toBe(401);
    expect(expiredAfterRestart.body.error?.code).toBe('GRANT_EXPIRED');
    const listed = await request('/agent-grants');
    expect(listed.status).toBe(200);
    expect(
      listed.body.grants?.some(
        (grant) => grant.id === local.grant.id && grant.boundWorkspace === actualWorkspaceId
      )
    ).toBe(true);

    const revokeCursor = collector.cursor();
    expect(
      (await request(`/agent-grants/${encodeURIComponent(script.grant.id)}`, 'DELETE')).status
    ).toBe(200);
    await accepted(revokeCursor, 'selected_revoke', 'revoked');
    const rejectedCursor = collector.cursor();
    const revoked = await call(script.apiKey, 'get_workspace', {});
    expect(revoked.status).toBe(401);
    expect(revoked.body.error?.code).toBe('GRANT_REVOKED');
    const transportRefused = await accepted(rejectedCursor, 'request_outcome', 'refused');
    expect(transportRefused.properties?.access_authority).toBe('transport_gate');
    expect(transportRefused.properties?.access_execution).toBe('not_observed');

    const beforeRevokedRestartPid = restartedIdentity.pid;
    const revokedRestart = await relaunchElectron(undefined, 'app');
    page = await revokedRestart.firstWindow();
    await expect(page.getByTestId('files-button')).toBeVisible({ timeout: 30_000 });
    const revokedIdentity = await readNativeIdentity(page);
    expect(revokedIdentity.pid).toBe(revokedRestart.process().pid);
    expect(revokedIdentity.pid).not.toBe(beforeRevokedRestartPid);
    expect(revokedIdentity.physicalProfile).toBe(originalProfile);
    await expect.poll(async () => (await request('/ready')).status, { timeout: 20_000 }).toBe(200);
    const revokedAfterRestart = await call(script.apiKey, 'get_workspace', {});
    expect(revokedAfterRestart.status).toBe(401);
    expect(revokedAfterRestart.body.error?.code).toBe('GRANT_REVOKED');

    await collector.waitForTrafficQuiet({ quietMs: 500, timeoutMs: 10_000 });
    for (const event of collector
      .eventsSince(start)
      .filter((event) => event.event === 'external_access_lifecycle_observed')) {
      const dto = Object.fromEntries(
        EXTERNAL_ACCESS_PROPERTY_KEYS.map((key) => [key, event.properties?.[key]])
      );
      expect(projectExternalAccessObservation(dto)).not.toBeNull();
      expect(dto.access_usefulness).toBe('not_attested');
      expect(privateValues.includes(String(dto.operation_id))).toBe(false);
    }
    expect(
      collector.findLeaks(privateValues, { after: start, trafficAfter: trafficStart })
    ).toEqual([]);

    await setConsent(false);
    await collector.waitForTrafficQuiet({ quietMs: 500, timeoutMs: 10_000 });
    const off = collector.cursor();
    const privateGrant = await create('/agent-grants/api-keys', {
      label: privateValues[4],
      scopes: ['read-workspace'],
    });
    await collector.expectNoEvent('external_access_lifecycle_observed', {
      after: off,
      quietMs: 1_000,
    });
    await setConsent(true);
    const reenabled = collector.cursor();
    await collector.expectNoEvent('external_access_lifecycle_observed', {
      after: reenabled,
      quietMs: 1_250,
    });
    const newCursor = collector.cursor();
    expect(
      (await request(`/agent-grants/${encodeURIComponent(privateGrant.grant.id)}`, 'DELETE')).status
    ).toBe(200);
    await accepted(newCursor, 'selected_revoke', 'revoked');
    await collector.expectNoEvent(
      (event) =>
        event.event === 'external_access_lifecycle_observed' &&
        event.properties?.access_stage === 'grant_create',
      { after: off, quietMs: 500 }
    );
    expect(
      collector.findLeaks(privateValues, { after: start, trafficAfter: trafficStart })
    ).toEqual([]);
    await testInfo.attach('F27-native-E1-authority-boundaries.json', {
      body: JSON.stringify({
        actualGrantCreate: true,
        actualBindingCommit: true,
        actualReadAllowed: true,
        actualWriteRefused: true,
        actualWrongWorkspaceRefused: true,
        actualExpiredGrantRefused: true,
        expiredGrantRefusedAfterRestart: true,
        restartedPidChanged: true,
        samePhysicalProfile: true,
        activeGrantSurvivedRestart: true,
        selectedRevocationEnforced: true,
        revokedGrantRefusedAfterRestart: true,
        consentOffDropped: true,
        noBackfillAfterReenable: true,
        sdkAcceptedClosedReceipts: true,
        rawSecretLeakCount: 0,
        bindingTargetExecutionAttested: true,
        nativeFocusEffectsContained: true,
        usefulWorkAttested: false,
      }),
      contentType: 'application/json',
    });
  } catch (error) {
    primary = { error };
    privacyRuntime.primary ??= primary;
    throw error;
  } finally {
    if (nativeWindowControlled) {
      try {
        await restoreWindowEffects();
      } catch {
        cleanupFailed = true;
      }
    }
    for (const id of grants) {
      try {
        if ((await request(`/agent-grants/${encodeURIComponent(id)}`, 'DELETE')).status !== 200)
          cleanupFailed = true;
      } catch {
        cleanupFailed = true;
      }
    }
    if (cleanupFailed && primary) {
      try {
        await testInfo.attach('F27-E1-cleanup-failed', {
          body: 'Synthetic grant cleanup failed; primary retained.',
          contentType: 'text/plain',
        });
      } catch (_error) {
        void _error;
      }
    }
  }
  if (cleanupFailed) {
    const error = new Error('Isolated native grant cleanup did not complete');
    privacyRuntime.primary ??= { error };
    throw error;
  }
});

const TABLE_PROOF_NAME = 'Native table receipt proof';
const TABLE_PROOF_REF = 'F28_PRIVATE_NATIVE_TABLE';
const TABLE_PROOF_DATA: TableData = {
  id: TABLE_PROOF_REF,
  name: 'F28_PRIVATE_TABLE_NAME',
  rows: 2,
  cols: 2,
  presentation: 'spreadsheet',
  columnLabels: ['F28_PRIVATE_LEFT', 'F28_PRIVATE_RIGHT'],
  columnWidths: { 0: 139, 1: 157 },
  rowHeights: { 0: 29, 1: 33 },
  cells: [
    [
      { type: 'number', value: '10' },
      { type: 'text', value: '' },
    ],
    [
      { type: 'number', value: '5' },
      { type: 'text', value: '' },
    ],
  ],
};
const tableReceiptTest = test.extend({
  workspace: async ({ workspace }, use) => {
    const root = join(workspace.dir, TABLE_PROOF_NAME);
    const serialized = serializeNotebookMarkdown({
      identity: { id: 'native-table-receipt-proof', title: TABLE_PROOF_NAME, formatVersion: 2 },
      content: {
        type: 'doc',
        content: [
          { type: 'paragraph', content: [{ type: 'text', text: 'F28_PRIVATE_NOTEBOOK_TEXT' }] },
          {
            type: 'embed',
            attrs: { type: 'table', version: 1, refId: TABLE_PROOF_REF, data: TABLE_PROOF_DATA },
          },
          { type: 'paragraph' },
        ],
      },
    });
    mkdirSync(join(root, '.forge'), { recursive: true });
    writeFileSync(
      join(root, '.forge', 'notebook.json'),
      serializeNotebookPackageMetadata(
        buildNotebookPackageMetadata({
          id: 'native-table-receipt-proof',
          title: TABLE_PROOF_NAME,
          markdownFileName: TABLE_PROOF_NAME + '.md',
        })
      )
    );
    writeFileSync(join(root, TABLE_PROOF_NAME + '.md'), serialized.markdown);
    for (const payload of serialized.payloads) {
      const path = join(root, payload.relativePath);
      mkdirSync(dirname(path), { recursive: true });
      writeFileSync(path, payload.content);
    }
    workspace.git('add -- "Native table receipt proof"');
    workspace.git('commit -m "Seed disposable native table receipt proof"');
    await use(workspace);
  },
});

tableReceiptTest(
  'F28 real inline and expanded table commits correlate with SDK acknowledgments and independent reopen',
  async ({ page, workspace, privacyRuntime, relaunchElectron }, testInfo) => {
    test.setTimeout(120_000);
    const { collector } = privacyRuntime;
    const markdownPath = join(workspace.dir, TABLE_PROOF_NAME, TABLE_PROOF_NAME + '.md');
    const disk = () => {
      const markdown = readFileSync(markdownPath, 'utf8');
      const payloads = new Map(
        notebookPayloadPathsFromMarkdown(markdown).map((path) => [
          path,
          readFileSync(join(dirname(markdownPath), path), 'utf8'),
        ])
      );
      const parsed = parseNotebookMarkdown({ markdown, payloads });
      const node = parsed.content.content?.find((node) => node.attrs?.refId === TABLE_PROOF_REF);
      if (!node?.attrs?.data) throw new Error('Native table disappeared from canonical Markdown');
      return node.attrs.data as TableData;
    };
    await acceptUsageAnalyticsInSettings(page);
    await page.evaluate(async (root) => {
      const bridge = window.__test as typeof window.__test & {
        setAnalyticsConsent(value: boolean): Promise<boolean>;
        mountFolderInPlace(path: string): Promise<void>;
      };
      await bridge.mountFolderInPlace(root);
    }, workspace.dir);
    const open = async (target: Page) => {
      await waitForWorkspaceReconcileIdle(target, workspace.dir);
      const file = target
        .locator('[data-testid="file-tree-item"]')
        .filter({ hasText: TABLE_PROOF_NAME })
        .first();
      await dblclickOpenableFileTreeRow(file);
      await expect(target.locator('.ProseMirror')).toContainText('F28_PRIVATE_NOTEBOOK_TEXT');
      await expect(target.getByTestId('table-grid')).toHaveCount(1);
    };
    const closeTabs = async (target: Page) => {
      for (const name of ['F28_PRIVATE_TABLE_NAME', TABLE_PROOF_NAME]) {
        const tab = target.getByRole('tab', { name: new RegExp(name) });
        if (await tab.count()) {
          await tab.hover();
          await tab.locator('[data-testid^="tab-close-"]').click();
          await expect(tab).toHaveCount(0);
        }
      }
      await expect(
        target.getByRole('dialog', { name: 'Do you want to save changes?' })
      ).toHaveCount(0);
    };
    await open(page);
    const sdkState = () =>
      page.evaluate(() => {
        const bridge = window.__test as typeof window.__test & {
          analyticsPreidentity(): F27PreidentityOwner | null;
        };
        return bridge.analyticsPreidentity()?.read() ?? null;
      });
    const joined: Array<Record<string, unknown>> = [];
    for (const surface of ['inline', 'expanded'] as const) {
      if (surface === 'expanded') {
        await page
          .locator('[data-embed-type="table"]')
          .getByRole('button', { name: 'Open in panel' })
          .click();
        await expect(page.getByRole('tab', { name: 'F28_PRIVATE_TABLE_NAME' })).toBeVisible();
      }
      const grid = page.getByTestId('table-grid').filter({ visible: true }).last();
      const position = surface === 'inline' ? '0,1' : '1,0';
      const value = surface === 'inline' ? '=SUM(A1:A2)' : '7';
      await expect.poll(sdkState).toMatchObject({ ready: true, consentClass: 'on' });
      const stateBeforeEdit = await sdkState();
      const cursor = collector.cursor();
      const cell = grid.locator(`[data-cell-position="${position}"]`);
      await cell.dblclick();
      await cell.locator('input').fill(value);
      await cell.locator('input').press('Enter');
      await expect(grid.locator('[data-cell-position="0,1"]')).toHaveText(
        surface === 'inline' ? '15' : '17'
      );
      const accepted = await collector
        .waitForAcceptedEvent(
          (event) =>
            event.event === 'workflow_action_observed' &&
            event.properties?.outcome_kind === 'table_edit_accepted' &&
            event.properties.table_surface === surface,
          { after: cursor, timeoutMs: 15_000 }
        )
        .catch(async (error) => {
          try {
            await testInfo.attach('F28-table-analytics-failure-state', {
              body: JSON.stringify({
                surface,
                stateBeforeEdit,
                stateAfterEdit: await sdkState(),
                events: collector.eventsSince(cursor).map((event) => ({
                  event: event.event,
                  outcome: event.properties?.outcome_kind,
                  surface: event.properties?.table_surface,
                })),
              }),
              contentType: 'application/json',
            });
          } catch (diagnosticError) {
            console.error('F28 analytics diagnostic failed', diagnosticError);
          }
          throw error;
        });
      const actionId = accepted.properties?.action_id;
      const revision = accepted.properties?.artifact_correlation_id;
      expect(actionId).toMatch(/^[0-9a-f-]{36}$/u);
      expect(revision).toMatch(/^[0-9a-f-]{36}$/u);
      const committed = await collector.waitForAcceptedEvent(
        (event) =>
          event.event === 'workflow_action_observed' &&
          event.properties?.outcome_kind === 'table_save_committed' &&
          event.properties.action_id === actionId &&
          event.properties.artifact_correlation_id === revision,
        { after: cursor, timeoutMs: 15_000 }
      );
      expect(committed.properties).toMatchObject({
        table_operation: 'edit',
        table_surface: surface,
        table_rows: 2,
        table_columns: 2,
        table_calculation_result: 'evaluated',
        success: true,
      });
      expect(Number(committed.properties?.occurred_at_ms)).toBeGreaterThanOrEqual(
        Number(accepted.properties?.occurred_at_ms)
      );
      expect(disk().cells?.[0][1].value).toBe('=SUM(A1:A2)');
      expect(disk().cells?.[1][0].value).toBe(surface === 'inline' ? '5' : '7');
      expect(disk().columnLabels).toEqual(TABLE_PROOF_DATA.columnLabels);
      expect(disk().columnWidths).toEqual(TABLE_PROOF_DATA.columnWidths);
      expect(disk().rowHeights).toEqual(TABLE_PROOF_DATA.rowHeights);
      const reopenTraceTimes = { beforeClose: Date.now(), beforeOpen: 0 };
      await closeTabs(page);
      const beforeReopen = collector.cursor();
      reopenTraceTimes.beforeOpen = Date.now();
      await open(page);
      const reopened = await collector
        .waitForAcceptedEvent(
          (event) =>
            event.event === 'workflow_action_observed' &&
            event.properties?.outcome_kind === 'reopened_confirmed' &&
            event.properties.action_id === actionId &&
            event.properties.artifact_correlation_id === revision,
          { after: beforeReopen, timeoutMs: 15_000 }
        )
        .catch(async (error) => {
          try {
            const receipts = await page.evaluate(
              async ({ actionId, revision }) => {
                const api = (
                  window as unknown as {
                    electronAPI: { db: { select<T>(sql: string, params: unknown[]): Promise<T> } };
                  }
                ).electronAPI;
                const prefix = 'table_notebook_reopen_v1:';
                const rows = await api.db.select<Array<{ value: string }>>(
                  'SELECT value FROM settings WHERE substr(key, 1, ?) = ? LIMIT 256',
                  [prefix.length, prefix]
                );
                return rows.map(({ value }) => {
                  const receipt = JSON.parse(value) as Record<string, unknown>;
                  return {
                    phase: receipt.phase,
                    actionMatches: receipt.operationId === actionId,
                    revisionMatches: receipt.revisionId === revision,
                  };
                });
              },
              { actionId, revision }
            );
            await testInfo.attach('F28-independent-reopen-failure-state', {
              body: JSON.stringify({
                surface,
                reopenTraceTimes,
                receipts,
                settings: await readSettings(page),
                sdkState: await sdkState(),
                events: collector.eventsSince(cursor).map((event) => ({
                  event: event.event,
                  outcome: event.properties?.outcome_kind,
                  actionMatches: event.properties?.action_id === actionId,
                  revisionMatches: event.properties?.artifact_correlation_id === revision,
                })),
              }),
              contentType: 'application/json',
            });
          } catch (diagnosticError) {
            console.error('F28 independent reopen diagnostic failed', diagnosticError);
          }
          throw error;
        });
      expect(reopened.properties?.success).toBe(true);
      joined.push({
        surface,
        actionId,
        revision,
        commitAcknowledged: true,
        independentReadbackAcknowledged: true,
      });
    }
    page = await relaunchElectron();
    await open(page);
    await expect(page.getByTestId('table-grid').locator('[data-cell-position="0,1"]')).toHaveText(
      '17'
    );
    expect(disk().cells?.[0][1].value).toBe('=SUM(A1:A2)');
    expect(disk().columnLabels).toEqual(TABLE_PROOF_DATA.columnLabels);
    expect(disk().columnWidths).toEqual(TABLE_PROOF_DATA.columnWidths);
    expect(disk().rowHeights).toEqual(TABLE_PROOF_DATA.rowHeights);
    expect(
      collector.findLeaks([
        TABLE_PROOF_REF,
        TABLE_PROOF_NAME,
        'F28_PRIVATE_TABLE_NAME',
        'F28_PRIVATE_LEFT',
        'F28_PRIVATE_RIGHT',
        'F28_PRIVATE_NOTEBOOK_TEXT',
        '=SUM(A1:A2)',
        markdownPath,
      ])
    ).toEqual([]);
    await testInfo.attach('F28-native-table-sdk-readback.json', {
      body: JSON.stringify({
        joined,
        rawFormulaPreserved: true,
        metadataPreserved: true,
        realRestartReadback: true,
      }),
      contentType: 'application/json',
    });
  }
);

type NativeOrfDisplaySurface = 'sequence_canvas' | 'sequence_tracks' | 'plasmid_map';
type NativeOrfDisplayFixture = Readonly<{
  fileName: string;
  path: string;
  sequence: string;
  count: number;
}>;
type NativeOrfDisplayCustody = Readonly<{
  worker: typeof Worker;
  restore: () => void;
}>;

function writeNativeOrfDisplayFixture(
  root: string,
  fileName: string,
  sequence: string
): NativeOrfDisplayFixture {
  const path = join(root, fileName);
  writeFileSync(
    path,
    [
      `LOCUS       contained-orf-display ${sequence.length} bp    DNA     linear   SYN 30-OCT-2026`,
      'FEATURES             Location/Qualifiers',
      'ORIGIN',
      `        1 ${sequence}`,
      '//',
      '',
    ].join('\n'),
    { flag: 'wx' }
  );
  return { fileName, path, sequence, count: findORFs(sequence, 100, { geneticCode: 1 }).length };
}

function expectedNativeOrfCountBucket(count: number): string {
  if (count === 0) return '0';
  if (count === 1) return '1';
  if (count <= 5) return '2_5';
  if (count <= 20) return '6_20';
  if (count <= 100) return '21_100';
  return '100_plus';
}

function visibleOrfControl(page: Page, testId: string) {
  return page.locator(`[data-testid=${JSON.stringify(testId)}]:visible`);
}

async function openNativeOrfDisplayFile(
  page: Page,
  fixture: NativeOrfDisplayFixture
): Promise<void> {
  await dblclickOpenableFileTreeRow(fileTreeItemByName(page, fixture.fileName));
  const documentId = await resolveSequenceDocumentId(page, fixture.path, 'registered');
  await expect(page.locator('[data-testid="sequence-loaded"]:visible')).toHaveAttribute(
    'data-document-id',
    documentId
  );
}

async function setNativeOrfVisibility(page: Page, visible: boolean): Promise<void> {
  const toggle = visibleOrfControl(page, 'toolbar-toggle-orfs');
  if (!(await toggle.isVisible())) await visibleOrfControl(page, 'toolbar-view-gear').click();
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('data-active')) !== String(visible)) await toggle.click();
  await expect(toggle).toHaveAttribute('data-active', String(visible));
  await visibleOrfControl(page, 'toolbar-view-gear').click();
  await expect
    .poll(() => page.evaluate(() => localStorage.getItem('waypoint-orf-visible')))
    .toBe(String(visible));
  if (!visible) await expect(visibleOrfControl(page, 'orf-detection-status')).toHaveCount(0);
}

async function selectNativeOrfSurface(page: Page, surface: NativeOrfDisplaySurface): Promise<void> {
  const activeLayout = page.locator('[data-testid="sequence-map-surface-layout"]:visible');
  const target = surface === 'plasmid_map' ? 'map' : 'sequence';
  const selected = visibleOrfControl(page, `sequence-renderer-visibility-${target}`);
  if (!(await selected.isVisible())) await visibleOrfControl(page, 'toolbar-view-gear').click();
  await selected.click();
  await expect(selected).toHaveAttribute('aria-pressed', 'true');
  const other = target === 'map' ? 'sequence' : 'map';
  await expect(visibleOrfControl(page, `sequence-renderer-visibility-${other}`)).toHaveAttribute(
    'aria-pressed',
    'false'
  );
  if (await visibleOrfControl(page, 'toolbar-toggle-orfs').isVisible())
    await visibleOrfControl(page, 'toolbar-view-gear').click();
  if (surface === 'sequence_tracks') {
    await visibleOrfControl(page, 'sequence-view-mode-tracks').click();
    await expect(visibleOrfControl(page, 'sequence-view-mode-tracks')).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(
      activeLayout.getByTestId('sequence-viewer-container').getByTestId('sequence-viewer-1d')
    ).toBeVisible();
  } else if (surface === 'sequence_canvas') {
    await expect(visibleOrfControl(page, 'sequence-wrap-mode')).toBeVisible();
    await expect(activeLayout.getByTestId('sequence-viewer-1d')).toHaveCount(0);
  }
  await expect(page.getByTestId('shared-sequence-read-viewer')).toHaveCount(0);
  const read = () =>
    activeLayout.evaluate((layout, mapOnly) => {
      const pane = layout.querySelector<HTMLElement>('[data-testid="sequence-viewer-container"]');
      const map = layout.querySelector<HTMLElement>('[data-testid="sequence-minimap"]');
      const paneWidth = pane?.getBoundingClientRect().width ?? 0;
      const mapWidth = map?.getBoundingClientRect().width ?? 0;
      const mapHeight = map?.getBoundingClientRect().height ?? 0;
      const minimapType = map?.getAttribute('data-minimap-type') ?? null;
      return {
        qualified: mapOnly
          ? paneWidth === 0 && mapWidth > 0 && mapHeight > 0
          : paneWidth > 0 && minimapType === 'hidden',
        paneWidth,
        mapWidth,
        mapHeight,
        minimapType,
      };
    }, surface === 'plasmid_map');
  let observed: Record<string, unknown> = {};
  try {
    await expect
      .poll(async () => {
        observed = await read();
        return observed;
      })
      .toMatchObject({ qualified: true });
  } catch (error) {
    await test.info().attach('native-orf-surface-last-observation', {
      body: JSON.stringify({ surface, observed }),
      contentType: 'application/json',
    });
    throw error;
  }
}

async function waitForNativeOrfPaint(
  page: Page,
  surface: NativeOrfDisplaySurface,
  count: number
): Promise<Record<string, unknown>> {
  const activeLayout = page.locator('[data-testid="sequence-map-surface-layout"]:visible');
  const read = () =>
    activeLayout.evaluate(
      (layout, { surface, count }) => {
        const target = window as typeof window & {
          __canvasContentReport?: {
            totalForwardOrfs: number;
            totalReverseOrfs: number;
          };
          __sequenceViewerDiagnostics?: {
            frameState(): {
              orfs: readonly ORF[];
              acknowledged: {
                rows: Array<{
                  forwardOrfs?: readonly ORF[];
                  reverseOrfs?: readonly ORF[];
                }>;
              } | null;
            };
            viewportAnchor(): {
              paintedAt: number;
              ackMatchesDisplayedLayout: boolean;
              presentationPending: boolean;
            };
          };
          __test?: {
            sequenceViewer1D?: { getScrollState(): { clientWidth: number; pxPerBase: number } };
          };
          __webglRendererByProduct?: {
            sequence?: { hasDrawnOrfs(): boolean; getRendererDebugSnapshot(): unknown };
          };
          __webglGenome?: { orfs?: readonly unknown[] };
        };
        if (surface === 'sequence_canvas') {
          const canvas = layout.querySelector<HTMLCanvasElement>(
            'canvas[data-testid="sequence-canvas-main"]'
          );
          const report = target.__canvasContentReport;
          const viewport = target.__sequenceViewerDiagnostics?.viewportAnchor();
          const protocol = window.location.protocol;
          const canvasWidth = canvas?.width ?? 0;
          const canvasHeight = canvas?.height ?? 0;
          const canvasRect = canvas?.getBoundingClientRect();
          const orfFragmentCount = report
            ? report.totalForwardOrfs + report.totalReverseOrfs
            : null;
          const frame = target.__sequenceViewerDiagnostics?.frameState();
          const key = (orf: ORF) =>
            JSON.stringify([orf.start, orf.end, orf.strand, orf.frame, orf.segments ?? []]);
          const modelKeys = new Set(frame?.orfs.map(key));
          const presentedKeys = new Set(
            frame?.acknowledged?.rows.flatMap((row) =>
              [...(row.forwardOrfs ?? []), ...(row.reverseOrfs ?? [])].map(key)
            )
          );
          const presentedModelMatched =
            frame !== undefined &&
            frame.acknowledged !== null &&
            frame.orfs.length === count &&
            modelKeys.size === count &&
            presentedKeys.size === count &&
            [...modelKeys].every((modelKey) => presentedKeys.has(modelKey));
          return {
            qualified:
              protocol === 'file:' &&
              canvasWidth > 0 &&
              canvasHeight > 0 &&
              (canvasRect?.width ?? 0) > 0 &&
              (canvasRect?.height ?? 0) > 0 &&
              (viewport?.paintedAt ?? 0) > 0 &&
              presentedModelMatched &&
              (count === 0 ? orfFragmentCount === 0 : (orfFragmentCount ?? 0) >= count) &&
              viewport?.ackMatchesDisplayedLayout === true &&
              viewport.presentationPending === false,
            protocol,
            canvasWidth,
            canvasHeight,
            visibleCanvasWidth: canvasRect?.width ?? 0,
            visibleCanvasHeight: canvasRect?.height ?? 0,
            paintedAt: viewport?.paintedAt ?? null,
            orfFragmentCount,
            modelOrfCount: frame?.orfs.length ?? null,
            presentedOrfCount: presentedKeys.size,
            presentedModelMatched,
            currentLayoutAcknowledged: viewport?.ackMatchesDisplayedLayout ?? false,
            presentationPending: viewport?.presentationPending ?? true,
          };
        }
        if (surface === 'sequence_tracks') {
          const viewer = layout.querySelector<HTMLElement>(
            '[data-testid="sequence-viewer-container"] [data-testid="sequence-viewer-1d"]'
          );
          const canvas = viewer?.querySelector<HTMLCanvasElement>('canvas');
          const state = target.__test?.sequenceViewer1D?.getScrollState();
          return {
            qualified:
              canvas !== null &&
              canvas !== undefined &&
              canvas.width > 0 &&
              canvas.height > 0 &&
              (viewer?.getBoundingClientRect().width ?? 0) > 0 &&
              (state?.clientWidth ?? 0) > 0 &&
              (state?.pxPerBase ?? 0) > 0,
            realOneDCanvas: Boolean(canvas && canvas.width > 0 && canvas.height > 0),
            currentViewport: Boolean(state && state.clientWidth > 0 && state.pxPerBase > 0),
          };
        }
        const renderer = target.__webglRendererByProduct?.sequence;
        const snapshot = renderer?.getRendererDebugSnapshot();
        const track =
          snapshot && typeof snapshot === 'object' && 'orfTrack' in snapshot
            ? snapshot.orfTrack
            : null;
        const trackCount =
          track &&
          typeof track === 'object' &&
          'forwardOrfCount' in track &&
          'reverseOrfCount' in track &&
          typeof track.forwardOrfCount === 'number' &&
          typeof track.reverseOrfCount === 'number'
            ? track.forwardOrfCount + track.reverseOrfCount
            : null;
        const drawn = renderer?.hasDrawnOrfs() ?? false;
        const canvas = layout.querySelector<HTMLCanvasElement>(
          '[data-testid="sequence-minimap"] canvas'
        );
        return {
          qualified:
            Boolean(canvas && canvas.width > 0 && canvas.height > 0) &&
            renderer !== undefined &&
            target.__webglGenome?.orfs?.length === count &&
            trackCount === count &&
            drawn === count > 0,
          realSequenceProductRenderer: renderer !== undefined,
          actualOrfGeometryIssued: drawn,
          currentGenomeCountMatched: target.__webglGenome?.orfs?.length === count,
          actualTrackCountMatched: trackCount === count,
        };
      },
      { surface, count }
    );
  let observed: Record<string, unknown> = {};
  try {
    await expect
      .poll(async () => {
        observed = await read();
        return observed;
      })
      .toMatchObject({ qualified: true });
  } catch (error) {
    await test.info().attach('native-orf-paint-last-observation', {
      body: JSON.stringify({ surface, expectedOrfCount: count, observed }),
      contentType: 'application/json',
    });
    throw error;
  }
  return observed;
}

async function expectNativeOrfDisplayPair(
  collector: PostHogTestCollector,
  after: number,
  surface: NativeOrfDisplaySurface,
  source: 'worker' | 'cache',
  count: number
): Promise<CapturedPostHogEvent[]> {
  await collector.waitForAcceptedEvent(
    (event) =>
      event.event === 'sequence_orf_display_observed' &&
      event.properties?.action_phase === 'result' &&
      event.properties?.orf_display_surface === surface &&
      event.properties?.orf_display_source === source,
    { after }
  );
  await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 10_000 });
  const events = collector
    .eventsSince(after)
    .filter((event) =>
      ['sequence_orf_detection_observed', 'sequence_orf_display_observed'].includes(
        event.event ?? ''
      )
    );
  const detector = events.filter((event) => event.event === 'sequence_orf_detection_observed');
  const display = events.filter((event) => event.event === 'sequence_orf_display_observed');
  expect(detector).toHaveLength(2);
  expect(display).toHaveLength(2);
  const start = detector.find((event) => event.properties?.action_phase === 'start')?.properties;
  const end = detector.find((event) => event.properties?.action_phase === 'result')?.properties;
  expect(start).toBeDefined();
  expect(end).toMatchObject({
    action_id: start?.action_id,
    app_session_id: start?.app_session_id,
    episode_correlation_id: start?.episode_correlation_id,
    orf_detection_source: source,
    orf_detection_result: count > 0 ? 'results' : 'empty',
    orf_detection_result_count_bucket: expectedNativeOrfCountBucket(count),
    success: true,
  });
  const childStart = display.find(
    (event) => event.properties?.action_phase === 'start'
  )?.properties;
  const childEnd = display.find((event) => event.properties?.action_phase === 'result')?.properties;
  expect(childStart).toMatchObject({
    action_phase: 'start',
    parent_action_id: start?.action_id,
    app_session_id: start?.app_session_id,
    episode_correlation_id: start?.episode_correlation_id,
    workflow: 'content',
    workflow_action: 'view',
    orf_display_source: source,
    orf_display_result_count_bucket: expectedNativeOrfCountBucket(count),
    orf_display_result: 'pending',
    orf_display_surface: 'pending',
  });
  expect(childEnd).toMatchObject({
    action_id: childStart?.action_id,
    parent_action_id: start?.action_id,
    app_session_id: start?.app_session_id,
    episode_correlation_id: start?.episode_correlation_id,
    workflow: 'content',
    workflow_action: 'view',
    orf_display_result: count > 0 ? 'drawn' : 'empty',
    orf_display_surface: surface,
    orf_display_source: source,
    orf_display_result_count_bucket: expectedNativeOrfCountBucket(count),
    success: true,
    telemetry_actor: 'canary',
    telemetry_canary_id: CANARY_ID,
    event_version: 1,
  });
  expect(childStart?.action_id).toMatch(/^[0-9a-f-]{36}$/);
  expect(childStart?.action_id).not.toBe(start?.action_id);
  expect(childEnd?.effect_id).toMatch(/^[0-9a-f-]{36}$/);
  expect(childEnd?.effect_id).not.toBe(childStart?.action_id);
  expect(childEnd?.duration_ms).toBeGreaterThanOrEqual(0);
  for (const event of events) {
    const properties = event.properties ?? {};
    await collector.waitForAcceptedEvent(
      (accepted) =>
        accepted.event === event.event &&
        accepted.properties?.action_id === properties.action_id &&
        accepted.properties?.action_phase === properties.action_phase,
      { after }
    );
    if (event.event === 'sequence_orf_display_observed')
      expect(
        Object.keys(properties)
          .filter((key) => key.startsWith('orf_display_'))
          .sort()
      ).toEqual([
        'orf_display_result',
        'orf_display_result_count_bucket',
        'orf_display_source',
        'orf_display_surface',
      ]);
    for (const key of [
      'sequence',
      'geneticCodeKey',
      'orf',
      'orfs',
      'path',
      'filename',
      'result_count',
      'error_message',
      'value_delivered',
      'usable_result',
    ])
      expect(properties).not.toHaveProperty(key);
  }
  expect(
    collector.eventsSince(after).filter((event) => event.event === 'meaningful_activity_completed')
  ).toHaveLength(0);
  return events;
}

const nativeOrfDisplayCases = [
  {
    surface: 'sequence_canvas',
    title:
      'real-Electron ORF Canvas display joins worker, cache and empty models while revocation stops telemetry',
  },
  {
    surface: 'sequence_tracks',
    title: 'real-Electron ORF Tracks display uses a real assembly and joins its detector parent',
  },
  {
    surface: 'plasmid_map',
    title:
      'real-Electron ORF map display qualifies its current installed genome and valid empty reuse',
  },
] as const;

type NativeOrfDelayedReplyControl = {
  requests: Array<{ fixture: 'old' | 'current'; jobId: number }>;
  held: { jobId: number; count: number; trustedAtCapture: boolean } | null;
  released: {
    jobId: number;
    count: number;
    sameResultObject: boolean;
    trustedOnReplay: boolean;
  } | null;
  release(): void;
  restore(): void;
};

test.describe('native ORF display observation', () => {
  test.use({ consentRegime: 'opt_out' });

  for (const { surface, title } of nativeOrfDisplayCases) {
    test(title, async ({ workspace, electronApp: app, privacyRuntime }, testInfo) => {
      test.setTimeout(120_000);
      const { collector, startupCursor } = privacyRuntime;
      const sequence = 'atg'.repeat(40) + 'taa';
      const positive = writeNativeOrfDisplayFixture(
        workspace.dir,
        'native-orf-display-results.gb',
        sequence
      );
      const empty = writeNativeOrfDisplayFixture(
        workspace.dir,
        'native-orf-display-empty.gb',
        'atgaaataa'
      );
      expect(positive.count).toBe(1);
      expect(empty.count).toBe(0);
      const filesBefore = [positive, empty].map((fixture) => ({
        path: fixture.path,
        bytes: readFileSync(fixture.path),
      }));
      const sentinels = [
        positive.fileName,
        empty.fileName,
        positive.sequence,
        positive.sequence.toUpperCase(),
        empty.sequence,
        empty.sequence.toUpperCase(),
        PRIVATE_SEQUENCE,
      ];
      const page = await app.firstWindow();
      const observed: CapturedPostHogEvent[] = [];
      const physical: Array<Record<string, unknown>> = [];
      let assemblyPath: string | undefined;
      let assemblyBefore: Buffer | undefined;
      let assemblyTitle: string | undefined;
      try {
        await page.waitForSelector('[data-testid="files-button"]', { timeout: 30_000 });
        await page.waitForFunction(
          () =>
            typeof (window as unknown as { __test?: { mountFolderInPlace?: unknown } }).__test
              ?.mountFolderInPlace === 'function'
        );
        await page.evaluate(() => {
          const target = window as typeof window & {
            __webglExposeForTests?: boolean;
            __orfDetectorEvents?: Array<Record<string, unknown>>;
            __nativeOrfDisplayCustody?: NativeOrfDisplayCustody;
          };
          if (target.__nativeOrfDisplayCustody)
            throw new Error('Native ORF display diagnostic custody is occupied');
          const expose = Object.getOwnPropertyDescriptor(target, '__webglExposeForTests');
          const events = Object.getOwnPropertyDescriptor(target, '__orfDetectorEvents');
          const visible = localStorage.getItem('waypoint-orf-visible');
          const minimum = localStorage.getItem('waypoint-orf-min-length');
          target.__nativeOrfDisplayCustody = {
            worker: window.Worker,
            restore() {
              if (expose) Object.defineProperty(target, '__webglExposeForTests', expose);
              else delete target.__webglExposeForTests;
              if (events) Object.defineProperty(target, '__orfDetectorEvents', events);
              else delete target.__orfDetectorEvents;
              if (visible === null) localStorage.removeItem('waypoint-orf-visible');
              else localStorage.setItem('waypoint-orf-visible', visible);
              if (minimum === null) localStorage.removeItem('waypoint-orf-min-length');
              else localStorage.setItem('waypoint-orf-min-length', minimum);
            },
          };
          target.__webglExposeForTests = true;
          target.__orfDetectorEvents = [];
          localStorage.setItem('waypoint-orf-visible', 'false');
          localStorage.setItem('waypoint-orf-min-length', '100');
        });
        await page.evaluate(async (root) => {
          const bridge = window as unknown as {
            __test: { mountFolderInPlace(root: string): Promise<void> };
          };
          await bridge.__test.mountFolderInPlace(root);
        }, workspace.dir);
        await acceptUsageAnalyticsInSettings(page);
        await collector.waitForAcceptedEvent('app_session_started', { after: startupCursor });
        let expectedCount = positive.count;
        let activeFileName = positive.fileName;
        if (surface === 'sequence_tracks') {
          const assembly = await injectReadyAssembly(
            page,
            'realAssemblyGibsonPcrPcr',
            workspace.dir
          );
          assemblyTitle = assembly.name;
          const design = await page.evaluate((id): SequenceDesign => {
            const bridge = window as unknown as {
              __test: { getDesignStore(): { designs: Record<string, SequenceDesign> } };
            };
            const current = bridge.__test.getDesignStore().designs[id];
            if (!current) throw new Error('Owned native assembly fixture is unavailable');
            return current;
          }, assembly.id);
          const composed = getComposedSequenceForDesign(design);
          const expected = findORFs(composed, 100, { geneticCode: 1 });
          expectedCount = expected.length;
          expect(
            expectedCount,
            'the fixed real assembly must independently contain ORFs'
          ).toBeGreaterThan(0);
          const first = expected[0];
          if (!first) throw new Error('Canonical assembly ORF precondition is empty');
          sentinels.push(composed, composed.toUpperCase());
          assemblyPath = join(
            workspace.dir,
            `realAssemblyGibsonPcrPcr-${assembly.id}.wpdesign.json`
          );
          await selectNativeOrfSurface(page, surface);
          await visibleOrfControl(page, 'sequence-pane-zoom-slider').fill('100');
          await page.waitForFunction(
            () =>
              typeof (
                window as unknown as {
                  __test?: { sequenceViewer1D?: { scrollToBpImmediate?: unknown } };
                }
              ).__test?.sequenceViewer1D?.scrollToBpImmediate === 'function'
          );
          await page.evaluate(
            (bp) => {
              const bridge = window as unknown as {
                __test: { sequenceViewer1D: { scrollToBpImmediate(bp: number): void } };
              };
              bridge.__test.sequenceViewer1D.scrollToBpImmediate(bp);
            },
            Math.max(1, first.start + 1)
          );
          await expect
            .poll(() =>
              page.evaluate((id) => {
                const bridge = window as unknown as {
                  __test: { hasPendingDesignArtifactMirror(id: string): boolean };
                };
                return bridge.__test.hasPendingDesignArtifactMirror(id);
              }, assembly.id)
            )
            .toBe(false);
          assemblyBefore = readFileSync(assemblyPath);
        } else {
          await page.getByTestId('files-button').click();
          if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true')
            await page.getByTestId('files-button').click();
          const root = page.locator(`[data-workspace-root-path=${JSON.stringify(workspace.dir)}]`);
          const rootRow = root.getByRole('treeitem').first();
          await expect(rootRow).toBeVisible();
          if ((await rootRow.getAttribute('aria-expanded')) !== 'true') await rootRow.click();
          await openNativeOrfDisplayFile(page, positive);
          await selectNativeOrfSurface(page, surface);
        }
        const status = visibleOrfControl(page, 'orf-detection-status');
        await expect(status).toHaveCount(0);
        const firstCursor = collector.cursor();
        await setNativeOrfVisibility(page, true);
        await expect(status).toHaveAttribute('data-state', 'ready-results');
        await expect(status).toHaveText(
          `${expectedCount} ${expectedCount === 1 ? 'open reading frame' : 'open reading frames'}`
        );
        physical.push(await waitForNativeOrfPaint(page, surface, expectedCount));
        observed.push(
          ...(await expectNativeOrfDisplayPair(
            collector,
            firstCursor,
            surface,
            'worker',
            expectedCount
          ))
        );
        await testInfo.attach(`native-${surface}-current-canvas`, {
          body: await page.screenshot(),
          contentType: 'image/png',
        });
        await setNativeOrfVisibility(page, false);
        const cacheCursor = collector.cursor();
        await setNativeOrfVisibility(page, true);
        await expect(status).toHaveAttribute('data-state', 'ready-results');
        physical.push(await waitForNativeOrfPaint(page, surface, expectedCount));
        observed.push(
          ...(await expectNativeOrfDisplayPair(
            collector,
            cacheCursor,
            surface,
            'cache',
            expectedCount
          ))
        );
        const workerReadback = await page.evaluate(() => {
          const target = window as typeof window & {
            __orfDetectorEvents?: Array<Record<string, unknown>>;
            __nativeOrfDisplayCustody?: NativeOrfDisplayCustody;
          };
          const events = target.__orfDetectorEvents ?? [];
          return {
            nativeDetectorWorkerUnmodified:
              window.Worker === target.__nativeOrfDisplayCustody?.worker,
            detectorWorkerRequests: events.filter((event) => event.event === 'worker-detect-start')
              .length,
            actualPackedWorkerResults: events.filter(
              (event) => event.event === 'done' && event.source === 'worker-packed'
            ).length,
          };
        });
        expect(workerReadback).toMatchObject({
          nativeDetectorWorkerUnmodified: true,
          detectorWorkerRequests: 1,
          actualPackedWorkerResults: 1,
        });
        const repeatCursor = collector.cursor();
        const zoom = visibleOrfControl(page, 'sequence-pane-zoom-slider');
        if (surface !== 'plasmid_map') {
          await zoom.press('ArrowLeft');
          await zoom.press('ArrowRight');
        } else {
          await page
            .locator('[data-testid="sequence-map-surface-layout"]:visible')
            .getByTestId('sequence-minimap')
            .getByTestId('map-pane-zoom-slider')
            .press('ArrowRight');
        }
        await waitForNativeOrfPaint(page, surface, expectedCount);
        await collector.expectNoEvent('sequence_orf_display_observed', {
          after: repeatCursor,
          quietMs: 1_000,
        });
        if (surface !== 'sequence_tracks') {
          await setNativeOrfVisibility(page, false);
          await openNativeOrfDisplayFile(page, empty);
          activeFileName = empty.fileName;
          await selectNativeOrfSurface(page, surface);
          const emptyCursor = collector.cursor();
          await setNativeOrfVisibility(page, true);
          await expect(status).toHaveAttribute('data-state', 'ready-empty');
          await expect(status).toHaveText('No open reading frames at this minimum length.');
          physical.push(await waitForNativeOrfPaint(page, surface, 0));
          observed.push(
            ...(await expectNativeOrfDisplayPair(collector, emptyCursor, surface, 'worker', 0))
          );
          await setNativeOrfVisibility(page, false);
          const emptyCacheCursor = collector.cursor();
          await setNativeOrfVisibility(page, true);
          await expect(status).toHaveAttribute('data-state', 'ready-empty');
          physical.push(await waitForNativeOrfPaint(page, surface, 0));
          observed.push(
            ...(await expectNativeOrfDisplayPair(collector, emptyCacheCursor, surface, 'cache', 0))
          );
          expectedCount = 0;
        }
        await openSettings(page);
        await page.getByTestId('settings-nav-about').click();
        const consent = page
          .getByTestId('settings-section-privacy')
          .getByRole('switch', { name: 'Share usage analytics and crash reports' });
        await expect(consent).toHaveAttribute('aria-checked', 'true');
        await consent.click();
        await expect.poll(() => readSettings(page)).toMatchObject({ analytics_consent: 'false' });
        await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 10_000 });
        const revokedCursor = collector.trafficCursor();
        await page.getByTestId('files-button').click();
        if (surface !== 'sequence_tracks') {
          await openNativeOrfDisplayFile(
            page,
            activeFileName === empty.fileName ? empty : positive
          );
        } else {
          if (!assemblyTitle) throw new Error('Owned assembly tab identity was lost');
          await page.getByRole('tab', { name: assemblyTitle }).click();
        }
        await selectNativeOrfSurface(page, surface);
        await setNativeOrfVisibility(page, false);
        await setNativeOrfVisibility(page, true);
        await expect(status).toHaveAttribute(
          'data-state',
          expectedCount > 0 ? 'ready-results' : 'ready-empty'
        );
        physical.push(await waitForNativeOrfPaint(page, surface, expectedCount));
        await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 10_000 });
        expect(collector.trafficSince(revokedCursor)).toHaveLength(0);
        expect(collector.findLeaks(sentinels)).toEqual([]);
        for (const file of filesBefore)
          expect(
            readFileSync((await waitForPackagedSequence(workspace.dir, file.path)).product)
          ).toEqual(file.bytes);
        if (assemblyPath && assemblyBefore)
          expect(readFileSync(assemblyPath)).toEqual(assemblyBefore);
        const runtime = await withElectronMainContextRetry(() =>
          app.evaluate(({ app }) => ({ version: app.getVersion(), mainPid: process.pid }))
        );
        await testInfo.attach('native-orf-display-observation', {
          body: Buffer.from(
            JSON.stringify({
              runtime,
              surface,
              events: observed,
              physical,
              ...workerReadback,
              parentChildJoinsVerified: true,
              cacheReadmissionCompleted: true,
              validEmptyAndCacheVerified: surface !== 'sequence_tracks',
              physicalResultAfterRevocation: true,
              requestsAfterRevocation: 0,
              fixtureBytesUnchanged: true,
              softwareWebGLLimit: true,
              canvasDrawingWorkerQualified: false,
              controlledOldFrameOrDelayedGenomeNegativeQualified: false,
              compositorOrScientificUsefulnessQualified: false,
            })
          ),
          contentType: 'application/json',
        });
      } catch (error) {
        privacyRuntime.primary ??= { error };
        throw error;
      } finally {
        if (!page.isClosed())
          await page.evaluate(() => {
            const target = window as typeof window & {
              __nativeOrfDisplayCustody?: NativeOrfDisplayCustody;
            };
            target.__nativeOrfDisplayCustody?.restore();
            delete target.__nativeOrfDisplayCustody;
          });
      }
    });
  }
  test('real-Electron ORF source replacement rejects a held real worker result after current empty display', async ({
    workspace,
    electronApp: app,
    privacyRuntime,
  }, testInfo) => {
    const { collector, startupCursor } = privacyRuntime;
    const old = writeNativeOrfDisplayFixture(
      workspace.dir,
      'native-orf-delayed-old.gb',
      'atg'.repeat(40) + 'taa'
    );
    const current = writeNativeOrfDisplayFixture(
      workspace.dir,
      'native-orf-delayed-current.gb',
      'atgaaataa'
    );
    expect(old.count).toBe(1);
    expect(current.count).toBe(0);
    const filesBefore = [old, current].map((fixture) => ({
      path: fixture.path,
      bytes: readFileSync(fixture.path),
    }));
    const sentinels = [old.fileName, current.fileName, old.sequence, current.sequence];
    const page = await app.firstWindow();
    try {
      await page.waitForSelector('[data-testid="files-button"]', { timeout: 30_000 });
      await page.waitForFunction(
        () =>
          typeof (window as unknown as { __test?: { mountFolderInPlace?: unknown } }).__test
            ?.mountFolderInPlace === 'function'
      );
      await page.evaluate(
        ({ oldSequence, currentSequence }) => {
          const target = window as typeof window & {
            __nativeOrfDelayedReply?: NativeOrfDelayedReplyControl;
            __webglExposeForTests?: boolean;
            __orfDetectorEvents?: Array<Record<string, unknown>>;
          };
          if (target.__nativeOrfDelayedReply)
            throw new Error('Native ORF reply custody is occupied');
          const NativeWorker = window.Worker;
          const expose = Object.getOwnPropertyDescriptor(target, '__webglExposeForTests');
          const events = Object.getOwnPropertyDescriptor(target, '__orfDetectorEvents');
          const visible = localStorage.getItem('waypoint-orf-visible');
          const minimum = localStorage.getItem('waypoint-orf-min-length');
          const requests = new WeakMap<Worker, number>();
          const listeners = new Map<Worker, (event: MessageEvent<unknown>) => void>();
          let held: { worker: Worker; event: MessageEvent<unknown> } | undefined;
          const state: NativeOrfDelayedReplyControl = {
            requests: [],
            held: null,
            released: null,
            release() {
              if (!held || !state.held || state.released)
                throw new Error('No owned old reply to release');
              const { worker, event } = held;
              const result = event.data;
              state.released = {
                jobId: state.held.jobId,
                count: state.held.count,
                sameResultObject: false,
                trustedOnReplay: true,
              };
              worker.dispatchEvent(event);
              state.released.sameResultObject = event.data === result;
              state.released.trustedOnReplay = event.isTrusted;
              held = undefined;
            },
            restore() {
              for (const [worker, listener] of listeners)
                worker.removeEventListener('message', listener);
              window.Worker = NativeWorker;
              if (expose) Object.defineProperty(target, '__webglExposeForTests', expose);
              else delete target.__webglExposeForTests;
              if (events) Object.defineProperty(target, '__orfDetectorEvents', events);
              else delete target.__orfDetectorEvents;
              if (visible === null) localStorage.removeItem('waypoint-orf-visible');
              else localStorage.setItem('waypoint-orf-visible', visible);
              if (minimum === null) localStorage.removeItem('waypoint-orf-min-length');
              else localStorage.setItem('waypoint-orf-min-length', minimum);
              held = undefined;
            },
          };
          target.__nativeOrfDelayedReply = state;
          target.__webglExposeForTests = true;
          target.__orfDetectorEvents = [];
          localStorage.setItem('waypoint-orf-visible', 'false');
          localStorage.setItem('waypoint-orf-min-length', '100');
          window.Worker = class extends NativeWorker {
            constructor(...args: ConstructorParameters<typeof Worker>) {
              super(...args);
              const intercept = (event: MessageEvent<unknown>) => {
                const response = event.data;
                if (
                  state.released ||
                  typeof response !== 'object' ||
                  response === null ||
                  !('type' in response) ||
                  response.type !== 'done' ||
                  !('jobId' in response) ||
                  typeof response.jobId !== 'number' ||
                  response.jobId !== requests.get(this)
                )
                  return;
                if (state.held) throw new Error('More than one old ORF reply');
                if (
                  !('packed' in response) ||
                  typeof response.packed !== 'object' ||
                  response.packed === null ||
                  !('starts' in response.packed) ||
                  !(response.packed.starts instanceof Int32Array)
                )
                  throw new Error('Expected the actual packed detector result');
                event.stopImmediatePropagation();
                state.held = {
                  jobId: response.jobId,
                  count: response.packed.starts.length,
                  trustedAtCapture: event.isTrusted,
                };
                held = { worker: this, event };
              };
              listeners.set(this, intercept);
              super.addEventListener('message', intercept);
            }
            postMessage(message: unknown, options?: StructuredSerializeOptions | Transferable[]) {
              if (
                typeof message === 'object' &&
                message !== null &&
                'type' in message &&
                message.type === 'detect' &&
                'sequence' in message &&
                'jobId' in message &&
                typeof message.jobId === 'number' &&
                'minLength' in message &&
                message.minLength === 100 &&
                'geneticCode' in message &&
                message.geneticCode === 1 &&
                (message.sequence === oldSequence || message.sequence === currentSequence)
              ) {
                const fixture = message.sequence === oldSequence ? 'old' : 'current';
                state.requests.push({ fixture, jobId: message.jobId });
                if (fixture === 'old') requests.set(this, message.jobId);
              }
              if (Array.isArray(options)) super.postMessage(message, options);
              else super.postMessage(message, options);
            }
          };
        },
        { oldSequence: old.sequence, currentSequence: current.sequence }
      );
      await page.evaluate(async (root) => {
        const bridge = window as unknown as {
          __test: { mountFolderInPlace(root: string): Promise<void> };
        };
        await bridge.__test.mountFolderInPlace(root);
      }, workspace.dir);
      await acceptUsageAnalyticsInSettings(page);
      await collector.waitForAcceptedEvent('app_session_started', { after: startupCursor });
      await page.getByTestId('files-button').click();
      if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true')
        await page.getByTestId('files-button').click();
      const root = page.locator(`[data-workspace-root-path=${JSON.stringify(workspace.dir)}]`);
      const rootRow = root.getByRole('treeitem').first();
      await expect(rootRow).toBeVisible();
      if ((await rootRow.getAttribute('aria-expanded')) !== 'true') await rootRow.click();
      await openNativeOrfDisplayFile(page, old);
      await selectNativeOrfSurface(page, 'sequence_canvas');
      const startCursor = collector.cursor();
      await setNativeOrfVisibility(page, true);
      const status = visibleOrfControl(page, 'orf-detection-status');
      await expect
        .poll(() =>
          page.evaluate(
            () =>
              (window as typeof window & { __nativeOrfDelayedReply: NativeOrfDelayedReplyControl })
                .__nativeOrfDelayedReply.held
          )
        )
        .toMatchObject({ count: 1, trustedAtCapture: true });
      await expect(status).toHaveAttribute('data-state', 'pending');
      const oldStart = await collector.waitForAcceptedEvent(
        (event) =>
          event.event === 'sequence_orf_detection_observed' &&
          event.properties?.action_phase === 'start',
        { after: startCursor }
      );
      const oldAction = oldStart.properties?.action_id;
      expect(oldAction).toMatch(/^[0-9a-f-]{36}$/);
      await collector.expectNoEvent('sequence_orf_display_observed', {
        after: startCursor,
        quietMs: 1_000,
      });
      await openNativeOrfDisplayFile(page, current);
      await selectNativeOrfSurface(page, 'sequence_canvas');
      await setNativeOrfVisibility(page, true);
      await expect(status).toHaveAttribute('data-state', 'ready-empty');
      await expect(status).toHaveText('No open reading frames at this minimum length.');
      const before = await waitForNativeOrfPaint(page, 'sequence_canvas', 0);
      const currentDisplay = await collector.waitForAcceptedEvent(
        (event) =>
          event.event === 'sequence_orf_display_observed' &&
          event.properties?.action_phase === 'result' &&
          event.properties?.orf_display_result === 'empty' &&
          event.properties?.orf_display_surface === 'sequence_canvas',
        { after: startCursor }
      );
      await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 10_000 });
      const currentAction = currentDisplay.properties?.parent_action_id;
      expect(currentAction).toMatch(/^[0-9a-f-]{36}$/);
      expect(currentAction).not.toBe(oldAction);
      const boundaryCursor = collector.cursor();
      const lifecycleBefore = await page.evaluate(
        () =>
          (window as typeof window & { __orfDetectorEvents?: Array<Record<string, unknown>> })
            .__orfDetectorEvents ?? []
      );
      expect(lifecycleBefore.filter((event) => event.event === 'done')).toMatchObject([
        { source: 'worker-packed', count: 0 },
      ]);
      expect(lifecycleBefore.filter((event) => event.event === 'commit')).toMatchObject([
        { count: 0 },
      ]);
      await page.evaluate(() =>
        (
          window as typeof window & { __nativeOrfDelayedReply: NativeOrfDelayedReplyControl }
        ).__nativeOrfDelayedReply.release()
      );
      await collector.expectNoEvent(
        (event) =>
          ['sequence_orf_detection_observed', 'sequence_orf_display_observed'].includes(
            event.event ?? ''
          ),
        { after: boundaryCursor, quietMs: 1_000 }
      );
      await expect(status).toHaveAttribute('data-state', 'ready-empty');
      await expect(status).toHaveText('No open reading frames at this minimum length.');
      const after = await waitForNativeOrfPaint(page, 'sequence_canvas', 0);
      const gate = await page.evaluate(() => {
        const target = window as typeof window & {
          __nativeOrfDelayedReply: NativeOrfDelayedReplyControl;
          __orfDetectorEvents?: Array<Record<string, unknown>>;
        };
        const state = target.__nativeOrfDelayedReply;
        return {
          requests: state.requests,
          held: state.held,
          released: state.released,
          lifecycle: target.__orfDetectorEvents ?? [],
        };
      });
      expect(gate.requests.map((request) => request.fixture)).toEqual(['old', 'current']);
      expect(gate.held).toMatchObject({ count: 1, trustedAtCapture: true });
      expect(gate.released).toEqual({
        jobId: gate.held?.jobId,
        count: 1,
        sameResultObject: true,
        trustedOnReplay: false,
      });
      expect(gate.lifecycle).toEqual(lifecycleBefore);
      const events = collector
        .eventsSince(startCursor)
        .filter((event) =>
          ['sequence_orf_detection_observed', 'sequence_orf_display_observed'].includes(
            event.event ?? ''
          )
        );
      const oldEvents = events.filter((event) => event.properties?.action_id === oldAction);
      expect(oldEvents).toHaveLength(2);
      expect(oldEvents.map((event) => event.properties?.action_phase)).toEqual(['start', 'cancel']);
      expect(['superseded', 'unmounted', 'view_hidden']).toContain(
        oldEvents[1].properties?.orf_detection_result
      );
      const currentEvents = events.filter((event) => event.properties?.action_id === currentAction);
      expect(currentEvents).toHaveLength(2);
      expect(currentEvents.map((event) => event.properties?.action_phase)).toEqual([
        'start',
        'result',
      ]);
      expect(currentEvents[1].properties).toMatchObject({
        orf_detection_source: 'worker',
        orf_detection_result: 'empty',
        orf_detection_result_count_bucket: '0',
        success: true,
        app_session_id: oldStart.properties?.app_session_id,
        episode_correlation_id: oldStart.properties?.episode_correlation_id,
      });
      const child = events.filter((event) => event.event === 'sequence_orf_display_observed');
      expect(child).toHaveLength(2);
      expect(child.map((event) => event.properties?.action_phase)).toEqual(['start', 'result']);
      expect(child[0].properties?.parent_action_id).toBe(currentAction);
      expect(child[1].properties).toMatchObject({
        action_id: child[0].properties?.action_id,
        parent_action_id: currentAction,
        orf_display_result: 'empty',
        orf_display_surface: 'sequence_canvas',
        orf_display_result_count_bucket: '0',
        workflow_status: 'no_match',
        success: true,
      });
      expect(events).toHaveLength(6);
      for (const event of events) {
        const properties = event.properties ?? {};
        await collector.waitForAcceptedEvent(
          (accepted) =>
            accepted.event === event.event &&
            accepted.properties?.action_id === properties.action_id &&
            accepted.properties?.action_phase === properties.action_phase,
          { after: startCursor }
        );
        for (const key of [
          'sequence',
          'path',
          'filename',
          'orf',
          'orfs',
          'coordinates',
          'result_count',
          'error_message',
          'value_delivered',
          'usable_result',
        ])
          expect(properties).not.toHaveProperty(key);
      }
      expect(
        collector
          .eventsSince(startCursor)
          .filter((event) => event.event === 'meaningful_activity_completed')
      ).toHaveLength(0);
      expect(
        collector.findLeaks(sentinels.flatMap((value) => [value, value.toUpperCase()]))
      ).toEqual([]);
      for (const fixture of filesBefore)
        expect(
          readFileSync((await waitForPackagedSequence(workspace.dir, fixture.path)).product)
        ).toEqual(fixture.bytes);
      await testInfo.attach('native-orf-delayed-real-reply', {
        body: JSON.stringify({
          gate,
          before,
          after,
          events,
          currentDocumentChecked: true,
          fixtureBytesUnchanged: true,
          nativeDetectorWorkerBytesUnmodified: true,
          originalMessageEventRedispatched: true,
          replayIsTrusted: false,
          oldReplyCannotCommit: true,
          currentEmptyDisplayRetained: true,
          noLateTelemetry: true,
          delayedRendererFrameOrGenomeQualified: false,
          softwareWebGLLimit: true,
        }),
        contentType: 'application/json',
      });
    } catch (error) {
      privacyRuntime.primary ??= { error };
      throw error;
    } finally {
      if (!page.isClosed())
        await page.evaluate(() => {
          const target = window as typeof window & {
            __nativeOrfDelayedReply?: NativeOrfDelayedReplyControl;
          };
          target.__nativeOrfDelayedReply?.restore();
          delete target.__nativeOrfDelayedReply;
        });
    }
  });
});
