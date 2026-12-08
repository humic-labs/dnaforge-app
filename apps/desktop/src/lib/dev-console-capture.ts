const levels = ['log', 'warn', 'error', 'info', 'debug'] as const;
type Level = (typeof levels)[number];
export type ConsoleMethods = Pick<Console, Level>;

export function snapshotConsole(): ConsoleMethods {
  const { log, warn, error, info, debug } = console;
  return { log, warn, error, info, debug };
}

export function formatDevLogLine(level: string, args: unknown[]): string {
  const timestamp = new Date().toISOString();
  const message = args
    .map((arg) => {
      if (typeof arg === 'object') {
        try {
          return JSON.stringify(arg, null, 2);
        } catch {}
      }
      return String(arg);
    })
    .join(' ');
  return `[${timestamp}] [${level.toUpperCase()}] ${message}`;
}

export function interceptDevConsole(
  originals: ConsoleMethods,
  capture: (level: Level, args: unknown[]) => void
): () => void {
  for (const level of levels) {
    console[level] = (...args) => {
      capture(level, args);
      originals[level].apply(console, args);
    };
  }

  const error = (event: ErrorEvent) => {
    capture('error', [
      `Uncaught Error: ${event.message}`,
      `at ${event.filename}:${event.lineno}:${event.colno}`,
    ]);
  };
  const rejection = (event: PromiseRejectionEvent) => {
    capture('error', ['Unhandled Promise Rejection:', event.reason]);
  };
  window.addEventListener('error', error);
  window.addEventListener('unhandledrejection', rejection);
  return () => {
    for (const level of levels) console[level] = originals[level];
    window.removeEventListener('error', error);
    window.removeEventListener('unhandledrejection', rejection);
  };
}
