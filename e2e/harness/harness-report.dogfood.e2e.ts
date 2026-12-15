import { test, expect } from './harness-fixtures';
import {
  assertScrollStable,
  assertScrollHeightMatchesLayout,
  assertNoErrors,
  writeEventsArtifact,
  summarizeEvents,
  formatTimeline,
} from './harness-report';

test('assertScrollStable produces surgical failure report', async ({ harness }) => {
  await harness.open('puc19');
  await harness.setScrollTop(10);
  await harness.wait(200);

  let error: Error | null = null;
  try {
    await assertScrollStable(harness, 500, 50, 'dogfood-scenario');
  } catch (e) {
    error = e as Error;
  }

  expect(error, 'assertScrollStable should throw when drift exceeds tolerance').toBeTruthy();
  const msg = error!.message;

  expect(msg).toContain('ScrollStable FAIL');
  expect(msg).toContain('dogfood-scenario');
  expect(msg).toContain('Expected scrollTop within 50 of 500');
  expect(msg).toContain('Actual:');
  expect(msg).toContain('drift');
  expect(msg).toContain('Recent events:');
  expect(msg).toMatch(/scroll\s+scrollTop=/);
});

test('writeEventsArtifact saves a JSONL file', async ({ harness }) => {
  await harness.open('puc19');
  await harness.setScrollTop(50);
  await harness.wait(100);

  const path = await writeEventsArtifact('dogfood-artifact', harness);
  expect(path).toMatch(/\.events\.jsonl$/);

  const fs = await import('fs');
  const content = fs.readFileSync(path, 'utf-8');
  const lines = content
    .trim()
    .split('\n')
    .filter((l) => l.length > 0);
  expect(lines.length).toBeGreaterThan(0);
  for (const line of lines) {
    const parsed = JSON.parse(line);
    expect(parsed).toHaveProperty('t');
    expect(parsed).toHaveProperty('type');
  }
});

test('summarizeEvents counts by type', async ({ harness }) => {
  await harness.open('puc19');
  await harness.setScrollTop(50);
  await harness.wait(100);

  const events = await harness.events();
  const summary = summarizeEvents(events);

  expect(summary.layout, 'layout events present').toBeGreaterThan(0);
  expect(summary['render-frame'], 'render-frame events present').toBeGreaterThan(0);
  expect(summary['ref-update'], 'ref-update events present').toBeGreaterThan(0);
});

test('formatTimeline produces readable lines', async ({ harness }) => {
  await harness.open('puc19');
  await harness.setScrollTop(50);
  await harness.wait(100);

  const events = await harness.events();
  const tl = formatTimeline(events, 5);
  const lines = tl.split('\n');
  expect(lines.length).toBe(5);
  for (const line of lines) expect(line).toMatch(/^\[t=\s*[\d.]+\]/);
});

test('assertScrollHeightMatchesLayout passes on a clean load', async ({ harness }) => {
  await harness.open('puc19');
  await assertScrollHeightMatchesLayout(harness);
});

test('assertNoErrors passes on a clean load', async ({ harness }) => {
  await harness.open('puc19');
  await assertNoErrors(harness, 'dogfood-clean');
});
