// @electron-lane linux
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import type { Locator, Page } from '@playwright/test';
import type { RichSequenceFragment } from '../../apps/desktop/src/features/sequence-clipboard/rich-sequence-clipboard';
import type { SequenceDesign } from '../../apps/desktop/src/features/design/types';
import type { SelectionState } from '../../apps/desktop/src/features/sequence/selection-state';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import {
  test as base,
  expect,
  fileTreeItemByName,
  assertFixtureLaunchCustody,
} from './electron-fixtures';
import { sequenceDocumentKey } from '../../apps/desktop/src/shared/managed-sequence-document';
import {
  registerNativeWorkflowPrivacyValues,
  runNativeWorkflowPrivacyLifecycle,
  type NativeWorkflowPrivacyCollector,
} from './helpers/native-workflow-privacy-lifecycle';
import { openRootAddPicker } from './helpers/explorer-add-picker';
import { preserveDigestClipboard } from './helpers/digest-clipboard-custody';
import type { ClipboardPreservation } from './helpers/terminal-clipboard-snapshot';

type Receipt = { event?: string; properties?: Record<string, unknown> };
interface LocalCollector extends NativeWorkflowPrivacyCollector {
  url: string;
  cursor(): number;
  eventsSince(after?: number): Receipt[];
  waitForAcceptedEvent(
    predicate: (event: Receipt) => boolean,
    options?: { after?: number; timeoutMs?: number }
  ): Promise<Receipt>;
  expectNoEvent(
    predicate: (event: Receipt) => boolean,
    options?: { after?: number; quietMs?: number }
  ): Promise<void>;
  waitForTrafficQuiet(options?: { quietMs?: number; timeoutMs?: number }): Promise<number>;
  findLeaks(sentinels: string[], options?: { ignoreReplay?: boolean }): unknown[];
  close(): Promise<void>;
}
interface ReadBridge {
  setAnalyticsConsent(enabled: boolean): Promise<boolean>;
  mountFolderInPlace(path: string): Promise<void>;
  getWorkspaceRootPaths(): string[];
  waitForWorkspaceReconcileIdle(path: string): Promise<void>;
  getRichSequenceClipboard(): RichSequenceFragment | null;
  getDesignStore(): { activeDesignId: string | null; designs: Record<string, SequenceDesign> };
  getCanvasStore(): ReturnType<
    typeof import('../../apps/desktop/src/features/canvas/public/store').useCanvasStore.getState
  >;
  sequenceSelection: Record<string, { getSelection(): SelectionState }>;
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SINGLE = 'ACGTACGTACGAATTCTGCACTGCACTGCA';
const MULTI = ['AAAA', 'GAATTC', 'CCCC', 'GGATCC', 'TTTT'].join('');
const GG = `AAAAGGTCTC${'A'.repeat(24)}`;
const PRIVATE_PROJECT = 'DIGEST721_PRIVATE_PROJECT';
const PRIVATE_FEATURE = 'DIGEST721_PRIVATE_FEATURE';
const PRIVATE_DESCRIPTION = 'DIGEST721_PRIVATE_DESCRIPTION';
const privacySentinels = new WeakMap<LocalCollector, Set<string>>();

type NativeDragGeometry = {
  phase: string;
  pointer: { x: number; y: number } | null;
  rect: { x: number; y: number; width: number; height: number };
  insideCue: boolean | null;
  trusted: boolean | null;
  types: string[];
};

type DigestNativeGlobal = typeof globalThis & {
  __digestNativeDragGeometry: { records: NativeDragGeometry[]; cleanup(): void } | undefined;
};

const test = base.extend<{
  digestCollector: LocalCollector;
  digestClipboard: ClipboardPreservation;
}>({
  digestCollector: [
    async ({ workspace }, use, testInfo) => {
      if (
        process.env.DNAFORGE_E2E_LIVE_EXTERNAL === '1' ||
        process.env.COMPUTE_LIVE_EXECUTE === '1'
      )
        throw new Error('Local digest regression refuses inherited live external execution');
      const keys = ['POSTHOG_HOST', 'POSTHOG_API_KEY'] as const;
      const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
      const load = new Function('specifier', 'return import(specifier)') as (
        specifier: string
      ) => Promise<{
        startPostHogTestCollector(options: {
          apiKey: string;
          allowedOrigin: string;
          ledgerPath: string;
        }): Promise<LocalCollector>;
      }>;
      const { startPostHogTestCollector } = await load(
        pathToFileURL(join(__dirname, '../../tools/devops/analytics/posthog-test-collector.mjs'))
          .href
      );
      const apiKey = ['phc', 'digest721', 'local', 'native'].join('_');
      const collector = await startPostHogTestCollector({
        apiKey,
        allowedOrigin: 'file://',
        ledgerPath: testInfo.outputPath('digest-loopback.jsonl'),
      });
      const sentinels = new Set([
        workspace.dir,
        PRIVATE_PROJECT,
        PRIVATE_FEATURE,
        PRIVATE_DESCRIPTION,
        'EcoRI',
        'BamHI',
        'BsaI',
      ]);
      await runNativeWorkflowPrivacyLifecycle(collector, {
        use: async () => {
          privacySentinels.set(collector, sentinels);
          try {
            testInfo.annotations.push({
              type: 'local-digest-collector',
              description: collector.url,
            });
            expect(new URL(collector.url).hostname).toBe('127.0.0.1');
            process.env.POSTHOG_HOST = collector.url;
            process.env.POSTHOG_API_KEY = apiKey;
            expect(workspace.dir.length).toBeGreaterThan(0);
            await use(collector);
          } finally {
            registerNativeWorkflowPrivacyValues(collector, [...sentinels]);
          }
        },
        assertReleased: () => assertFixtureLaunchCustody(),
        restore: () => {
          privacySentinels.delete(collector);
          for (const key of keys) {
            if (previous[key] === undefined) delete process.env[key];
            else process.env[key] = previous[key];
          }
        },
        report: async (evidence) => {
          await collector.waitForTrafficQuiet({ quietMs: 500, timeoutMs: 10_000 });
          expect(collector.findLeaks([...sentinels], { ignoreReplay: false })).toEqual([]);
          await testInfo.attach('digest-accepted-events', {
            body: Buffer.from(JSON.stringify(collector.eventsSince(), null, 2)),
            contentType: 'application/json',
          });
          await testInfo.attach('native-workflow-complete-wire-privacy', {
            body: Buffer.from(JSON.stringify(evidence)),
            contentType: 'application/json',
          });
        },
      });
    },
    { auto: true },
  ],
  digestClipboard: [
    async ({ digestCollector }, use, testInfo) => {
      void digestCollector;
      const restore = await preserveDigestClipboard([
        SINGLE.slice(0, 11),
        MULTI.slice(0, 5),
        MULTI.slice(5, 15),
        MULTI.slice(15),
        MULTI.slice(15) + MULTI.slice(0, 5),
      ]);
      let primary: unknown;
      let failed = false;
      try {
        await use(restore);
      } catch (error) {
        primary = error;
        failed = true;
      }
      const cleanup: unknown[] = [];
      try {
        await restore();
      } catch (error) {
        cleanup.push(error);
      }
      try {
        await testInfo.attach('digest-clipboard-custody', {
          body: Buffer.from(
            JSON.stringify({
              platform: process.platform,
              route:
                process.platform === 'darwin'
                  ? 'native-all-format-custody'
                  : 'disposable-github-xvfb',
              nativeResult: restore.result ?? null,
            })
          ),
          contentType: 'application/json',
        });
      } catch (error) {
        cleanup.push(error);
      }
      if (failed && cleanup.length)
        throw new AggregateError([primary, ...cleanup], 'Digest and clipboard cleanup failed');
      if (failed) throw primary;
      if (cleanup.length) throw new AggregateError(cleanup, 'Digest clipboard cleanup failed');
    },
    { auto: false },
  ],
});
test.use({ sidecarOwnership: 'electron' });

test.afterEach(async ({ page }, testInfo) => {
  if (process.env.DNAFORGE_DIGEST_DRAG_GEOMETRY !== '1') return;
  const geometry = await page.evaluate(() => {
    const probe = (globalThis as DigestNativeGlobal).__digestNativeDragGeometry;
    if (!probe) return null;
    probe.cleanup();
    delete (globalThis as DigestNativeGlobal).__digestNativeDragGeometry;
    return probe.records;
  });
  if (geometry)
    await testInfo.attach('digest-native-drag-geometry', {
      body: Buffer.from(JSON.stringify(geometry)),
      contentType: 'application/json',
    });
});

function isDigest(event: Receipt, action?: string): boolean {
  return (
    event.event === 'workflow_action_observed' &&
    event.properties?.workflow === 'digest' &&
    (action === undefined || event.properties.workflow_action === action)
  );
}
function terminal(event: Receipt, action: string): boolean {
  return isDigest(event, action) && event.properties?.action_phase !== 'start';
}
async function receipt(
  collector: LocalCollector,
  after: number,
  action: string,
  expected: Record<string, unknown> = {}
) {
  return collector.waitForAcceptedEvent(
    (event) =>
      terminal(event, action) &&
      Object.entries(expected).every(([key, value]) => event.properties?.[key] === value),
    { after, timeoutMs: 15_000 }
  );
}
async function assertJoinedCompute(collector: LocalCollector, after: number, result: Receipt) {
  await collector.waitForTrafficQuiet({ quietMs: 300 });
  const properties = result.properties!;
  const starts = collector
    .eventsSince(after)
    .filter(
      (event) =>
        isDigest(event, 'compute') &&
        event.properties?.action_phase === 'start' &&
        event.properties?.action_id === properties.action_id
    );
  expect(starts).toHaveLength(1);
  expect(properties).toMatchObject({
    event_version: 5,
    workflow_origin: 'direct',
    usable_result: false,
    value_delivered: false,
  });
  for (const key of [
    'action_id',
    'effect_id',
    'operation_id',
    'artifact_correlation_id',
    'app_session_id',
    'episode_correlation_id',
  ]) {
    expect(properties[key], key).toMatch(UUID);
  }
  expect(
    collector
      .eventsSince(after)
      .filter(
        (event) => terminal(event, 'compute') && event.properties?.digest_trigger === 'activation'
      )
  ).toHaveLength(1);
  expect(properties.operation_id).toBe(properties.action_id);
  expect(starts[0].properties?.operation_id).toBe(properties.operation_id);
  expect(starts[0].properties?.artifact_correlation_id).toBe(properties.artifact_correlation_id);
  expect(properties.occurred_at_ms).toEqual(expect.any(Number));
  expect(properties.occurred_at_ms as number).toBeGreaterThanOrEqual(
    starts[0].properties?.occurred_at_ms as number
  );
  expect(
    collector
      .eventsSince(after)
      .filter(
        (event) =>
          event.event === 'meaningful_activity_completed' &&
          event.properties?.action_id === properties.action_id
      )
  ).toEqual([]);
}
async function assertCurrentUse(
  collector: LocalCollector,
  after: number,
  action: string,
  use: Receipt,
  computed: Receipt
) {
  await collector.waitForTrafficQuiet({ quietMs: 300 });
  const properties = use.properties!;
  expect(properties.event_version).toBe(5);
  for (const key of ['action_id', 'effect_id', 'operation_id', 'artifact_correlation_id'])
    expect(properties[key]).toMatch(UUID);
  expect(properties.action_id).not.toBe(computed.properties?.action_id);
  expect(properties.operation_id).toBe(computed.properties?.operation_id);
  expect(properties.artifact_correlation_id).toBe(computed.properties?.artifact_correlation_id);
  expect(properties.app_session_id).toBe(computed.properties?.app_session_id);
  expect(properties.occurred_at_ms as number).toBeGreaterThanOrEqual(
    computed.properties?.occurred_at_ms as number
  );
  expect(
    collector
      .eventsSince(after)
      .filter(
        (event) =>
          isDigest(event, action) &&
          event.properties?.action_phase === 'start' &&
          event.properties.action_id === properties.action_id
      )
  ).toHaveLength(1);
}
async function consentReady(page: Page, collector: LocalCollector) {
  expect(
    await page.evaluate(() =>
      (window as unknown as { __test: ReadBridge }).__test.setAnalyticsConsent(true)
    )
  ).toBe(true);
  await expect
    .poll(() =>
      page.evaluate(async () => {
        const rows = await window.electronAPI.db.select<Array<{ key: string; value: string }>>(
          "SELECT key, value FROM settings WHERE key = 'analytics_consent'"
        );
        return rows[0]?.value;
      })
    )
    .toBe('true');
  await collector.waitForAcceptedEvent((event) => event.event === 'app_session_started', {
    timeoutMs: 15_000,
  });
}
function genbank(name: string, bases: string, circular: boolean) {
  return [
    `LOCUS       ${name} ${bases.length} bp DNA ${circular ? 'circular' : 'linear'} SYN 01-JAN-2026`,
    `DEFINITION  ${PRIVATE_DESCRIPTION}`,
    'FEATURES             Location/Qualifiers',
    '     misc_feature    1..4',
    `                     /label="${PRIVATE_FEATURE}"`,
    'ORIGIN',
    `        1 ${bases}`,
    '//',
    '',
  ].join('\n');
}
async function managedSource(
  page: Page,
  collector: LocalCollector,
  name: string,
  bases: string,
  circular: boolean
) {
  for (const value of [name, bases, bases.toLowerCase()])
    privacySentinels.get(collector)?.add(value);
  await page.waitForFunction(() => {
    const bridge = (window as unknown as { __test?: ReadBridge }).__test;
    return (
      typeof bridge?.mountFolderInPlace === 'function' &&
      typeof bridge.waitForWorkspaceReconcileIdle === 'function' &&
      typeof window.electronAPI?.workspace?.importSequenceFromContent === 'function'
    );
  });
  const source = await page.evaluate(
    async (input) => {
      const bridge = (window as unknown as { __test: ReadBridge }).__test;
      const project = await window.electronAPI.workspace.createEmptyWorkspace({
        name: input.projectName,
      });
      const imported = await window.electronAPI.workspace.importSequenceFromContent({
        targetRoot: project.rootPath,
        relativePath: `${input.name}.gb`,
        content: input.content,
        collisionPolicy: 'refuse',
      });
      if (imported.kind !== 'imported' || imported.packageProductPaths.length !== 1)
        throw new Error('Native digest fixture import refused');
      await bridge.mountFolderInPlace(project.rootPath);
      if (!bridge.getWorkspaceRootPaths().includes(project.rootPath))
        throw new Error('Managed digest project did not mount');
      await bridge.waitForWorkspaceReconcileIdle(project.rootPath);
      return {
        root: project.rootPath,
        path: imported.packageProductPaths[0],
        packageRoot: imported.packageRoots[0],
      };
    },
    { name, content: genbank(name, bases, circular), projectName: PRIVATE_PROJECT }
  );
  privacySentinels.get(collector)?.add(source.root);
  privacySentinels.get(collector)?.add(source.path);
  await fileTreeItemByName(page, name).dblclick();
  await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText('Read Only', { exact: true })).toHaveCount(0);
  const opened = await page.evaluate((expectedName) => {
    const canvas = (window as unknown as { __test: ReadBridge }).__test.getCanvasStore();
    const matches = Object.values(canvas.panels).flatMap((panel) =>
      panel.tabs.filter(
        (tab) =>
          tab.id === panel.activeTabId && tab.type === 'sequence' && tab.label === expectedName
      )
    );
    if (matches.length !== 1)
      throw new Error('Native digest source did not open one intended active sequence');
    const tab = matches[0];
    if (!tab || tab.sequenceDocument?.kind !== 'managed-sequence')
      throw new Error('Native digest source has no managed document identity');
    return { documentId: tab.entityId, ref: tab.sequenceDocument };
  }, name);
  expect(opened.ref.packageRoot).toBe(source.packageRoot);
  expect(opened.ref.packageId).toMatch(UUID);
  expect(opened.documentId).toBe(sequenceDocumentKey(opened.ref));
  for (const value of [source.packageRoot, opened.documentId, opened.ref.packageId])
    privacySentinels.get(collector)?.add(value);
  return { ...source, name, documentId: opened.documentId };
}
async function addEnzyme(
  page: Page,
  name: string,
  panel: Locator = page
    .locator('[data-panel-content]')
    .filter({ has: page.getByTestId('sequence-loaded') })
) {
  const drawer = panel.getByTestId('restriction-enzymes-drawer');
  if (!(await drawer.isVisible())) await panel.getByTestId('toolbar-restriction-enzymes').click();
  await drawer.getByPlaceholder('Name').fill(name);
  await drawer.getByText(name, { exact: false }).first().click();
}
async function assertPrivateWire(
  collector: LocalCollector,
  source: { root: string; path: string; name: string },
  bases: string
) {
  await collector.waitForTrafficQuiet({ quietMs: 500 });
  expect(
    collector.findLeaks(
      [
        source.root,
        source.path,
        source.name,
        PRIVATE_PROJECT,
        PRIVATE_FEATURE,
        PRIVATE_DESCRIPTION,
        bases,
        bases.toLowerCase(),
        'EcoRI',
        'BamHI',
        'BsaI',
      ],
      { ignoreReplay: false }
    )
  ).toEqual([]);
}
async function createSplitAssembly(page: Page, root: string) {
  const picker = await openRootAddPicker(page, root);
  await picker.getByRole('menuitem', { name: 'Assembly', exact: true }).click();
  await page
    .getByRole('menu', { name: 'Assembly actions' })
    .getByRole('menuitem', { name: 'Blank assembly', exact: true })
    .click();
  const tab = page.locator('[role="tab"][data-tab-label="Untitled Assembly"]');
  await expect(tab).toBeVisible();
  await tab.click({ button: 'right' });
  await page.getByTestId('tab-context-menu').getByText('Split Right', { exact: true }).click();
  await expect(page.locator('[data-panel-content]')).toHaveCount(2);
  const destination = page
    .locator('[data-panel-content]')
    .filter({ has: page.getByTestId('assembly-empty-parts-cue') });
  await expect(destination).toBeVisible();
  const id = await page.evaluate(
    () => (window as unknown as { __test: ReadBridge }).__test.getDesignStore().activeDesignId
  );
  if (!id) throw new Error('Visible blank assembly has no real design identity');
  return { destination, id };
}

