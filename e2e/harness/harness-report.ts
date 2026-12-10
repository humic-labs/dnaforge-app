import { expect, test } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'fs';
import { dirname } from 'path';
import type { DiagEvent, DiagEventType, Harness } from './harness-fixtures';

export async function writeEventsArtifact(testName: string, harness: Harness): Promise<string> {
  const events = await harness.events();
  const safeName = testName.replace(/[^a-z0-9._-]/gi, '_');
  const path = test.info().outputPath(`${safeName}.events.jsonl`);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, events.map((e) => JSON.stringify(e)).join('\n') + '\n');
  return path;
}

export function formatTimeline(events: DiagEvent[], last = 15): string {
  const tail = events.slice(-last);
  return tail.map(formatEvent).join('\n');
}

function formatEvent(e: DiagEvent): string {
  const t = `t=${e.t.toFixed(1).padStart(8)}`;
  switch (e.type) {
    case 'scroll':
      return `[${t}] scroll       scrollTop=${e.scrollTop} scrollHeight=${e.scrollHeight} clientHeight=${e.clientHeight}`;
    case 'layout':
      return `[${t}] layout       totalH=${e.totalHeight} lines=${e.totalLineCount} lineH=${e.lineH.toFixed(1)} lazy=${e.lazyMode} seqLen=${e.sequenceLength}`;
    case 'ref-update':
      return `[${t}] ref-update   ${e.name} prev=${summarizeValue(e.prev)} next=${summarizeValue(e.next)}`;
    case 'render-frame':
      return `[${t}] render-frame durMs=${e.durMs.toFixed(2)}`;
    case 'console':
      return `[${t}] console.${e.level.padEnd(5)} ${truncate(e.msg, 120)}`;
    case 'error':
      return `[${t}] error        ${truncate(e.msg, 120)}`;
    case 'marker':
      return `[${t}] marker       ${e.label}${e.data ? ' ' + JSON.stringify(e.data) : ''}`;
    default: {
      const { t: _t, type, ...fields } = e as unknown as { t: number; type: string };
      return `[${t}] ${type.padEnd(12)} ${truncate(JSON.stringify(fields), 120)}`;
    }
  }
}

function summarizeValue(v: unknown): string {
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') return String(v);
  try {
    const s = JSON.stringify(v);
    return truncate(s, 80);
  } catch {
    return '[unserializable]';
  }
}

function truncate(s: string, max: number): string {
  return s.length > max ? s.slice(0, max - 3) + '...' : s;
}

export async function assertScrollStable(
  harness: Harness,
  expected: number,
  toleranceBp: number,
  context: string
): Promise<void> {
  const actual = await harness.getScrollTop();
  const events = await harness.events();
  const resetEvents = events
    .filter((e) => e.type === 'scroll')
    .filter((e) => (e as Extract<DiagEvent, { type: 'scroll' }>).scrollTop === 0);
  const drift = Math.abs(actual - expected);

  const timeline = formatTimeline(events, 12);

  if (drift > toleranceBp) {
    throw new Error(
      `ScrollStable FAIL (${context})\n` +
        `  Expected scrollTop within ${toleranceBp} of ${expected}\n` +
        `  Actual:   ${actual}  (drift ${drift})\n` +
        `  Recent events:\n${indent(timeline, 4)}\n`
    );
  }

  expect(resetEvents.length, `${context}: no unexpected scroll-to-0 resets`).toBe(0);
}

export async function assertScrollHeightMatchesLayout(harness: Harness): Promise<void> {
  const layoutEvents = await harness.eventsOfType('layout');
  if (layoutEvents.length === 0) {
    throw new Error('ScrollHeightMatchesLayout FAIL: no layout events captured');
  }
  const latest = layoutEvents[layoutEvents.length - 1];
  const domScrollHeight = await harness.getScrollHeight();
  if (domScrollHeight !== latest.totalHeight) {
    throw new Error(
      `ScrollHeightMatchesLayout FAIL\n` +
        `  Expected DOM scrollHeight === layout.totalHeight\n` +
        `  layout.totalHeight: ${latest.totalHeight}\n` +
        `  DOM scrollHeight:   ${domScrollHeight}\n` +
        `  Delta:              ${domScrollHeight - latest.totalHeight}\n`
    );
  }
}

export async function assertNoErrors(harness: Harness, context: string): Promise<void> {
  const errorEvents = await harness.eventsOfType('error');
  const consoleEvents = await harness.eventsOfType('console');
  const consoleErrors = consoleEvents.filter((e) => e.level === 'error');

  if (errorEvents.length > 0 || consoleErrors.length > 0) {
    throw new Error(
      `NoErrors FAIL (${context})\n` +
        `  window.onerror events: ${errorEvents.length}\n` +
        errorEvents.map((e) => `    - ${truncate(e.msg, 100)}`).join('\n') +
        `\n  console.error events: ${consoleErrors.length}\n` +
        consoleErrors.map((e) => `    - ${truncate(e.msg, 100)}`).join('\n') +
        `\n`
    );
  }
}

function indent(s: string, n: number): string {
  const pad = ' '.repeat(n);
  return s
    .split('\n')
    .map((line) => pad + line)
    .join('\n');
}

export function summarizeEvents(events: DiagEvent[]): Record<DiagEventType, number> {
  const out = Object.create(null) as Record<string, number>;
  for (const e of events) out[e.type] = (out[e.type] || 0) + 1;
  return out as Record<DiagEventType, number>;
}
