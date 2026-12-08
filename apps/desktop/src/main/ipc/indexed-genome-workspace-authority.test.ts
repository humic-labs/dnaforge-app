import { temporaryDirectoryFixture } from '../../test/fixtures/temporary-directories';
import { mkdir, symlink, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { resolveCanonicalPath } from './path-allowlist';
import { assertIndexedGenomeWorkspaceAuthority } from './indexed-genome-workspace-authority';

const makeTemporaryDirectory = temporaryDirectoryFixture();

describe('indexed genome workspace authority', () => {
  it('rejects a source replaced by an outside-workspace symlink after renderer admission', async () => {
    const fixtureRoot = await makeTemporaryDirectory('dnaforge-indexed-authority-');
    const workspaceRoot = join(fixtureRoot, 'workspace');
    const outsideRoot = join(fixtureRoot, 'outside');
    await Promise.all([mkdir(workspaceRoot), mkdir(outsideRoot)]);
    const sourcePath = join(workspaceRoot, 'reference.fa');
    const faiPath = join(workspaceRoot, 'reference.fa.fai');
    const outsidePath = join(outsideRoot, 'private.fa');
    await Promise.all([
      writeFile(sourcePath, '>chr1\nACGT\n'),
      writeFile(faiPath, 'chr1\t4\t6\t4\t5\n'),
      writeFile(outsidePath, '>secret\nTTTT\n'),
    ]);
    const canonicalWorkspaceRoot = await resolveCanonicalPath(workspaceRoot);
    const manifest = {
      fastaPath: await resolveCanonicalPath(sourcePath),
      faiPath: await resolveCanonicalPath(faiPath),
      workspaceRootPaths: [canonicalWorkspaceRoot],
    };

    await expect(assertIndexedGenomeWorkspaceAuthority(manifest)).resolves.toBeUndefined();

    await unlink(sourcePath);
    await symlink(outsidePath, sourcePath);

    await expect(assertIndexedGenomeWorkspaceAuthority(manifest)).rejects.toThrow(
      /escaped its admitted workspace/
    );
  });

  it('rejects malformed renderer-supplied workspace authority', async () => {
    await expect(
      assertIndexedGenomeWorkspaceAuthority({
        fastaPath: '/tmp/reference.fa',
        faiPath: '/tmp/reference.fa.fai',
        workspaceRootPaths: [],
      })
    ).rejects.toThrow(/Invalid indexed-genome workspace authority/);
  });
});