test('keyboard single activation, focus exclusion and same-set off join the real state', async ({
  page,
  digestCollector: collector,
}) => {
  await consentReady(page, collector);
  const source = await managedSource(page, collector, 'DIGEST721_SINGLE_PRIVATE', SINGLE, false);
  await addEnzyme(page, 'EcoRI');
  const control = page.getByTestId('virtual-digest-toggle');
  await expect(control).toBeVisible();
  const after = collector.cursor();
  await control.focus();
  await control.hover();
  await collector.expectNoEvent((event) => isDigest(event, 'compute'), { after, quietMs: 500 });
  await page.keyboard.press('Enter');
  const result = await receipt(collector, after, 'compute', {
    digest_trigger: 'activation',
    digest_topology: 'linear',
    result_count: 2,
  });
  expect(result.properties).toMatchObject({
    success: true,
    digest_cut_count: 1,
    digest_enzyme_count: 1,
    digest_readiness: 'not_applicable',
    outcome_kind: 'digest_fragments',
  });
  const panel = page.getByTestId('virtual-digest-panel');
  await expect(panel).toContainText('EcoRI • 2 fragments');
  await expect(panel.getByTestId('fragment-row-0')).toContainText('11 bp');
  await assertJoinedCompute(collector, after, result);
  const offCursor = collector.cursor();
  await control.focus();
  await page.keyboard.press('Enter');
  await expect(panel).toHaveCount(0);
  const off = await receipt(collector, offCursor, 'deactivate', {
    outcome_kind: 'digest_deactivated',
  });
  expect(off.properties?.operation_id).toBe(result.properties?.operation_id);
  expect(off.properties?.artifact_correlation_id).toBe(result.properties?.artifact_correlation_id);
  await collector.expectNoEvent((event) => isDigest(event, 'compute'), {
    after: offCursor,
    quietMs: 500,
  });
  await assertPrivateWire(collector, source, SINGLE);
});

