import { mkdir, mkdtemp, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { resolveFilesystemDocumentTarget } from './filesystem-target';

let temporary: string;
let root: string;
let alias: string;
const io = {
  async stat(path: string) {
    const file = await stat(path);
    return {
      isFile: file.isFile(),
      isDirectory: file.isDirectory(),
      size: file.size,
      canonicalPath: await realpath(path),
    };
  },
  exists: async () => false,
  readDir: async () => [],
};
const open = (path: string, mountedAliases: string[]) =>
  resolveFilesystemDocumentTarget({ kind: 'file', path }, io, [
    { name: 'Project', path: root, addedAt: 0, mountedAliases },
  ]);
beforeEach(async () => {
  temporary = await realpath(await mkdtemp(join(tmpdir(), 'mounted-sequence-')));
  root = join(temporary, 'project');
  alias = join(temporary, 'alias');
  await mkdir(join(root, 'source'), { recursive: true });
  await writeFile(join(root, 'source', 'source.gb'), 'fixture');
  await symlink(root, alias, 'dir');
});
afterEach(async () => {
  await rm(temporary, { recursive: true, force: true });
});

it('uses the same document path for checking and opening an explicitly mounted sequence', async () => {
  const file = join(root, 'source', 'source.gb');
  expect(await open(join(alias, 'source', 'source.gb'), [alias])).toEqual(await open(file, []));
});

it('keeps an unmounted alias on the ordinary project admission path', async () => {
  const path = join(alias, 'source', 'source.gb');
  expect(await open(path, [])).toMatchObject({ target: { path } });
});

it('refuses a mounted alias that now points at a different project', async () => {
  const other = join(temporary, 'other');
  await mkdir(other);
  await writeFile(join(other, 'source.gb'), 'other');
  await rm(alias);
  await symlink(other, alias, 'dir');
  await expect(open(join(alias, 'source.gb'), [alias])).rejects.toMatchObject({ code: 'project' });
});
