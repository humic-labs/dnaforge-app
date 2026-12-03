import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineBlob } from '@waypoint/workspace-revisions';

vi.mock('../platform', () => ({
  platform: () => ({
    fs: {
      exists: async (path: string) => existsSync(path),
      readTextFile: async (path: string) => readFileSync(path, 'utf8'),
    },
    shell: {
      execute: async (command: string, args: string[], cwd: string) => ({
        code: 0,
        stdout: execFileSync(command, args, { cwd, encoding: 'utf8' }),
        stderr: '',
      }),
    },
  }),
}));

import { buildSequencePackageDocument, sequencePackagePaths } from '../db/sequence-package';
import { commitSequenceFileHistory } from './sequence-document-save-completion';

const genbank =
  'LOCUS       pUC19  12 bp    DNA     circular SYN\nORIGIN\n        1 acgtacgtacgt\n//\n';

describe('commitSequenceFileHistory', () => {
  let root: string;
  const git = (args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'sequence-file-history-'));
    git(['init', '--quiet']);
    git(['config', 'user.name', 'DNAForge Test']);
    git(['config', 'user.email', 'test@dnaforge.invalid']);
    writeFileSync(join(root, 'pUC19.gb'), genbank);
    git(['add', '.']);
    git(['commit', '--quiet', '-m', 'Initial project']);
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('commits an untracked package product together with its package identity', async () => {
    const packageRoot = join(root, 'pUC19');
    const paths = sequencePackagePaths(packageRoot);
    mkdirSync(paths.metaDir, { recursive: true });
    renameSync(join(root, 'pUC19.gb'), join(packageRoot, 'pUC19.gb'));
    writeFileSync(
      paths.metaPath,
      JSON.stringify(
        buildSequencePackageDocument({
          id: 'pUC19-sequence',
          name: 'pUC19',
          product: {
            file: 'pUC19.gb',
            topology: 'circular',
            genBankChecksum: defineBlob(new TextEncoder().encode(genbank)).hash,
          },
        })
      )
    );
    mkdirSync(join(root, 'notes'));
    writeFileSync(join(root, 'notes/unrelated.txt'), 'staged user work\n');
    git(['add', 'notes/unrelated.txt']);

    await commitSequenceFileHistory(join(packageRoot, 'pUC19.gb'), 'Initial version', root);

    const committed = git(['show', '--name-only', '--format=', 'HEAD']).split('\n');
    expect(committed).toContain('pUC19/pUC19.gb');
    expect(committed).toContain('pUC19/.forge/plasmid.json');
    expect(committed).not.toContain('notes/unrelated.txt');
    expect(git(['status', '--porcelain', '--', 'pUC19', 'notes'])).toBe('A  notes/unrelated.txt');
  });

  it('commits a loose sequence file by itself', async () => {
    writeFileSync(join(root, 'loose.gb'), genbank);

    await commitSequenceFileHistory(join(root, 'loose.gb'), 'Initial version', root);

    expect(git(['show', '--name-only', '--format=', 'HEAD'])).toBe('loose.gb');
  });
});