for (const circular of [false, true]) {
  test(`mouse multi digest preserves ${circular ? 'circular N' : 'linear N+1'} physical fragments and safe result joins`, async ({
    digestClipboard,
    page,
    electronApp,
    digestCollector: collector,
  }) => {
    await consentReady(page, collector);
    const source = await managedSource(
      page,
      collector,
      `DIGEST721_MULTI_${circular ? 'C' : 'L'}_PRIVATE`,
      MULTI,
      circular
    );
    await addEnzyme(page, 'EcoRI');
    await addEnzyme(page, 'BamHI');
    const control = page.getByTestId('virtual-digest-toggle');
    await expect(control).toHaveText('Digest Active (2)');
    const after = collector.cursor();
    await control.click();
    const result = await receipt(collector, after, 'compute', {
      digest_trigger: 'activation',
      digest_topology: circular ? 'circular' : 'linear',
    });
    expect(result.properties).toMatchObject({
      success: true,
      digest_cut_count: 2,
      digest_enzyme_count: 2,
      result_count: circular ? 2 : 3,
      digest_readiness: 'not_applicable',
      outcome_kind: 'digest_fragments',
    });
    const panel = page.getByTestId('virtual-digest-panel');
    await expect(panel.locator('[data-testid^="fragment-row-"]')).toHaveCount(circular ? 2 : 3);
    const sizes = circular ? [10, 14] : [5, 10, 9];
    for (const [index, size] of sizes.entries())
      await expect(panel.getByTestId(`fragment-row-${index}`)).toContainText(`${size} bp`);
    await assertJoinedCompute(collector, after, result);
    const observations = collector.cursor();
    await panel.getByTestId('fragment-row-0').hover();
    await collector.expectNoEvent(
      (event) =>
        isDigest(event, 'compute') ||
        terminal(event, 'select') ||
        terminal(event, 'copy') ||
        terminal(event, 'place'),
      { after: observations, quietMs: 500 }
    );
    const chunks = circular
      ? [MULTI.slice(5, 15), MULTI.slice(15) + MULTI.slice(0, 5)]
      : [MULTI.slice(0, 5), MULTI.slice(5, 15), MULTI.slice(15)];
    for (const [index, chunk] of chunks.entries()) {
      const copyCursor = collector.cursor();
      await panel
        .getByTestId(`fragment-row-${index}`)
        .getByTitle('Copy fragment sequence to clipboard')
        .click();
      await expect
        .poll(() => electronApp.evaluate(({ clipboard }) => clipboard.readText()))
        .toBe(chunk);
      await digestClipboard.claimSyntheticText(chunk);
      const copied = await receipt(collector, copyCursor, 'copy', {
        outcome_kind: 'digest_use_accepted',
      });
      await assertCurrentUse(collector, copyCursor, 'copy', copied, result);
      const rich = await page.evaluate(() =>
        (window as unknown as { __test: ReadBridge }).__test.getRichSequenceClipboard()
      );
      expect(rich).toMatchObject({
        sequence: chunk,
        sourceSequence: MULTI,
        sourceIsCircular: circular,
        sourceType: 'rd',
      });
      if (!circular && index === 0) expect(rich?.rdEnds?.upstream).toBeUndefined();
      else expect(rich?.rdEnds?.upstream).toBeDefined();
      if (!circular && index === chunks.length - 1)
        expect(rich?.rdEnds?.downstream).toBeUndefined();
      else expect(rich?.rdEnds?.downstream).toBeDefined();
    }
    const offCursor = collector.cursor();
    await control.click();
    await receipt(collector, offCursor, 'deactivate');
    await collector.expectNoEvent((event) => isDigest(event, 'compute'), {
      after: offCursor,
      quietMs: 500,
    });
    await assertPrivateWire(collector, source, MULTI);
  });
}

