import { platform } from '../platform';
import {
  formatDevLogLine,
  interceptDevConsole,
  snapshotConsole,
  type ConsoleMethods,
} from './dev-console-capture';

const CUSTOM_LOG_PATH = import.meta.env.VITE_CLIENT_LOG_PATH as string | undefined;

interface DevConsoleState {
  logBuffer: string[];
  isWriting: boolean;
  initialized: boolean;
  flushInterval: ReturnType<typeof setInterval> | null;
}

declare global {
  interface Window {
    __devConsoleState?: DevConsoleState;
    __originalConsole?: ConsoleMethods;
    __trueOriginalConsole?: ConsoleMethods;
  }
}

function getState(): DevConsoleState {
  if (typeof window !== 'undefined') {
    if (!window.__devConsoleState) {
      window.__devConsoleState = {
        logBuffer: [],
        isWriting: false,
        initialized: false,
        flushInterval: null,
      };
    }
    return window.__devConsoleState!;
  }
  return { logBuffer: [], isWriting: false, initialized: false, flushInterval: null };
}

async function ensureLogDir() {
  try {
    if (CUSTOM_LOG_PATH) {
      const dir = CUSTOM_LOG_PATH.substring(0, CUSTOM_LOG_PATH.lastIndexOf('/'));
      await platform().fs.mkdir(dir, { recursive: true });
    }
  } catch {}
}

async function flushLogs() {
  const state = getState();
  if (state.isWriting || state.logBuffer.length === 0) {
    return;
  }

  let bridge: ReturnType<typeof platform> | null = null;
  try {
    bridge = platform();
  } catch {
    return;
  }

  state.isWriting = true;
  const logsToWrite = [...state.logBuffer];
  const count = logsToWrite.length;
  state.logBuffer = [];

  try {
    await ensureLogDir();
    const content = logsToWrite.join('\n') + '\n';

    if (CUSTOM_LOG_PATH) {
      await bridge.fs.writeTextFile(CUSTOM_LOG_PATH, content, { append: true });
    }
    window.__originalConsole?.log?.(`[DevConsole] Flushed ${count} logs`);
  } catch (err) {
    window.__originalConsole?.error?.('[DevConsole] Failed to write logs:', err);
  } finally {
    state.isWriting = false;
  }
}

function captureLog(level: string, args: unknown[]) {
  const state = getState();
  const line = formatDevLogLine(level, args);
  state.logBuffer.push(line);

  if (state.logBuffer.length >= 10) {
    flushLogs();
  }
}

export function initDevConsole(): void {
  if (import.meta.env.PROD) return;

  const state = getState();
  if (state.initialized) return;
  state.initialized = true;

  const originals = snapshotConsole();
  window.__originalConsole = { ...originals };
  interceptDevConsole(originals, captureLog);

  state.flushInterval = setInterval(flushLogs, 1000);

  const logPath = CUSTOM_LOG_PATH || 'AppData/logs/client.log';
  captureLog('info', [`[DevConsole] Initialized - logging to ${logPath}`]);
}
