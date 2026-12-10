import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { test as base, expect, type Page } from '@playwright/test';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';
import { waitForCanvasContent, waitForPaintFlush } from '../helpers/wait-for-settled';
import { harnessFixturePath } from './harness-fixture-files';

export type DiagEvent =
  | { t: number; type: 'scroll'; scrollTop: number; scrollHeight: number; clientHeight: number }
  | {
      t: number;
      type: 'layout';
      totalHeight: number;
      totalLineCount: number;
      lineH: number;
      lazyMode: boolean;
      computeRangeFirst: number;
      computeRangeLast: number;
      sequenceLength: number;
      isCircular: boolean;
    }
  | { t: number; type: 'ref-update'; name: string; prev: unknown; next: unknown }
  | {
      t: number;
      type: 'render-frame';
      durMs: number;
      layoutMs: number;
      drawMs: number;
      source?: 'main' | 'worker';
      visibleLineCount?: number;
      visibleAnnotationCount?: number;
      annotationsMs?: number;
      sequenceMs?: number;
      complementMs?: number;
      otherMs?: number;
    }
  | { t: number; type: 'console'; level: 'log' | 'warn' | 'error'; msg: string }
  | { t: number; type: 'error'; msg: string; stack?: string }
  | { t: number; type: 'marker'; label: string; data?: Record<string, unknown> };

export type DiagEventType = DiagEvent['type'];

export const GENOMES = {
  puc19: { expectedBp: 2686, circular: true, label: 'pUC19' },
  s288c_chr1: { expectedBp: 230_218, circular: false, label: 'S288C Chr I' },
  s288c_chr4: { expectedBp: 1_531_933, circular: false, label: 'S288C Chr IV' },
  ecoli: { expectedBp: 4_641_652, circular: true, label: 'E. coli MG1655' },
  linear: { expectedBp: 78_345, circular: false, label: 'MG1655 region' },
  origin_introns: { expectedBp: 603, circular: true, label: 'Origin-spanning spliced CDS' },
} as const;

export type GenomeName = keyof typeof GENOMES;
export type CompleteGenomeName = 'ecoli';

export interface HarnessStateSnapshot {
  zoomLevel: number | null;
  scrollTop: number;
  canvasWidth: number;
  canvasHeight: number;
  layoutVersion: number;
  t: number;
}

export interface ScrollWriteEntry {
  t: number;
  from: number;
  to: number;
  stackTop: string;
}

export interface CanvasResizeEntry {
  t: number;
  w: number;
  h: number;
}

export interface BpSample {
  t: number;
  bp: number | null;
}

export class Harness {
  constructor(private page: Page) {}

  async open(name: GenomeName, opts: { zoomStart?: number } = {}): Promise<void> {
    const params = new URLSearchParams({ harness: name });
    if (opts.zoomStart !== undefined) {
      params.set('zoomStart', String(opts.zoomStart));
    }
    await this.page.goto(`/?${params.toString()}`);

    await this.page.waitForFunction(
      () => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const d = (window as unknown as DesktopTestWindow).__diag;
        if (!d || typeof d.enable !== 'function') return false;
        d.enable();
        return true;
      },
      null,
      { timeout: 10000 }
    );

    await this.page.waitForSelector('[data-testid="harness-root"]', { timeout: 30000 });
    await this.page.waitForSelector('[data-testid="sequence-scroll-container"]', {
      timeout: 10000,
    });

    await this.page.waitForFunction(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      () => typeof (window as unknown as DesktopTestWindow).__harnessState === 'function',
      null,
      { timeout: 5000 }
    );

    await this.page.waitForFunction(
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      () => typeof (window as unknown as DesktopTestWindow).__harnessAnchor === 'object',
      null,
      { timeout: 5000 }
    );