for (const placement of ['button', 'keyboard', 'drag', 'drag-cancel', 'stale-copy'] as const) {
  test(`real selected range, OS clipboard/native ends and ${placement} placement preserve the exact current fragment`, async ({
    digestClipboard,
    page,
    electronApp,
    digestCollector: collector,
  }) => {
    await consentReady(page, collector);
    const source = await managedSource(page, collector, 'DIGEST721_PLACE_PRIVATE', SINGLE, false);
    const { destination, id } = await createSplitAssembly(page, source.root);
    const origin = page
      .locator('[data-panel-content]')
      .filter({ has: page.getByTestId('sequence-loaded') });
    await addEnzyme(page, 'EcoRI', origin);
    const after = collector.cursor();
    await origin.getByTestId('virtual-digest-toggle').click();
    const computed = await receipt(collector, after, 'compute', {
      digest_trigger: 'activation',
      digest_topology: 'linear',
    });
    const row = origin.getByTestId('fragment-row-0');
    await expect(row).toContainText('11 bp');
    const selectCursor = collector.cursor();
    await row.click();
    await expect
      .poll(() =>
        page.evaluate(
          (documentId) =>
            (window as unknown as { __test: ReadBridge }).__test.sequenceSelection[
              documentId
            ]?.getSelection(),
          source.documentId
        )
      )
      .toEqual({ kind: 'range', start: 0, end: 10, wraps: false });
    const selected = await receipt(collector, selectCursor, 'select', {
      outcome_kind: 'digest_use_accepted',
      selected_count: 1,
    });
    await assertCurrentUse(collector, selectCursor, 'select', selected, computed);
    const copyCursor = collector.cursor();
    await row.getByTitle('Copy fragment sequence to clipboard').click();
    await expect
      .poll(() => electronApp.evaluate(({ clipboard }) => clipboard.readText()))
      .toBe(SINGLE.slice(0, 11));
    await digestClipboard.claimSyntheticText(SINGLE.slice(0, 11));
    const copied = await receipt(collector, copyCursor, 'copy', {
      outcome_kind: 'digest_use_accepted',
    });
    await assertCurrentUse(collector, copyCursor, 'copy', copied, computed);
    const material = await page.evaluate(() =>
      (window as unknown as { __test: ReadBridge }).__test.getRichSequenceClipboard()
    );
    expect(material).toMatchObject({
      sequence: SINGLE.slice(0, 11),
      sourceSequence: SINGLE,
      start: 0,
      end: 11,
      sourceIsCircular: false,
      sourceType: 'rd',
      rdOverhangs: { upstream: '', downstream: 'AATT' },
      annotations: [expect.objectContaining({ name: PRIVATE_FEATURE, start: 0, end: 4 })],
    });
    expect(material?.rdEnds?.upstream).toBeUndefined();
    expect(material?.rdEnds?.downstream?.retainedScarSequence).toBe('G');
    if (placement === 'stale-copy') {
      const changedCursor = collector.cursor();
      await origin.getByTestId('toolbar-restriction-enzymes').click();
      await expect(origin.getByTestId('restriction-enzymes-drawer')).toHaveCount(0);
      await origin.getByRole('button', { name: 'Edit sequence', exact: true }).click();
      await origin
        .getByTestId('sequence-canvas-interactive')
        .click({ position: { x: 100, y: 50 } });
      await expect
        .poll(() =>
          page.evaluate((documentId) => {
            const canvas = (window as unknown as { __test: ReadBridge }).__test.getCanvasStore();
            const focused = canvas.panels[canvas.focusedPanelId];
            return focused?.tabs.some(
              (tab) => tab.id === focused.activeTabId && tab.entityId === documentId
            );
          }, source.documentId)
        )
        .toBe(true);
      privacySentinels.get(collector)?.add('A'.repeat(SINGLE.length));
      privacySentinels.get(collector)?.add('a'.repeat(SINGLE.length));
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.type('A'.repeat(SINGLE.length));
      await origin
        .getByTestId('edit-mode-bar')
        .getByRole('button', { name: 'Save', exact: true })
        .click();
      await expect
        .poll(() => parseGenBankFull(readFileSync(source.path, 'utf8')).sequence.toUpperCase())
        .toBe('A'.repeat(SINGLE.length));
      await origin.getByTestId('toolbar-restriction-enzymes').click();
      await expect(origin.getByTestId('virtual-digest-panel')).toBeVisible();
      const changed = await receipt(collector, changedCursor, 'compute', {
        outcome_kind: 'digest_no_cuts',
      });
      expect(changed.properties?.artifact_correlation_id).not.toBe(
        computed.properties?.artifact_correlation_id
      );
      const staleCursor = collector.cursor();
      await destination.getByTestId('assembly-paste-as-part').click();
      await expect
        .poll(() =>
          page.evaluate(
            (designId) =>
              (window as unknown as { __test: ReadBridge }).__test.getDesignStore().designs[
                designId
              ]?.regions.length,
            id
          )
        )
        .toBe(1);
      const oldMaterial = await page.evaluate(
        (designId) =>
          (window as unknown as { __test: ReadBridge }).__test.getDesignStore().designs[designId]
            .regions[0],
        id
      );
      expect(oldMaterial).toMatchObject({
        sequence: material!.sequence,
        sourceStart: material!.start,
        sourceEnd: material!.end,
      });
      await collector.expectNoEvent((event) => isDigest(event, 'place'), {
        after: staleCursor,
        quietMs: 500,
      });
      await assertPrivateWire(collector, source, SINGLE);
      return;
    }
    const placeCursor = collector.cursor();
    if (placement === 'button') await destination.getByTestId('assembly-paste-as-part').click();
    else if (placement === 'keyboard') {
      await destination.getByTestId('assembly-empty-parts-cue').click();
      await page.keyboard.press('ControlOrMeta+v');
    } else {
      if (process.env.DNAFORGE_DIGEST_DRAG_GEOMETRY === '1') {
        await page.evaluate(() => {
          const cue = document.querySelector<HTMLElement>(
            '[data-testid="assembly-empty-parts-cue"]'
          );
          if (!cue || (globalThis as DigestNativeGlobal).__digestNativeDragGeometry)
            throw new Error('Native drag geometry custody is unavailable');
          const records: NativeDragGeometry[] = [];
          const frames = new Set<number>();
          const capture = (phase: string, event?: MouseEvent) => {
            if (records.length >= 80) return;
            const { x, y, width, height } = cue.getBoundingClientRect();
            records.push({
              phase,
              pointer: event ? { x: event.clientX, y: event.clientY } : null,
              rect: { x, y, width, height },
              insideCue: event?.target instanceof Node ? cue.contains(event.target) : null,
              trusted: event?.isTrusted ?? null,
              types: event instanceof DragEvent ? Array.from(event.dataTransfer?.types ?? []) : [],
            });
          };
          const events = ['dragstart', 'dragenter', 'dragover', 'dragleave', 'drop', 'dragend'];
          const observe = (event: Event) => {
            if (!(event instanceof MouseEvent)) return;
            capture(event.type, event);
            if (event.type === 'dragover') {
              const frame = requestAnimationFrame(() => {
                frames.delete(frame);
                capture('after-dragover-frame', event);
              });
              frames.add(frame);
            }
          };
          for (const event of events) document.addEventListener(event, observe, true);
          capture('before-native-drag');
          (globalThis as DigestNativeGlobal).__digestNativeDragGeometry = {
            records,
            cleanup: () => {
              for (const event of events) document.removeEventListener(event, observe, true);
              for (const frame of frames) cancelAnimationFrame(frame);
            },
          };
        });
      }
      await row.dragTo(destination.getByTestId('assembly-empty-parts-cue'));
      if (process.env.DNAFORGE_DIGEST_DRAG_GEOMETRY === '1') {
        await page.evaluate(() => document.fonts.ready);
        await test.info().attach('native-rd-drop-state', {
          body: await page.screenshot({ type: 'png', animations: 'disabled' }),
          contentType: 'image/png',
        });
      }
      const confirm = page.getByRole('dialog', {
        name: 'Add RD Fragment to Assembly?',
        exact: true,
      });
      await expect(confirm).toBeVisible();
      expect(
        await page.evaluate(
          (designId) =>
            (window as unknown as { __test: ReadBridge }).__test.getDesignStore().designs[designId]
              .regions.length,
          id
        )
      ).toBe(0);
      if (placement === 'drag-cancel') {
        await confirm.getByRole('button', { name: 'Cancel', exact: true }).click();
        await receipt(collector, placeCursor, 'place', {
          outcome_kind: 'digest_use_refused',
          workflow_status: 'blocked',
          success: false,
        });
        expect(
          await page.evaluate(
            (designId) =>
              (window as unknown as { __test: ReadBridge }).__test.getDesignStore().designs[
                designId
              ].regions.length,
            id
          )
        ).toBe(0);
        await assertPrivateWire(collector, source, SINGLE);
        return;
      }
      await confirm.getByRole('button', { name: 'Add Fragment', exact: true }).click();
    }
    await expect
      .poll(() =>
        page.evaluate(
          (designId) =>
            (window as unknown as { __test: ReadBridge }).__test.getDesignStore().designs[designId]
              ?.regions.length,
          id
        )
      )
      .toBe(1);
    const placed = await receipt(collector, placeCursor, 'place', {
      outcome_kind: 'digest_use_accepted',
      affected_count: 1,
    });
    await assertCurrentUse(collector, placeCursor, 'place', placed, computed);
    const regions = await page.evaluate(
      (designId) =>
        (window as unknown as { __test: ReadBridge }).__test.getDesignStore().designs[designId]
          .regions,
      id
    );
    expect(regions[0]).toMatchObject({
      sequence: material!.sequence,
      sourceStart: material!.start,
      sourceEnd: material!.end,
      sourceIsCircular: material!.sourceIsCircular,
      annotations: material!.annotations,
    });
    expect(regions[0]?.rdEnds?.upstream).toEqual(material!.rdEnds?.upstream);
    expect(regions[0]?.rdEnds?.downstream).toEqual(material!.rdEnds?.downstream);
    expect(placed.properties).not.toHaveProperty('record_write_status');
    expect(placed.properties).not.toHaveProperty('record_history_status');
    await assertPrivateWire(collector, source, SINGLE);
  });
}

