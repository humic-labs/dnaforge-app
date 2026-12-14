import { test, expect } from './harness-fixtures';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

test('harness page loads puc19 and attaches __diag', async ({ harness, page }) => {
  await harness.open('puc19');

  const hasDiag = await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    return typeof (window as unknown as DesktopTestWindow).__diag?.events === 'function';
  });
  expect(hasDiag, 'window.__diag should be attached').toBe(true);

  const events = await harness.events();
  expect(events.length, 'events should be captured during initial render').toBeGreaterThan(0);

  const layoutEvents = await harness.eventsOfType('layout');
  expect(layoutEvents.length).toBeGreaterThan(0);
  const firstLayout = layoutEvents[0];
  expect(firstLayout.sequenceLength).toBe(2686);
  expect(firstLayout.totalHeight).toBeGreaterThan(0);
  expect(firstLayout.isCircular).toBe(true);

  const renderFrames = await harness.eventsOfType('render-frame');
  expect(renderFrames.length, 'canvas should render at least once').toBeGreaterThan(0);
});

test('scroll produces scroll events and viewportRef updates', async ({ harness }) => {
  await harness.open('puc19');
  await harness.clearEvents();

  await harness.setScrollTop(100);
  await harness.wait(200);

  const scrollEvents = await harness.eventsOfType('scroll');
  expect(scrollEvents.length, 'scroll event should fire').toBeGreaterThan(0);

  const refUpdates = await harness.eventsOfType('ref-update');
  const viewportUpdates = refUpdates.filter((e) => e.name === 'viewportRef');
  expect(
    viewportUpdates.length,
    'viewportRef should update when scrollTop changes'
  ).toBeGreaterThan(0);
});

test('no errors on clean puc19 load', async ({ harness }) => {
  await harness.open('puc19');

  const errorEvents = await harness.eventsOfType('error');
  const consoleErrors = (await harness.eventsOfType('console')).filter((e) => e.level === 'error');

  expect(errorEvents, 'no window.onerror events').toEqual([]);
  expect(consoleErrors, 'no console.error events').toEqual([]);
});
