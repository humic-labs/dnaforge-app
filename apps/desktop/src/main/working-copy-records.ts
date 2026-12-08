import { randomUUID } from 'node:crypto';
import { access, mkdir, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { syncDirectory } from './fs-durability';

type FailedPublication = 'remove-temporary' | 'retain-temporary';

export async function writeWorkingCopyRecord(
  path: string,
  value: unknown,
  failedPublication: FailedPublication = 'remove-temporary'
): Promise<void> {
  const directory = dirname(path);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  const file = await open(temporary, 'wx', 0o600);
  try {
    await file.writeFile(JSON.stringify(value), 'utf8');
    await file.sync();
  } finally {
    await file.close();
  }
  try {
    await rename(temporary, path);
    await syncDirectory(directory);
  } catch (error) {
    if (failedPublication === 'remove-temporary') await rm(temporary, { force: true });
    throw error;
  }
}

export function createWorkingCopyMigration(
  profileDirectory: () => string,
  folder: string,
  field: 'pendingPaths' | 'pendingIds',
  invalidRecordMessage: string
) {
  const path = () => join(profileDirectory(), folder, 'legacy-migration-v1.json');
  let running = false;
  let pending: readonly string[] | undefined;
  return {
    get running() {
      return running;
    },
    begin() {
      running = true;
    },
    async pending(): Promise<readonly string[] | undefined> {
      if (running) return undefined;
      if (pending) return pending;
      try {
        const record: { complete?: unknown; pendingIds?: unknown; pendingPaths?: unknown } | null =
          JSON.parse(await readFile(path(), 'utf8'));
        const entries = record?.[field];
        if (
          record?.complete !== true ||
          !Array.isArray(entries) ||
          entries.some((id) => typeof id !== 'string')
        )
          throw new Error(invalidRecordMessage);
        pending = entries;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        try {
          await access(join(profileDirectory(), 'IndexedDB'));
          return undefined;
        } catch (profileError) {
          if ((profileError as NodeJS.ErrnoException).code !== 'ENOENT') throw profileError;
          pending = [];
        }
      }
      return pending;
    },
    async complete(entries: readonly string[], failedPublication?: FailedPublication) {
      await writeWorkingCopyRecord(
        path(),
        { version: 1, complete: true, [field]: entries },
        failedPublication
      );
      pending = [...entries];
      running = false;
    },
  };
}
