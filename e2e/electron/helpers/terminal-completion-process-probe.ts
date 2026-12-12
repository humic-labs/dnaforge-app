export function installTerminalCompletionProcessProbe(): boolean {
  const key = '__e2e3347CompletionProcesses';
  if (Object.hasOwn(globalThis, key)) return false;
  const diagnostics = process.getBuiltinModule(
    'node:diagnostics_channel'
  ) as typeof import('node:diagnostics_channel');
  const childProcesses = process.getBuiltinModule(
    'node:child_process'
  ) as typeof import('node:child_process');
  interface Observation {
    startedAt: number;
    pid: number | null;
    durationMs?: number;
    exitCode?: number | null;
    signal?: string | null;
    killed?: boolean;
    stdoutBytes: number;
    stderrBytes: number;
    validJson?: boolean;
    hasGetChildItem?: boolean;
  }
  const observations: Observation[] = [];
  Object.defineProperty(globalThis, key, { value: observations, configurable: true });
  diagnostics.channel('child_process').subscribe((message: unknown) => {
    if (
      !message ||
      typeof message !== 'object' ||
      !('process' in message) ||
      !(message.process instanceof childProcesses.ChildProcess)
    )
      return;
    const child = message.process;
    const startedAt = Date.now();

    queueMicrotask(() => {
      const args = child.spawnargs;
      const encoded = Array.isArray(args) ? args.indexOf('-EncodedCommand') : -1;
      if (encoded < 0 || !args[encoded + 1] || observations.length >= 16) return;
      const program = Buffer.from(args[encoded + 1]!, 'base64').toString('utf16le');
      if (!program.includes('TabExpansion2 -inputScript')) return;
      const observation: Observation = {
        startedAt,
        pid: child.pid ?? null,
        stdoutBytes: 0,
        stderrBytes: 0,
      };
      observations.push(observation);
      let stdout = '';
      child.stdout?.on('data', (data: Buffer | string) => {
        observation.stdoutBytes += Buffer.byteLength(data);
        if (stdout.length < 128_000) stdout = (stdout + data.toString()).slice(0, 128_000);
      });
      child.stderr?.on('data', (data: Buffer | string) => {
        observation.stderrBytes += Buffer.byteLength(data);
      });
      child.once('close', (exitCode, signal) => {
        Object.assign(observation, {
          durationMs: Date.now() - startedAt,
          exitCode,
          signal,
          killed: child.killed,
        });
        try {
          const value: unknown = JSON.parse(stdout.trim());
          observation.validJson = true;
          observation.hasGetChildItem = (Array.isArray(value) ? value : [value]).some(
            (item: unknown) =>
              Boolean(
                item &&
                typeof item === 'object' &&
                'CompletionText' in item &&
                item.CompletionText === 'Get-ChildItem'
              )
          );
        } catch {
          observation.validJson = false;
        }
      });
    });
  });
  return true;
}
