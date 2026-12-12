// @vitest-environment jsdom
import { describe, it, expect } from 'vitest';
import {
  browserMemoryDatabase as db,
  clearMockData,
  MockFsModule,
  setMockFileContent,
} from './platform-mocks';

describe('MockFsModule.writeTextFile', () => {
  it('persists content that can be read back via readTextFile', async () => {
    await MockFsModule.writeTextFile('/test/file.gb', 'LOCUS test');
    const content = await MockFsModule.readTextFile('/test/file.gb');
    expect(content).toBe('LOCUS test');
  });

  it('reads the latest write as text and bytes when the representation changes', async () => {
    const path = '/test/note.txt';
    await MockFsModule.writeTextFile(path, 'old');
    await MockFsModule.writeFile(path, new Uint8Array([65]));
    expect(await MockFsModule.readTextFile(path)).toBe('A');

    await MockFsModule.writeTextFile(path, 'é!');
    expect(Array.from(await MockFsModule.readFile(path))).toEqual([195, 169, 33]);
    expect((await MockFsModule.stat(path)).size).toBe(3);
    expect(await MockFsModule.readTextFileSlice(path, 2)).toEqual({ text: 'é', bytesRead: 2 });
  });

  it('overwrites previously set content', async () => {
    setMockFileContent('/test/overwrite.gb', 'original');
    await MockFsModule.writeTextFile('/test/overwrite.gb', 'updated');
    const content = await MockFsModule.readTextFile('/test/overwrite.gb');
    expect(content).toBe('updated');
  });
});

it('retains independent writes when workspace file registration fails', async () => {
  clearMockData();
  const first = { path: '/notes/a.txt' };
  await db.registerWorkspaceFile(first);
  const pending = db.registerWorkspaceFile({ path: '/notes/b.txt', sizeBytes: -1 });
  await db.execute('INSERT INTO settings(key, value) VALUES(?, ?)', ['unrelated', 'keep']);
  await expect(pending).rejects.toThrow('Catalog file binding size is invalid.');
  expect(await db.select('SELECT path FROM catalog_entity_files')).toEqual([{ path: first.path }]);
  expect(await db.select('SELECT value FROM settings WHERE key = ?', ['unrelated'])).toEqual([
    { value: 'keep' },
  ]);
});
