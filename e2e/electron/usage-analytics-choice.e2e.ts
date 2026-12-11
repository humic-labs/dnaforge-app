// @electron-lane linux
import type { Page } from '@playwright/test';
import { isQualifyingMeaningfulActivity } from '../../apps/desktop/src/shared/meaningful-activity.generated';
import { selectSettingsSection } from './electron-fixtures';
import {
  expect,
  nativeWorkflowPrivacy,
  test,
  workflowConsent,
  type WorkflowEvent,
} from './helpers/native-workflow-telemetry';
import { jsonAttachment } from '../helpers/test-attachments';

test.use({ startupMode: 'production-empty' });

async function nativeChoice(page: Page) {
  return page.evaluate(async () => ({
    policy: await window.electronAPI.analytics.getConsentPolicy(),
    saved: await window.electronAPI.db.select<Array<{ key: string; value: string }>>(
      "SELECT key, value FROM settings WHERE key IN ('analytics_consent', 'analytics_consent_version') ORDER BY key"
    ),
  }));
}

async function expectNativeChoice(page: Page, enabled: boolean) {
  await expect
    .poll(async () => (await nativeChoice(page)).policy)
    .toEqual({
      enabled,
      needsDisclosure: false,
      consent: String(enabled),
      version: '3',
    });
  const choice = await nativeChoice(page);
  expect(choice.saved).toEqual([
    { key: 'analytics_consent', value: String(enabled) },
    { key: 'analytics_consent_version', value: '3' },
  ]);
  return choice;
}

async function usageAnalyticsSwitch(page: Page) {
  await page.waitForLoadState('domcontentloaded');
  await page.waitForSelector('[data-testid="files-button"]', { timeout: 20_000 });
  await selectSettingsSection(page, 'about');
  const section = page.getByTestId('settings-usage-analytics');
  await section.scrollIntoViewIfNeeded();
  const control = section.getByRole('switch', {
    name: 'Share usage analytics and crash reports',
  });
  await expect(control).toBeEnabled();
  return control;
}

const isSettingsEvent = (event: WorkflowEvent) => event.event === 'settings_changed';
function isScientificActivity(event: WorkflowEvent): boolean {
  if (event.event === 'meaningful_activity_completed') return true;
  if (event.event !== 'workflow_action_observed') return false;
  const properties = event.properties;
  if (
    properties?.action_phase === 'start' ||
    properties?.workflow_origin === 'projection' ||
    properties?.record_write_status === 'existing'
  )
    return false;
  if (
    !properties ||
    !['result', 'error', 'cancel', 'commit'].includes(String(properties.action_phase)) ||
    typeof properties.workflow !== 'string' ||
    typeof properties.workflow_action !== 'string' ||
    typeof properties.workflow_status !== 'string' ||
    typeof properties.success !== 'boolean'
  )
    throw new Error('Accepted workflow terminal lacks required qualification fields');
  const input: Parameters<typeof isQualifyingMeaningfulActivity>[0] = {
    workflow: properties.workflow,
    action: properties.workflow_action,
    status: properties.workflow_status,
    success: properties.success,
  };
  if (properties.value_delivered !== undefined) {
    if (typeof properties.value_delivered !== 'boolean')
      throw new Error('Accepted workflow terminal has invalid value_delivered');
    input.valueDelivered = properties.value_delivered;
  }
  if (properties.usable_result !== undefined) {
    if (typeof properties.usable_result !== 'boolean')
      throw new Error('Accepted workflow terminal has invalid usable_result');
    input.usableResult = properties.usable_result;
  }
  if (properties.selected_count !== undefined) {
    if (typeof properties.selected_count !== 'number')
      throw new Error('Accepted workflow terminal has invalid selected_count');
    input.selectedCount = properties.selected_count;
  }
  return isQualifyingMeaningfulActivity(input);
}
const isRejection = (event: WorkflowEvent) => event.event === 'telemetry_payload_rejected';

