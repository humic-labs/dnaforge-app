import { createHash } from 'node:crypto';
import { access, mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { strFromU8, unzipSync } from 'fflate';

import {
  prepareLocalBenchlingExportSource,
  sweepStalePreparedLocalBenchlingExportSources,
} from './local-export-source-preparation';
import { inspectNativeExportArchive, walkNativeExportArchive } from './native-export-archive';

const temporaryRoots: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryRoots.splice(0).map((path) => rm(path, { recursive: true })));
});

describe('prepareLocalBenchlingExportSource', () => {
  it('passes an original ZIP through unchanged', async () => {
    const root = await temporaryRoot();
    const sourcePath = join(root, 'Benchling export.zip');
    await writeFile(sourcePath, 'zip fixture');

    await expect(
      prepareLocalBenchlingExportSource({ sourcePath, stagingRootDir: join(root, 'staging') })
    ).resolves.toEqual({
      archivePath: sourcePath,
      sourceDisplayName: 'Benchling export.zip',
      managed: false,
    });
  });

  it('streams an unzipped export folder into an importable ZIP without adding a wrapper folder', async () => {
    const root = await temporaryRoot();
    const sourcePath = join(root, 'Benchling export');
    await mkdir(join(sourcePath, 'nested'), { recursive: true });
    const attachment = Buffer.alloc(320 * 1024, 'camera attachment');
    await writeFile(join(sourcePath, 'attachment.bin'), attachment);
    await writeFile(join(sourcePath, 'index.html'), '<html>export</html>');
    await writeFile(join(sourcePath, 'nested', 'sequence.gb'), 'LOCUS sequence');

    const prepared = await prepareLocalBenchlingExportSource({
      sourcePath,
      stagingRootDir: join(root, 'staging'),
    });

    expect(prepared.managed).toBe(true);
    expect(prepared.sourceDisplayName).toBe('Benchling export');
    const bytes = await readFile(prepared.archivePath);
    const files = unzipSync(bytes);
    expect(Object.keys(files)).toEqual(['attachment.bin', 'index.html', 'nested/sequence.gb']);
    expect(strFromU8(files['index.html'])).toBe('<html>export</html>');
    expect(strFromU8(files['nested/sequence.gb'])).toBe('LOCUS sequence');

    const archive = await inspectNativeExportArchive({
      kind: 'local_path',
      localPath: prepared.archivePath,
      logicalFilename: 'folder.zip',
      expectedSizeBytes: bytes.length,
      expectedSha256: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
    });
    const entries: string[] = [];
    await walkNativeExportArchive(archive, () => ({ kind: 'none' }), (entry) => {
      entries.push(entry.path);
    });
    expect(entries).toEqual(Object.keys(files));
  });

  it('rejects aliases inside the selected folder', async () => {
    const root = await temporaryRoot();
    const sourcePath = join(root, 'Benchling export');
    await mkdir(sourcePath);
    await writeFile(join(root, 'outside.html'), '<html>outside</html>');
    await symlink(join(root, 'outside.html'), join(sourcePath, 'linked.html'));

    await expect(
      prepareLocalBenchlingExportSource({ sourcePath, stagingRootDir: join(root, 'staging') })
    ).rejects.toThrow('contains an alias');
  });

  it('handles mid-stream write errors under backpressure without unhandled rejections', async () => {
    const root = await temporaryRoot();
    const sourcePath = join(root, 'Benchling export');
    const stagingRootDir = join(root, 'staging');
    await mkdir(sourcePath);
    await writeFile(join(sourcePath, 'entry.html'), 'x'.repeat(256 * 1024));

    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason);
    };
    process.on('unhandledRejection', onUnhandled);
    let createdPath = '';
    try {
      await expect(
        prepareLocalBenchlingExportSource({
          sourcePath,
          stagingRootDir,
          createOutputStream(archivePath) {
            createdPath = archivePath;
            let writes = 0;
            const stream = new Writable({
              highWaterMark: 16,
              write(_chunk, _encoding, callback) {
                writes += 1;
                if (writes === 1) {
                  setImmediate(() => {
                    callback(Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }));
                  });
                  return;
                }
                callback();
              },
            });
            return stream;
          },
        })
      ).rejects.toThrow(/ENOSPC/);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(unhandled).toEqual([]);
      expect(createdPath).not.toBe('');
      await expect(access(createdPath)).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('sweeps stale prepared ZIP archives while retaining active ones', async () => {
    const root = await temporaryRoot();
    const stagingRootDir = join(root, 'staging');
    await mkdir(stagingRootDir, { recursive: true });
    const staleZip = join(stagingRootDir, 'stale.zip');
    const retainedZip = join(stagingRootDir, 'active.zip');
    const otherFile = join(stagingRootDir, 'notes.txt');
    await writeFile(staleZip, 'stale');
    await writeFile(retainedZip, 'active');
    await writeFile(otherFile, 'keep');

    const removed = await sweepStalePreparedLocalBenchlingExportSources(stagingRootDir, {
      retainPaths: new Set([retainedZip]),
    });

    expect(removed).toBe(1);
    await expect(access(staleZip)).rejects.toMatchObject({ code: 'ENOENT' });
    await expect(access(retainedZip)).resolves.toBeUndefined();
    await expect(access(otherFile)).resolves.toBeUndefined();
  });
});

async function temporaryRoot(): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'benchling-export-source-'));
  temporaryRoots.push(root);
  return root;
}
