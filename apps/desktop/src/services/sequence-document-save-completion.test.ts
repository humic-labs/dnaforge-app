import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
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
import {
  commitSequenceFileHistory,
  completeSavedSequenceDocument,
} from './sequence-document-save-completion';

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

describe('completeSavedSequenceDocument history commit', () => {
  let root: string;
  const git = (args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'sequence-save-completion-')));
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

  it('reports committed when another writer already committed the saved file', async () => {
    const sourcePath = join(root, 'pUC19.gb');
    writeFileSync(sourcePath, genbank.replace('acgtacgtacgt', 'acgtacgtacga'));
    git(['commit', '--quiet', '-am', 'reconcile: capture working changes']);

    const completion = await completeSavedSequenceDocument(
      { documentId: 'pUC19', sourcePath },
      'Apply reviewed sequencing mutations',
      async () => {}
    );

    expect(completion).toEqual({ status: 'committed', repositoryRoot: root });
  });

  it('reports commit-failed when the saved file is still not in history', async () => {
    const sourcePath = join(root, 'pUC19.gb');
    writeFileSync(sourcePath, genbank.replace('acgtacgtacgt', 'acgtacgtacga'));
    writeFileSync(join(root, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\nexit 1\n', {
      mode: 0o755,
    });

    const completion = await completeSavedSequenceDocument(
      { documentId: 'pUC19', sourcePath },
      'Apply reviewed sequencing mutations',
      async () => {}
    );

    expect(completion.status).toBe('commit-failed');
    expect(git(['status', '--porcelain'])).toBe('M  pUC19.gb');
  });
});