test('Usage Analytics re-enablement emits one accepted choice and survives a native restart', async ({
  electronApp,
  relaunchElectron,
  workflowCollector,
  userDataProfile,
  workspace,
}, testInfo) => {
  test.setTimeout(120_000);
  const failures: string[] = [];
  const observe = (page: Page) => {
    page.on('pageerror', (error) => failures.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error' && /analytics|telemetry|consent/iu.test(message.text()))
        failures.push(message.text());
    });
    page.on('response', (response) => {
      if (!response.ok() && new URL(response.url()).origin === workflowCollector.url)
        failures.push(`${response.status()} ${response.url()}`);
    });
  };
  const page = await electronApp.firstWindow();
  observe(page);
  await page.waitForSelector('[data-testid="files-button"]', { timeout: 20_000 });
  const setupCursor = workflowCollector.cursor();
  await workflowConsent(page);
  const setupEvent = await workflowCollector.waitForAcceptedEvent(isSettingsEvent, {
    after: setupCursor,
    timeoutMs: 15_000,
  });
  const control = await usageAnalyticsSwitch(page);
  await expect(control).toBeChecked();
  await expectNativeChoice(page, true);

  await workflowCollector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });
  const firstOptOutCursor = workflowCollector.cursor();
  await control.click();
  const disabled = await expectNativeChoice(page, false);
  await expect(control).not.toBeChecked();
  await expect(control).toBeEnabled();
  await workflowCollector.expectNoEvent(isSettingsEvent, {
    after: firstOptOutCursor,
    quietMs: 1_000,
  });
  await workflowCollector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });

  const enabledCursor = workflowCollector.cursor();
  await control.click();
  const enabled = await expectNativeChoice(page, true);
  await expect(control).toBeChecked();
  await expect(control).toBeEnabled();
  const event = await workflowCollector.waitForAcceptedEvent(isSettingsEvent, {
    after: enabledCursor,
    timeoutMs: 15_000,
  });
  expect(event.properties).toMatchObject({
    feature_area: 'settings',
    setting: 'analytics',
    event_version: 1,
    telemetry_actor: 'canary',
    is_synthetic: true,
  });
  const runtime = await page.evaluate(() => window.electronAPI.analytics.getRuntimeConfig());
  expect(runtime?.host).toBe(workflowCollector.url);
  await nativeWorkflowPrivacy(workflowCollector, [userDataProfile.path, workspace.dir]);
  expect(workflowCollector.eventsSince(enabledCursor).filter(isSettingsEvent)).toHaveLength(1);
  expect(workflowCollector.eventsSince(firstOptOutCursor).filter(isRejection)).toEqual([]);

  const originalProcess = electronApp.process();
  const originalPid = originalProcess.pid;
  const restartCursor = workflowCollector.cursor();
  const reopenedApp = await relaunchElectron(undefined, 'app');
  expect(originalProcess.exitCode).toBe(0);
  expect(originalProcess.signalCode).toBeNull();
  expect(reopenedApp.process().pid).not.toBe(originalPid);
  const reopenedPage = await reopenedApp.firstWindow();
  observe(reopenedPage);
  const reopenedControl = await usageAnalyticsSwitch(reopenedPage);
  const restored = await expectNativeChoice(reopenedPage, true);
  await expect(reopenedControl).toBeChecked();
  await workflowCollector.waitForAcceptedEvent((row) => row.event === 'app_session_started', {
    after: restartCursor,
    timeoutMs: 15_000,
  });
  await workflowCollector.expectNoEvent(isSettingsEvent, {
    after: restartCursor,
    quietMs: 1_000,
  });

  const finalOptOutCursor = workflowCollector.cursor();
  await reopenedControl.click();
  const revoked = await expectNativeChoice(reopenedPage, false);
  await expect(reopenedControl).not.toBeChecked();
  await expect(reopenedControl).toBeEnabled();
  await workflowCollector.expectNoEvent(isSettingsEvent, {
    after: finalOptOutCursor,
    quietMs: 1_000,
  });
  await workflowCollector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });
  await workflowCollector.expectNoEvent(isScientificActivity, {
    after: firstOptOutCursor,
    quietMs: 1_000,
  });
  expect(workflowCollector.eventsSince(enabledCursor).filter(isSettingsEvent)).toHaveLength(1);
  expect(workflowCollector.eventsSince(firstOptOutCursor).filter(isRejection)).toEqual([]);
  expect(failures).toEqual([]);
  await testInfo.attach(
    'usage-analytics-native-receipt',
    jsonAttachment({
      userDataProfile: userDataProfile.path,
      originalPid,
      restartedPid: reopenedApp.process().pid,
      setupCursor,
      setupEvent,
      firstOptOutCursor,
      enabledCursor,
      restartCursor,
      finalOptOutCursor,
      disabled,
      enabled,
      restored,
      revoked,
      event,
      settingsEvents: workflowCollector.eventsSince(enabledCursor).filter(isSettingsEvent),
      workflowObservations: workflowCollector
        .eventsSince(firstOptOutCursor)
        .filter((row) => row.event === 'workflow_action_observed'),
      scientificEvents: workflowCollector
        .eventsSince(firstOptOutCursor)
        .filter(isScientificActivity),
      failures,
    })
  );
});