test('managed topology and source edits replace the current result; zero cuts is not a Golden Gate failure', async ({
  page,
  digestCollector: collector,
}) => {
  await consentReady(page, collector);
  const source = await managedSource(page, collector, 'DIGEST721_CHANGE_PRIVATE', SINGLE, false);
  await addEnzyme(page, 'EcoRI');
  const initialCursor = collector.cursor();
  await page.getByTestId('virtual-digest-toggle').click();
  const initial = await receipt(collector, initialCursor, 'compute', {
    digest_topology: 'linear',
    result_count: 2,
  });
  const topologyCursor = collector.cursor();
  await page.getByTestId('toolbar-metadata').click();
  const metadata = page.getByTestId('sequence-metadata-drawer');
  await metadata.getByRole('button', { name: 'Edit Topology', exact: true }).click();
  await page
    .getByRole('listbox', { name: 'Topology', exact: true })
    .getByRole('option', { name: 'Circular', exact: true })
    .click();
  await metadata.getByTestId('sequence-metadata-save').click();
  const circular = await receipt(collector, topologyCursor, 'compute', {
    digest_trigger: 'recompute',
    digest_topology: 'circular',
    result_count: 1,
  });
  expect(circular.properties?.artifact_correlation_id).not.toBe(
    initial.properties?.artifact_correlation_id
  );
  await expect(metadata.getByTestId('sequence-metadata-save')).toHaveCount(0);
  await metadata.getByRole('button', { name: 'Close metadata' }).click();
  await expect(metadata).toBeHidden();
  const sourceCursor = collector.cursor();
  await page.getByRole('button', { name: 'Edit sequence', exact: true }).click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await page
    .getByTestId('sequence-canvas-interactive')
    .click({ position: { x: 100, y: 50 }, force: true });
  privacySentinels.get(collector)?.add('A'.repeat(SINGLE.length));
  privacySentinels.get(collector)?.add('a'.repeat(SINGLE.length));
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.type('A'.repeat(SINGLE.length));
  await page
    .getByTestId('edit-mode-bar')
    .getByRole('button', { name: 'Save', exact: true })
    .click();
  await expect(page.getByTestId('edit-mode-bar')).toBeHidden();
  const empty = await receipt(collector, sourceCursor, 'compute', {
    digest_trigger: 'recompute',
    outcome_kind: 'digest_no_cuts',
  });
  expect(empty.properties).toMatchObject({
    success: true,
    digest_cut_count: 0,
    result_count: 0,
    digest_readiness: 'not_applicable',
    workflow_status: 'no_match',
  });
  expect(empty.properties?.artifact_correlation_id).not.toBe(
    circular.properties?.artifact_correlation_id
  );
  await assertPrivateWire(collector, source, SINGLE);
});

