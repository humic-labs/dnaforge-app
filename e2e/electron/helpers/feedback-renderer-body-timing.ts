import { createRequire } from 'node:module';
import { basename, dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath, pathToFileURL } from 'node:url';
import type { TestInfo } from '@playwright/test';

interface ProtocolMessage {
  id?: number;
  sessionId?: string;
  method?: string;
  params?: { requestId?: string; response?: { url: string } };
  error?: unknown;
}

type Logger = (direction: 'send' | 'receive', message: ProtocolMessage) => void;
type LoggerFactory = (logger?: Logger) => Logger;

interface BodyRead {
  startMs: number;
  endMs?: number;
  durationMs?: number;
  success?: boolean;
}

export class FeedbackRendererBodyTiming {
  private status: 'not-started' | 'installed' | 'unavailable' = 'not-started';
  private entry?: string;
  private readonly reads: BodyRead[] = [];

  async duringRelaunch<T>(rendererUrl: string, launch: () => Promise<T>): Promise<T> {
    let restore: (() => void) | undefined;
    try {
      restore = this.install(rendererUrl);
    } catch {
      restore = undefined;
    }
    this.status = restore ? 'installed' : 'unavailable';
    try {
      return await launch();
    } finally {
      restore?.();
    }
  }

  private install(rendererUrl: string): (() => void) | undefined {
    const index = fileURLToPath(rendererUrl);
    const require = createRequire(__filename);
    const { rendererEntryAssets } = require('../check-build.cjs');
    const assets: string[] = rendererEntryAssets({
      rendererIndexHtml: index,
      rendererRoot: dirname(index),
    });
    if (assets.length !== 1) return;
    const [entry] = assets;
    const entryUrl = pathToFileURL(entry).href;
    const playwright = createRequire(require.resolve('playwright/package.json'));
    const core = dirname(playwright.resolve('playwright-core/package.json'));
    const { helper }: { helper: { debugProtocolLogger: LoggerFactory } } = require(
      join(core, 'lib/server/helper.js')
    );
    const original = helper.debugProtocolLogger;
    if (typeof original !== 'function') return;
    const wrap: LoggerFactory = (existing) => {
      const observe = this.connectionLogger(entryUrl);
      return original.call(helper, (direction, message) => {
        existing?.(direction, message);
        observe(direction, message);
      });
    };
    this.entry = basename(entry);
    helper.debugProtocolLogger = wrap;
    return () => {
      if (helper.debugProtocolLogger === wrap) helper.debugProtocolLogger = original;
    };
  }

  private connectionLogger(entryUrl: string): Logger {
    const requests = new Set<string>();
    const pending = new Map<string, BodyRead>();
    return (direction, message) => {
      const session = message.sessionId ?? '';
      if (direction === 'receive' && message.method === 'Network.responseReceived') {
        const request = session + '/' + message.params?.requestId;
        if (message.params?.response?.url === entryUrl) requests.add(request);
        else requests.delete(request);
      } else if (direction === 'send' && message.method === 'Network.getResponseBody') {
        if (requests.has(session + '/' + message.params?.requestId)) {
          const read = { startMs: performance.now() };
          this.reads.push(read);
          pending.set(session + '/' + message.id, read);
        }
      } else if (direction === 'receive' && message.id !== undefined) {
        const key = session + '/' + message.id;
        const read = pending.get(key);
        if (read) {
          read.endMs = performance.now();
          read.durationMs = read.endMs - read.startMs;
          read.success = !message.error;
          pending.delete(key);
        }
      }
    };
  }

  async attach(testInfo: TestInfo): Promise<void> {
    const name = 'feedback-relaunch-renderer-body-timing';
    try {
      await testInfo.attach(name, {
        contentType: 'application/json',
        body: Buffer.from(
          JSON.stringify({
            status: this.status,
            entry: this.entry,
            method: 'Network.getResponseBody',
            timeOriginMs: performance.timeOrigin,
            reads: this.reads,
          })
        ),
      });
    } catch {
      testInfo.annotations.push({ type: 'diagnostic-unavailable', description: name });
    }
  }
}
