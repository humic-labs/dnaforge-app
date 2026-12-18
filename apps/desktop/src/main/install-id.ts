import { chmodSync, existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs';
import { join } from 'path';
import { randomUUID } from 'crypto';

const INSTALL_ID_FILE = 'install-id';

const INSTALL_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const installIdCache = new Map<string, string>();

export function readPersistedInstallId(appDataPath: string): string | null {
  try {
    const id = readFileSync(join(appDataPath, INSTALL_ID_FILE), 'utf8').trim();
    return INSTALL_ID_RE.test(id) ? id.toLowerCase() : null;
  } catch {
    return null;
  }
}

export function getDurableInstallId(appDataPath: string): string | null {
  const existing = readPersistedInstallId(appDataPath);
  if (existing || existsSync(join(appDataPath, INSTALL_ID_FILE))) return existing;
  const id = getInstallId(appDataPath);
  return readPersistedInstallId(appDataPath) === id ? id : null;
}

export function getInstallId(appDataPath: string): string {
  const filePath = join(appDataPath, INSTALL_ID_FILE);
  const cached = installIdCache.get(filePath);
  if (cached) return cached;

  const persisted = readPersistedInstallId(appDataPath);
  if (persisted) {
    installIdCache.set(filePath, persisted);
    try {
      chmodSync(filePath, 0o600);
    } catch {
      void 0;
    }
    return persisted;
  }

  const id = randomUUID().toLowerCase();
  installIdCache.set(filePath, id);
  try {
    writeInstallIdAtomically(filePath, id);
  } catch {
    void 0;
  }
  return id;
}

function writeInstallIdAtomically(filePath: string, id: string): void {
  const tempPath = `${filePath}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tempPath, id, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    try {
      renameSync(tempPath, filePath);
    } catch (error) {
      if (!existsSync(filePath)) throw error;
      unlinkSync(filePath);
      renameSync(tempPath, filePath);
    }
    chmodSync(filePath, 0o600);
  } finally {
    if (existsSync(tempPath)) unlinkSync(tempPath);
  }
}
