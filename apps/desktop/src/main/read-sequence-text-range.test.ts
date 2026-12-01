import {
  mkdtemp,
  mkdir,
  open,
  realpath,
  rename,
  rm,
  symlink,
  truncate,
  writeFile,
} from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_SEQUENCE_TEXT_RANGE_BYTES } from '../shared/sequence-text-range';
import { createTestDb } from './__tests__/test-db';
import { ensureWorkspaceOwnerInDb } from './catalog-projection-commands';
import { createDocumentOpenSource } from './document-open-source';
import { readSequenceTextRange, readSequenceTextSourceRevision } from './read-sequence-text-range';
import { ensureSchema } from './schema';

vi.mock('electron', () => ({
  app: { getPath: (name: string) => (name === 'home' ? homedir() : tmpdir()) },
  BrowserWindow: { getAllWindows: () => [] },
  ipcMain: { handle: vi.fn() },
}));

describe('sequence text range reader', () => {
  const prefix = Buffer.from('@first\nACGT\n+\n!!!!\n');
  const suffix = Buffer.from('@last\nTGCA\n+\n####\n');
  const tailOffset = 2 ** 31 + 73;
  const expectedSize = tailOffset + suffix.length;
  let root: string;
  let workspaceRoot: string;
  let path: string;
  let db: ReturnType<typeof createTestDb>;

  beforeEach(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'dnaforge-sequence-range-')));
    workspaceRoot = join(root, 'project');
    path = join(workspaceRoot, 'reads.FQ');
    await mkdir(workspaceRoot);
    await writeFile(path, prefix);
    const handle = await open(path, 'r+');
    try {
      await handle.write(suffix, 0, suffix.length, tailOffset);
    } finally {
      await handle.close();
    }
    db = createTestDb();
    ensureSchema(db, ':memory:');
    ensureWorkspaceOwnerInDb(db, workspaceRoot);
  });

  afterEach(async () => {
    db?.close();
    if (root) await rm(root, { force: true, recursive: true });
  });

  it('reads the beginning and exact tail past 2 GiB with the same revision', async () => {
    const input = { path, workspaceRoot, expectedSize };
    const revision = await readSequenceTextSourceRevision(db, input);
    const first = await readSequenceTextRange(db, {
      ...input,
      offset: 0,
      length: MAX_SEQUENCE_TEXT_RANGE_BYTES,
    });
    expect(first.revision).toBe(revision);
    expect(first.bytes).toHaveLength(MAX_SEQUENCE_TEXT_RANGE_BYTES);
    expect(Buffer.from(first.bytes.subarray(0, prefix.length))).toEqual(prefix);
    const last = await readSequenceTextRange(db, {
      ...input,
      revision,
      offset: tailOffset,
      length: suffix.length,
    });
    expect(Buffer.from(last.bytes)).toEqual(suffix);
    expect(last.revision).toBe(revision);
    const preflight = createDocumentOpenSource(db, workspaceRoot, path, workspaceRoot);
    expect(await preflight.forPath(path).readPrefix(path, prefix.length)).toEqual(prefix);
    expect(await preflight.verifyCurrent()).toBe(revision);
  });

  it('rejects unsafe ranges and a mismatched source size', async () => {
    const input = { path, workspaceRoot, expectedSize, offset: 0, length: 1 };
    for (const invalid of [
      { length: MAX_SEQUENCE_TEXT_RANGE_BYTES + 1 },
      { length: 0 },
      { offset: -1 },
      { offset: Number.MAX_SAFE_INTEGER + 1 },
      { offset: tailOffset + 0.5 },
      { offset: expectedSize },
    ]) {
      await expect(readSequenceTextRange(db, { ...input, ...invalid })).rejects.toThrow(RangeError);
    }
    await expect(
      readSequenceTextRange(db, { ...input, expectedSize: expectedSize - 1 })
    ).rejects.toMatchObject({ code: 'changed' });
  });

  it('rejects pinned ranges after a same-size file replacement', async () => {
    const input = { path, workspaceRoot, expectedSize, offset: tailOffset, length: suffix.length };
    const { revision } = await readSequenceTextRange(db, input);
    const replacement = join(workspaceRoot, 'replacement.FQ');
    await writeFile(replacement, '@different\nTGCA\n+\n!!!!\n');
    await truncate(replacement, expectedSize);
    await rename(replacement, path);
    await expect(readSequenceTextRange(db, { ...input, revision })).rejects.toMatchObject({
      code: 'changed',
    });
    await expect(readSequenceTextSourceRevision(db, { ...input, revision })).rejects.toMatchObject({
      code: 'changed',
    });
  });

  it('rejects lexical and canonical paths outside the active project', async () => {
    const outside = join(root, 'outside.fastq');
    await writeFile(outside, prefix);
    await truncate(outside, expectedSize);
    const input = { workspaceRoot, expectedSize, offset: 0, length: prefix.length };
    await expect(readSequenceTextRange(db, { ...input, path: outside })).rejects.toMatchObject({
      code: 'permission',
    });
    const link = join(workspaceRoot, 'link.fastq');
    await symlink(outside, link);
    await expect(readSequenceTextRange(db, { ...input, path: link })).rejects.toMatchObject({
      code: 'permission',
    });
    db.prepare('UPDATE workspaces SET archived_at = ? WHERE path = ?').run(
      Date.now(),
      workspaceRoot
    );
    await expect(readSequenceTextRange(db, { ...input, path })).rejects.toMatchObject({
      code: 'project',
    });
  });

  it('admits indexed loose FASTA, GenBank and GFF3 and refuses compressed and unrelated paths', async () => {
    const input = { workspaceRoot, expectedSize, offset: 0, length: prefix.length };
    for (const name of ['sequence.fasta', 'sequence.gb', 'sequence.gff3']) {
      const indexed = join(workspaceRoot, name);
      await writeFile(indexed, prefix);
      await truncate(indexed, expectedSize);
      const result = await readSequenceTextRange(db, { ...input, path: indexed });
      expect(Buffer.from(result.bytes)).toEqual(prefix);
    }
    for (const name of ['reads.fastq.gz', 'reads.fq.gz', 'sequence.fasta.gz', 'large.txt']) {
      const unsupported = join(workspaceRoot, name);
      await writeFile(unsupported, prefix);
      await truncate(unsupported, expectedSize);
      await expect(
        readSequenceTextRange(db, { ...input, path: unsupported })
      ).rejects.toMatchObject({
        code: 'unsupported-format',
      });
    }
  });
});
