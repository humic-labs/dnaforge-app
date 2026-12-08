import { platform } from '../platform';

let logDir: string | undefined;

async function ensureDirectory(path: string): Promise<void> {
  try {
    await platform().fs.mkdir(path, { recursive: true });
  } catch {}
}

async function readRecentServiceCalls(directory: string): Promise<unknown[]> {
  try {
    const content = await platform().fs.readTextFile(`${directory}/service-calls.jsonl`);
    return content
      .split('\n')
      .filter((line) => line.trim())
      .map((line) => JSON.parse(line))
      .slice(-10);
  } catch {
    return [];
  }
}

export async function captureDebugSnapshot(
  getAppState: () => Record<string, unknown>,
  note?: string
) {
  const appData = await platform().path.appDataDir();
  const snapshotDir = `${appData}/snapshots`;
  await ensureDirectory(snapshotDir);
  if (!logDir) {
    const root = await platform().path.appDataDir();
    logDir = `${root.endsWith('/') ? root : root + '/'}logs`;
    await ensureDirectory(logDir);
  }
  const capturedAt = new Date().toISOString();
  const filePath = `${snapshotDir}/debug-${capturedAt.replace(/:/g, '-')}.json`;
  await ensureDirectory(snapshotDir);
  const snapshot = {
    metadata: { capturedAt, version: '1.0', ...(note && { note }) },
    serviceCalls: await readRecentServiceCalls(logDir),
    appState: getAppState(),
  };
  await platform().fs.writeTextFile(filePath, JSON.stringify(snapshot, null, 2));
  return { filePath };
}
