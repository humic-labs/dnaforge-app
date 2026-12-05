// @vitest-environment jsdom
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import {
  DESKTOP_EVENTS,
  createDesktopEvent,
  desktopEventBus,
  emitDesktopEvent,
  onDesktopEvent,
} from './desktop-event-bus';

const SHARED_DIR = dirname(fileURLToPath(import.meta.url));
const SRC_DIR = dirname(SHARED_DIR);

function walkProdFiles(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkProdFiles(full, out);
    } else if (/\.(ts|tsx)$/.test(entry.name) && !/\.test\.(ts|tsx)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

describe('DesktopEventBus', () => {
  it('delivers typed payloads and unsubscribes cleanly', () => {
    const received: Array<{ path?: string | null; workspaceRoot?: string | null }> = [];
    const unsubscribe = onDesktopEvent('waypoint:workspace-files-changed', (detail) => {
      received.push(detail ?? {});
    });

    try {
      emitDesktopEvent('waypoint:workspace-files-changed', {
        path: '/ws/plasmid.gb',
        workspaceRoot: '/ws',
      });
      expect(received).toEqual([{ path: '/ws/plasmid.gb', workspaceRoot: '/ws' }]);
    } finally {
      unsubscribe();
    }

    emitDesktopEvent('waypoint:workspace-files-changed', { path: '/ws/ignored.gb' });
    expect(received).toHaveLength(1);
  });

  it('supports void events and stays interoperable with standard window CustomEvent listeners', () => {
    const domSpy = vi.fn();
    const busSpy = vi.fn();
    window.addEventListener(DESKTOP_EVENTS.closeActiveTab, domSpy);
    const unsubscribe = desktopEventBus.on('waypoint:close-active-tab', busSpy);

    try {
      desktopEventBus.emit('waypoint:close-active-tab');
      expect(domSpy).toHaveBeenCalledTimes(1);
      expect(busSpy).toHaveBeenCalledTimes(1);
    } finally {
      window.removeEventListener(DESKTOP_EVENTS.closeActiveTab, domSpy);
      unsubscribe();
    }
  });

  it('creates typed CustomEvent instances suitable for WeakMap correlation before dispatch', () => {
    const tags = new WeakMap<Event, string>();
    let observedTag: string | undefined;
    const unsubscribe = onDesktopEvent('waypoint:open-entity', (detail, event) => {
      observedTag = `${tags.get(event)}:${String((detail as { entityId?: string }).entityId)}`;
    });

    try {
      const event = createDesktopEvent('waypoint:open-entity', { entityId: 'ent-1' });
      tags.set(event, 'intent-1');
      window.dispatchEvent(event);
      expect(observedTag).toBe('intent-1:ent-1');
    } finally {
      unsubscribe();
    }
  });

  it('keeps production code free of raw waypoint:* CustomEvent string literals', () => {
    const rawPattern =
      /(?:new\s+(?:Custom)?Event|(?:add|remove)EventListener)\(\s*['"]waypoint:[a-z0-9-]+['"]/;
    const violations: string[] = [];

    for (const file of walkProdFiles(SRC_DIR)) {
      if (file === join(SHARED_DIR, 'desktop-event-bus.ts')) continue;
      const content = readFileSync(file, 'utf8');
      if (rawPattern.test(content)) {
        violations.push(relative(SRC_DIR, file));
      }
    }

    expect(violations).toEqual([]);
  });
});
