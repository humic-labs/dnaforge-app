import { link, mkdtemp, open, rename, rm, writeFile, type FileHandle } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { readSceneManifest } from './annotation-scene-manifest-read';

let directory: string;
let path: string;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'annotation-scene-manifest-'));
  path = join(directory, 'scene.json');
  await writeFile(path, '{"revision":1}');
});

afterEach(async () => {
  vi.restoreAllMocks();
  await rm(directory, { recursive: true, force: true });
});

async function pauseNextRead() {
  const probe = await open(path, 'r');
  const prototype: FileHandle = Object.getPrototypeOf(probe);
  await probe.close();
  const read = prototype.readFile;
  let started!: () => void;
  let release!: () => void;
  const entered = new Promise<void>((resolve) => (started = resolve));
  const resume = new Promise<void>((resolve) => (release = resolve));
  vi.spyOn(prototype, 'readFile').mockImplementationOnce(async function (this: FileHandle) {
    started();
    await resume;
    return read.call(this);
  });
  return { entered, release, prototype };
}

it('parses overlapping reads once and reads the file again after they finish', async () => {
  const { entered, release, prototype } = await pauseNextRead();
  const parse = vi.spyOn(JSON, 'parse');
  const first = readSceneManifest(path);
  await entered;
  const stat = vi.spyOn(prototype, 'stat');
  const second = readSceneManifest(path);
  try {
    await vi.waitFor(() => expect(stat).toHaveBeenCalledTimes(1));
    await stat.mock.results[0].value;
  } finally {
    release();
  }
  expect(await Promise.all([first, second])).toEqual([{ revision: 1 }, { revision: 1 }]);
  expect(parse.mock.calls.filter(([value]) => value === '{"revision":1}')).toHaveLength(1);
  await readSceneManifest(path);
  expect(parse.mock.calls.filter(([value]) => value === '{"revision":1}')).toHaveLength(2);
});

it('keeps overlapping reads through different filenames independent', async () => {
  const alias = join(directory, 'alias');
  await link(path, alias);
  const { entered, release } = await pauseNextRead();
  const original = readSceneManifest(path);
  try {
    await entered;
    expect(await readSceneManifest(alias)).toEqual({ revision: 1 });
  } finally {
    release();
    await original;
  }
});

it('opens the new revision when publication replaces a file during an earlier read', async () => {
  const { entered, release } = await pauseNextRead();
  const original = readSceneManifest(path);
  try {
    await entered;
    const replacement = join(directory, 'replacement');
    await writeFile(replacement, '{"revision":2}');
    await rename(replacement, path);
    expect(await readSceneManifest(path)).toEqual({ revision: 2 });
  } finally {
    release();
    await original;
  }
  expect(await original).toEqual({ revision: 1 });
});

it('reads a corrected manifest after a parse failure', async () => {
  await writeFile(path, '{');
  await expect(readSceneManifest(path)).rejects.toThrow(SyntaxError);
  await writeFile(path, '{"revision":2}');
  expect(await readSceneManifest(path)).toEqual({ revision: 2 });
});