test('one physical BsaI fragment is successful while Golden Gate remains not-ready', async ({
  page,
  digestCollector: collector,
}) => {
  await consentReady(page, collector);
  const source = await managedSource(page, collector, 'DIGEST721_GG_PRIVATE', GG, true);
  await addEnzyme(page, 'BsaI');
  const after = collector.cursor();
  await page.getByTestId('virtual-digest-toggle').click();
  const result = await receipt(collector, after, 'compute', { outcome_kind: 'digest_fragments' });
  expect(result.properties).toMatchObject({
    success: true,
    digest_cut_count: 1,
    result_count: 1,
    digest_readiness: 'not-ready',
  });
  await expect(page.getByTestId('virtual-digest-panel')).toContainText('Not GG Ready');
  await assertJoinedCompute(collector, after, result);
  await assertPrivateWire(collector, source, GG);
});

test('real opt-out keeps successful digest/copy outside metrics and does not backfill on opt-in', async ({
  digestClipboard,
  page,
  electronApp,
  digestCollector: collector,
}) => {
  await consentReady(page, collector);
  const source = await managedSource(page, collector, 'DIGEST721_CONSENT_PRIVATE', SINGLE, false);
  await addEnzyme(page, 'EcoRI');
  const control = page.getByTestId('virtual-digest-toggle');
  const firstCursor = collector.cursor();
  await control.click();
  const first = await receipt(collector, firstCursor, 'compute', { digest_trigger: 'activation' });
  await page.evaluate(() =>
    (window as unknown as { __test: ReadBridge }).__test.setAnalyticsConsent(false)
  );
  await collector.waitForTrafficQuiet({ quietMs: 500 });
  const disabledCursor = collector.cursor();
  await control.click();
  await expect(page.getByTestId('virtual-digest-panel')).toHaveCount(0);
  await control.click();
  const row = page.getByTestId('fragment-row-0');
  await expect(row).toContainText('11 bp');
  await row.getByTitle('Copy fragment sequence to clipboard').click();
  await expect
    .poll(() => electronApp.evaluate(({ clipboard }) => clipboard.readText()))
    .toBe(SINGLE.slice(0, 11));
  await digestClipboard.claimSyntheticText(SINGLE.slice(0, 11));
  await collector.expectNoEvent((event) => isDigest(event), {
    after: disabledCursor,
    quietMs: 500,
  });
  await page.evaluate(() =>
    (window as unknown as { __test: ReadBridge }).__test.setAnalyticsConsent(true)
  );
  const resumedCursor = collector.cursor();
  await control.focus();
  await control.hover();
  await collector.expectNoEvent((event) => isDigest(event, 'compute'), {
    after: resumedCursor,
    quietMs: 500,
  });
  await control.click();
  const freshCursor = collector.cursor();
  await control.click();
  const fresh = await receipt(collector, freshCursor, 'compute', { digest_trigger: 'activation' });
  expect(fresh.properties?.artifact_correlation_id).not.toBe(
    first.properties?.artifact_correlation_id
  );
  await assertPrivateWire(collector, source, SINGLE);
});
