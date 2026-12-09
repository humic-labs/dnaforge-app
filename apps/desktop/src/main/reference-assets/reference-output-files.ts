import { link, lstat, mkdtemp, open, rm, writeFile } from 'node:fs/promises';

export async function assertOutputsAbsent(
  paths: readonly string[],
  operation: string
): Promise<void> {
  await Promise.all(
    paths.map(async (path) => {
      try {
        await lstat(path);
      } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return;
        throw error;
      }
      throw new Error(`${operation} output already exists: ${path}`);
    })
  );
}

interface OutputFiles {
  createStagingDirectory(prefix: string): Promise<string>;
  publish(source: string, destination: string): Promise<void>;
}

export async function withOutputFiles<T>(
  lockPath: string,
  busyMessage: string,
  work: (files: OutputFiles) => Promise<T>
): Promise<T> {
  try {
    await writeFile(lockPath, `${process.pid}\n`, { flag: 'wx', mode: 0o600, flush: true });
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'EEXIST') {
      throw new Error(`${busyMessage}: ${lockPath}`);
    }
    throw error;
  }

  let stagingDirectory: string | undefined;
  const published: string[] = [];
  try {
    return await work({
      async createStagingDirectory(prefix) {
        stagingDirectory = await mkdtemp(prefix);
        return stagingDirectory;
      },
      async publish(source, destination) {
        await link(source, destination);
        published.push(destination);
      },
    });
  } catch (error) {
    await Promise.all(published.map((path) => rm(path, { force: true })));
    throw error;
  } finally {
    if (stagingDirectory) await rm(stagingDirectory, { recursive: true, force: true });
    await rm(lockPath, { force: true });
  }
}

export async function writeCreateOnlyJson(path: string, value: unknown): Promise<void> {
  const handle = await open(path, 'wx', 0o600);
  try {
    await handle.writeFile(`${JSON.stringify(value, null, 2)}\n`, 'utf8');
    await handle.sync();
  } finally {
    await handle.close();
  }
}
