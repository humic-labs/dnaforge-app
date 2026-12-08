'use client';

import { useEffect } from 'react';
import { platform } from '../../platform';
import {
  formatDevLogLine,
  interceptDevConsole,
  snapshotConsole,
} from '../../lib/dev-console-capture';

const DEFAULT_LOG_FILE = 'logs/client.log';

const CUSTOM_LOG_PATH = import.meta.env.VITE_CLIENT_LOG_PATH as string | undefined;

interface DevConsoleState {
  logBuffer: string[];
  isWriting: boolean;
}

let writeFailed = false;

function getState(): DevConsoleState {
  if (typeof window !== 'undefined') {
    if (!window.__devConsoleState) {
      window.__devConsoleState = {
        logBuffer: [],
        isWriting: false,
        initialized: false,
        flushInterval: null,
      };
      console.info('[DevConsoleCapture] Created window state');
    }
    return window.__devConsoleState;
  }
  console.warn('[DevConsoleCapture] window undefined - using fallback state!');
  return { logBuffer: [], isWriting: false };
}

async function ensureLogDir() {
  try {
    if (CUSTOM_LOG_PATH) {
      const dir = CUSTOM_LOG_PATH.substring(0, CUSTOM_LOG_PATH.lastIndexOf('/'));
      await platform().fs.mkdir(dir, { recursive: true });
    } else {
      const appData = await platform().path.appDataDir();
      await platform().fs.mkdir(`${appData}/logs`, { recursive: true });
    }
  } catch {}
}

async function flushLogs() {
  const state = getState();
  if (writeFailed) {
    state.logBuffer = [];
    return;
  }
  if (state.isWriting || state.logBuffer.length === 0) {
    return;
  }

  state.isWriting = true;
  const logsToWrite = [...state.logBuffer];
  state.logBuffer = [];

  try {
    await ensureLogDir();
    const content = logsToWrite.join('\n') + '\n';

    if (CUSTOM_LOG_PATH) {
      await platform().fs.writeTextFile(CUSTOM_LOG_PATH, content, { append: true });
    } else {
      const appData = await platform().path.appDataDir();
      await platform().fs.writeTextFile(`${appData}/${DEFAULT_LOG_FILE}`, content, {
        append: true,
      });
    }
  } catch (err) {
    writeFailed = true;
    state.logBuffer = [];
    window.__originalConsole?.error?.(
      '[DevConsoleCapture] Log file unavailable; console capture to file is off for this window:',
      err
    );
  } finally {
    state.isWriting = false;
  }
}

function captureLog(level: string, args: unknown[]) {
  if (writeFailed) return;
  const state = getState();
  const line = formatDevLogLine(level, args);
  state.logBuffer.push(line);

  window.__originalConsole?.log?.(
    `[DevConsoleCapture] Captured: ${level} - buffer size: ${state.logBuffer.length}`
  );

  if (state.logBuffer.length >= 10) {
    flushLogs();
  }
}

export function DevConsoleCapture() {
  useEffect(() => {
    if (import.meta.env.PROD) return;

    if (!window.__trueOriginalConsole) window.__trueOriginalConsole = snapshotConsole();
    const originals = window.__trueOriginalConsole;
    window.__originalConsole = originals;
    const restore = interceptDevConsole(originals, captureLog);
    const flushInterval = setInterval(flushLogs, 1000);

    const logPath = CUSTOM_LOG_PATH || 'AppData/logs/client.log';
    captureLog('info', [`[DevConsoleCapture] Initialized - logging to ${logPath}`]);

    return () => {
      restore();
      clearInterval(flushInterval);

      flushLogs();
    };
  }, []);

  return null;
}