    const expected = GENOMES[name];
    await this.page.waitForFunction(
      ({ expectedBp, circular }) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const events = (window as unknown as DesktopTestWindow).__diag?.events?.() ?? [];
        return events.some(
          (event: DiagEvent) =>
            event.type === 'layout' &&
            event.sequenceLength === expectedBp &&
            event.isCircular === circular
        );
      },
      { expectedBp: expected.expectedBp, circular: expected.circular },
      { timeout: 5000 }
    );

    await waitForCanvasContent(this.page, { timeout: 5000 }).catch(() =>
      waitForPaintFlush(this.page, 2)
    );
  }

  async snapshot(): Promise<HarnessStateSnapshot> {
    return this.page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (window as unknown as DesktopTestWindow).__harnessState();
    });
  }

  async scrollWrites(): Promise<ScrollWriteEntry[]> {
    return this.page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (window as unknown as DesktopTestWindow).__scrollWriteLog ?? [];
    });
  }

  async canvasResizes(): Promise<CanvasResizeEntry[]> {
    return this.page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (window as unknown as DesktopTestWindow).__canvasResizeLog ?? [];
    });
  }

  async resetBenchLogs(): Promise<void> {
    await this.page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as unknown as DesktopTestWindow).__benchReset?.();
    });
  }

  async startSampling(cx: number, cy: number): Promise<void> {
    await this.page.evaluate(
      ({ cx, cy }) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (window as unknown as DesktopTestWindow).__harnessAnchor?.startSampling(cx, cy);
      },
      { cx, cy }
    );
  }

  async stopSampling(): Promise<BpSample[]> {
    return this.page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return (window as unknown as DesktopTestWindow).__harnessAnchor?.stopSampling() ?? [];
    });
  }

  async bpAt(cx: number, cy: number, scanRange = 0): Promise<number | null> {
    return this.page.evaluate(
      ({ cx, cy, scanRange }) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        const a = (window as unknown as DesktopTestWindow).__harnessAnchor;
        if (!a?.bpAt) return null;
        const first = a.bpAt(cx, cy);
        if (first !== null && first !== undefined) return first;
        if (scanRange <= 0) return null;
        for (let dy = 1; dy <= scanRange; dy++) {
          const up = a.bpAt(cx, cy - dy);
          if (up !== null && up !== undefined) return up;
          const down = a.bpAt(cx, cy + dy);
          if (down !== null && down !== undefined) return down;
        }
        return null;
      },
      { cx, cy, scanRange }
    );
  }

  async events(): Promise<DiagEvent[]> {
    return this.page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const d = (window as unknown as DesktopTestWindow).__diag;
      return d?.events() ?? [];
    });
  }

  async eventsOfType<T extends DiagEventType>(
    ...types: T[]
  ): Promise<Extract<DiagEvent, { type: T }>[]> {
    const all = await this.events();
    return all.filter((e) => (types as string[]).includes(e.type)) as Extract<
      DiagEvent,
      { type: T }
    >[];
  }

  async clearEvents(): Promise<void> {
    await this.page.evaluate(() => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window as unknown as DesktopTestWindow).__diag?.clear();
    });
  }

  async marker(label: string, data?: Record<string, unknown>): Promise<void> {
    await this.page.evaluate(
      ({ label, data }) => {
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
        (window as unknown as DesktopTestWindow).__diag?.capture({ type: 'marker', label, data });
      },
      { label, data }
    );
  }

  async setScrollTop(target: number): Promise<number> {
    return this.page.evaluate((target) => {
      const el = document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]');
      if (!el) throw new Error('sequence-scroll-container not found');
      el.scrollTop = target;
      return el.scrollTop;
    }, target);
  }

  async getScrollTop(): Promise<number> {
    return this.page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]');
      return el?.scrollTop ?? -1;
    });
  }

  async getScrollHeight(): Promise<number> {
    return this.page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]');
      return el?.scrollHeight ?? -1;
    });
  }

  async wait(ms: number): Promise<void> {
    await this.page.waitForTimeout(ms);
  }
}

export type HarnessFixtures = {
  harness: Harness;
};

async function serveHarnessFixtures(page: Page): Promise<void> {
  await page.route('**/harness-fixtures/*', (route) => {
    const path = harnessFixturePath(basename(new URL(route.request().url()).pathname));
    if (!path) return route.fulfill({ status: 404, body: 'Unknown harness fixture' });
    return route.fulfill({ contentType: 'text/plain', body: readFileSync(path) });
  });
}

export const test = base.extend<HarnessFixtures>({
  harness: async ({ page }, use) => {
    await serveHarnessFixtures(page);
    await use(new Harness(page));
  },
});

export { expect };
