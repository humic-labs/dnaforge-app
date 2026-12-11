// @electron-lane linux
import {
  expect,
  nativeWorkflowPrivacy,
  test,
  workflowConsent,
} from './helpers/native-workflow-telemetry';
import { isScenarioPresetReady } from '../helpers/desktop-test-window';

test.use({ workflowInteractionCapture: true });

test('static ancestor observations retain direct targets and stay distinct from accepted handlers', async ({
  page,
  workflowCollector,
}) => {
  await page.waitForFunction(isScenarioPresetReady);
  await page.evaluate(async () => {
    const apply = window.__scenarios?.applyDevScenarioPreset;
    if (!apply) throw new Error('Native scenario materializer is unavailable');
    await apply('real-assembly-gibson-pcr-pcr');
  });
  await workflowConsent(page);
  const toggle = page.getByTestId('assembly-drawer-toggle');
  await expect(toggle).toBeVisible();
  const roots = await page.evaluate(() =>
    window.__workspaceStore.getState().folders.map((folder) => folder.path)
  );
  await nativeWorkflowPrivacy(workflowCollector, roots);
  await workflowCollector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });
  const after = workflowCollector.cursor();
  const wasOpen = (await toggle.getAttribute('aria-pressed')) === 'true';
  expect(wasOpen).toBe(true);
  await toggle.locator('span').click();
  await expect(toggle).toHaveAttribute('aria-pressed', String(!wasOpen));
  const nested = await workflowCollector.waitForAcceptedEvent(
    (event) =>
      event.event === 'interaction_observed' &&
      event.properties?.event_type === 'click' &&
      event.properties.control_id === 'assembly-drawer-toggle',
    { after, timeoutMs: 15_000 }
  );
  expect(nested.properties).toMatchObject({
    target_tag: 'span',
    control_id: 'assembly-drawer-toggle',
    control_relation: 'ancestor',
  });
  expect(nested.properties).not.toHaveProperty('target_test_id');
  expect(nested.properties).not.toHaveProperty('target_id');
  await workflowCollector.waitForAcceptedEvent(
    (event) =>
      event.event === 'interaction_observed' &&
      event.properties?.event_type === 'focusin' &&
      event.properties.control_id === 'assembly-drawer-toggle' &&
      event.properties.control_relation === 'direct',
    { after, timeoutMs: 15_000 }
  );
  const directAfter = workflowCollector.cursor();
  await toggle.click({ position: { x: 2, y: 2 } });
  await expect(toggle).toHaveAttribute('aria-pressed', String(wasOpen));
  const direct = await workflowCollector.waitForAcceptedEvent(
    (event) =>
      event.event === 'interaction_observed' &&
      event.properties?.event_type === 'click' &&
      event.properties.control_id === 'assembly-drawer-toggle',
    { after: directAfter, timeoutMs: 15_000 }
  );
  expect(direct.properties).toMatchObject({
    target_tag: 'button',
    target_test_id: 'assembly-drawer-toggle',
    control_id: 'assembly-drawer-toggle',
    control_relation: 'direct',
  });
  const inspection = await workflowCollector.waitForAcceptedEvent(
    (event) =>
      event.event === 'workflow_action_observed' &&
      event.properties?.workflow === 'assembly' &&
      event.properties.workflow_action === 'inspect' &&
      event.properties.action_phase === 'commit',
    { after: directAfter, timeoutMs: 15_000 }
  );
  expect(inspection.properties).toMatchObject({
    workflow_status: 'ready',
    result_count: 2,
    selected_count: 2,
    value_delivered: false,
    usable_result: false,
  });
  for (const field of ['action_id', 'effect_id'])
    expect(inspection.properties?.[field]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu
    );
  const nonOpeningAfter = workflowCollector.cursor();
  await toggle.press('Space');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  const key = await workflowCollector.waitForAcceptedEvent(
    (event) =>
      event.event === 'interaction_observed' &&
      event.properties?.event_type === 'keydown' &&
      event.properties.control_id === 'assembly-drawer-toggle',
    { after: directAfter, timeoutMs: 15_000 }
  );
  for (const event of [nested, direct, key]) {
    for (const field of [
      'target_text',
      'target_label',
      'key',
      'code',
      'action_id',
      'effect_id',
      'action_phase',
      'outcome_kind',
      'value_delivered',
      'usable_result',
      'success',
    ])
      expect(event.properties).not.toHaveProperty(field);
  }
  await workflowCollector.expectNoEvent(
    (event) =>
      ['workflow_action_observed', 'meaningful_activity_completed'].includes(event.event ?? ''),
    { after: nonOpeningAfter, quietMs: 1_000 }
  );
  expect(
    workflowCollector
      .eventsSince(directAfter)
      .filter(
        (event) =>
          event.event === 'workflow_action_observed' &&
          event.properties?.workflow === 'assembly' &&
          event.properties.workflow_action === 'inspect'
      )
  ).toHaveLength(1);
  const clicks = workflowCollector
    .eventsSince(after)
    .filter(
      (event) =>
        event.event === 'interaction_observed' &&
        event.properties?.event_type === 'click' &&
        event.properties.control_id === 'assembly-drawer-toggle'
    );
  expect(clicks).toHaveLength(3);
  await nativeWorkflowPrivacy(workflowCollector, roots);
});
