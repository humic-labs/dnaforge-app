import type { InstalledRendererTestWindow } from '../../../apps/desktop/src/test/renderer-test-bridge';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from '@playwright/test';
import { test as base, expect, assertFixtureLaunchCustody } from '../electron-fixtures';
import {
  registerNativeWorkflowPrivacyValues,
  runNativeWorkflowPrivacyLifecycle,
  type NativeWorkflowPrivacyCollector,
} from './native-workflow-privacy-lifecycle';
import type {
  ScientificWorkflow,
  ScientificWorkflowAction,
  WorkflowOutcomeKind,
} from '../../../apps/desktop/src/shared/scientific-workflow-vocab';

export { expect };

export type WorkflowEvent = {
  event?: string;
  properties?: Record<string, unknown>;
  timestamp?: string;
};
export interface WorkflowCollector extends NativeWorkflowPrivacyCollector {
  url: string;
  cursor(): number;
  holdRateLimit(): () => void;
  requestsSince(after?: number): Array<{
    responseStatus: number;
    events: Array<{ value: WorkflowEvent }>;
  }>;
  eventsSince(after?: number): WorkflowEvent[];
  waitForAcceptedEvent(
    predicate: (event: WorkflowEvent) => boolean,
    options?: { after?: number; timeoutMs?: number }
  ): Promise<WorkflowEvent>;
  expectNoEvent(
    predicate: (event: WorkflowEvent) => boolean,
    options?: { after?: number; quietMs?: number }
  ): Promise<void>;
  waitForTrafficQuiet(options?: { quietMs?: number; timeoutMs?: number }): Promise<number>;
  findLeaks(values: string[], options?: { ignoreReplay?: boolean }): unknown[];
  close(): Promise<void>;
}

export const test = base.extend<{
  workflowCollector: WorkflowCollector;
  workflowInteractionCapture: boolean;
}>({
  workflowInteractionCapture: [false, { option: true }],
  workflowCollector: [
    async ({ workflowInteractionCapture }, use, testInfo) => {
      const load = new Function('url', 'return import(url)') as (url: string) => Promise<{
        startPostHogTestCollector(options: {
          apiKey: string;
          allowedOrigin: string;
          ledgerPath: string;
          flags: Record<string, boolean>;
        }): Promise<WorkflowCollector>;
      }>;
      const { startPostHogTestCollector } = await load(
        pathToFileURL(join(__dirname, '../../../tools/devops/analytics/posthog-test-collector.mjs'))
          .href
      );
      const key = ['phc', 'native', 'workflow', 'fixture'].join('_');
      const ledgerPath = testInfo.outputPath('workflow-wire.jsonl');
      const collector = await startPostHogTestCollector({
        apiKey: key,
        allowedOrigin: 'file://',
        ledgerPath,
        flags: { 'telemetry-click-firehose': workflowInteractionCapture },
      });
      const env = {
        POSTHOG_API_KEY: key,
        POSTHOG_HOST: collector.url,
        DNAFORGE_TELEMETRY_CANARY_ID: '33850000-0000-4000-8000-000000000001',
        DNAFORGE_ANALYTICS_CONSENT_REGIME: 'opt_in',
      };
      const previous = Object.fromEntries(
        Object.keys(env).map((name) => [name, process.env[name]])
      );
      Object.assign(process.env, env);
      await runNativeWorkflowPrivacyLifecycle(collector, {
        use: () => use(collector),
        assertReleased: () => assertFixtureLaunchCustody(),
        restore: () => {
          for (const [name, value] of Object.entries(previous)) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
          }
        },
        report: async (evidence) => {
          await testInfo.attach('native-workflow-complete-wire-privacy', {
            body: Buffer.from(JSON.stringify(evidence)),
            contentType: 'application/json',
          });
          await testInfo.attach('native-workflow-complete-wire', {
            path: ledgerPath,
            contentType: 'application/x-ndjson',
          });
        },
      });
    },
    { auto: true },
  ],
});

export async function workflowConsent(page: Page, enabled = true): Promise<void> {
  expect(
    await page.evaluate(
      async (value) =>
        (window as unknown as InstalledRendererTestWindow).__test.setAnalyticsConsent(value),
      enabled
    )
  ).toBe(true);
}

export function workflowRows(collector: WorkflowCollector, after: number, workflow: string) {
  return collector
    .eventsSince(after)
    .filter(
      (event) =>
        event.event === 'workflow_action_observed' && event.properties?.workflow === workflow
    );
}

export async function nativeWorkflowResult(
  collector: WorkflowCollector,
  after: number,
  expected: {
    workflow: ScientificWorkflow;
    action: ScientificWorkflowAction;
    outcome?: WorkflowOutcomeKind;
  }
) {
  const matches = (event: WorkflowEvent) =>
    event.event === 'workflow_action_observed' &&
    event.properties?.workflow === expected.workflow &&
    event.properties.workflow_action === expected.action;
  const result = await collector.waitForAcceptedEvent(
    (event) =>
      matches(event) &&
      ['result', 'error', 'cancel'].includes(String(event.properties?.action_phase)) &&
      (expected.outcome === undefined || event.properties?.outcome_kind === expected.outcome),
    { after, timeoutMs: 15_000 }
  );
  await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });
  const properties = result.properties;
  if (!properties) throw new Error('Accepted workflow result has no properties');
  const rows = collector.eventsSince(after).filter(matches);
  const starts = rows.filter((event) => event.properties?.action_phase === 'start');
  const terminals = rows.filter((event) =>
    ['result', 'error', 'cancel'].includes(String(event.properties?.action_phase))
  );
  expect(starts).toHaveLength(1);
  expect(terminals).toHaveLength(1);
  expect(properties.action_id).toBe(starts[0]?.properties?.action_id);
  for (const key of ['app_session_id', 'episode_correlation_id']) {
    expect(properties[key]).toBe(starts[0]?.properties?.[key]);
  }
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
  for (const key of ['action_id', 'effect_id', 'app_session_id', 'episode_correlation_id'])
    expect(properties[key]).toMatch(uuid);
  const startedAt = starts[0]?.properties?.occurred_at_ms;
  const endedAt = properties.occurred_at_ms;
  if (typeof startedAt !== 'number' || typeof endedAt !== 'number')
    throw new Error('Workflow clocks are missing');
  expect(endedAt).toBeGreaterThanOrEqual(startedAt);
  return properties;
}

export async function nativeWorkflowPrivacy(collector: WorkflowCollector, values: string[]) {
  registerNativeWorkflowPrivacyValues(collector, values);
  await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });
  expect(collector.findLeaks(values)).toEqual([]);
}

export async function createNativeWorkflowProject(page: Page, name: string): Promise<string> {
  return page.evaluate(async (projectName) => {
    const created = await window.electronAPI.workspace.createEmptyWorkspace({ name: projectName });
    const bridge = window.__test;
    if (!bridge?.mountFolderInPlace || !bridge.waitForWorkspaceReconcileIdle)
      throw new Error('Native workspace loader bridge is unavailable');
    await bridge.mountFolderInPlace(created.rootPath);
    await bridge.waitForWorkspaceReconcileIdle(created.rootPath);
    return created.rootPath;
  }, name);
}
