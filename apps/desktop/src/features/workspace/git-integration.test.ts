// @vitest-environment node

import { execFileSync, spawnSync } from 'node:child_process';
import { readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { withTemporaryDirectory } from '../../test/fixtures/temporary-directories';
import {
  gitAdd,
  gitCommitFile,
  gitFileLog,
  gitRepoRoot,
  gitRevertFile,
  gitShowCommit,
  gitStatus,
} from './git';

vi.mock('../../platform', () => ({
  platform: () => ({
    shell: {
      execute(command: string, args: string[], cwd: string) {
        const { status, stdout, stderr, error } = spawnSync(command, args, {
          cwd,
          encoding: 'utf8',
        });
        if (error) throw error;
        return { code: status, stdout, stderr };
      },
    },
  }),
}));

const SAMPLE_GENBANK = `LOCUS       pTest                   20 bp    DNA     circular
DEFINITION  Test plasmid.
FEATURES             Location/Qualifiers
     CDS             5..15
                     /label="TestGene"
ORIGIN
        1 atcgatcgat cgatcgatcg
//
`;

const EDITED_GENBANK = `LOCUS       pTest                   23 bp    DNA     circular
DEFINITION  Test plasmid.
FEATURES             Location/Qualifiers
     CDS             5..18
                     /label="TestGene"
ORIGIN
        1 atcgatcgat cccgatcgat cga
//
`;

describe('workspace file history', () => {
  let root: string;
  let file: string;

  withTemporaryDirectory('waypoint-git-test-', (dir) => {
    root = realpathSync(dir);
    file = join(root, 'test.gb');
    for (const args of [
      ['init'],
      ['config', 'user.email', 'test@test.com'],
      ['config', 'user.name', 'Test'],
    ]) {
      execFileSync('git', args, { cwd: root, stdio: 'pipe' });
    }
    writeFileSync(file, SAMPLE_GENBANK);
  });

  it('finds the repository and reverts to the index before the first commit', async () => {
    expect(await gitRepoRoot(file)).toBe(root);
    expect(await gitFileLog(file, root)).toEqual([]);
    await gitAdd(root, [file]);
    expect(await gitFileLog(file, root)).toEqual([]);
    writeFileSync(file, EDITED_GENBANK);
    await gitRevertFile(file, root);
    expect(readFileSync(file, 'utf8')).toBe(SAMPLE_GENBANK);
  });

  it('records a staged baseline, reverts working changes, and reads both committed versions', async () => {
    await gitAdd(root, [file]);
    await gitCommitFile(file, 'Initial version', root);
    const baseline = await gitFileLog(file, root);
    expect(baseline.map((commit) => commit.message)).toEqual(['Initial version']);
    const first = baseline[0]!.hash;

    writeFileSync(file, EDITED_GENBANK);
    expect((await gitStatus(root)).get('test.gb')).toBe('modified');
    expect(execFileSync('git', ['diff', '--', file], { cwd: root, encoding: 'utf8' })).toContain(
      'ccc'
    );
    expect(await gitShowCommit(file, first, root)).toBe(SAMPLE_GENBANK);
    await gitRevertFile(file, root);
    expect(readFileSync(file, 'utf8')).toBe(SAMPLE_GENBANK);

    writeFileSync(file, EDITED_GENBANK);
    await gitCommitFile(file, 'Added insertion', root);
    const history = await gitFileLog(file, root);
    expect(history.map((commit) => commit.message)).toEqual(['Added insertion', 'Initial version']);
    const latest = history[0]!.hash;
    expect(latest).not.toBe(first);
    expect(history[1]!.hash).toBe(first);
    expect(await gitShowCommit(file, first, root)).toBe(SAMPLE_GENBANK);
    expect(await gitShowCommit(file, latest, root)).toBe(EDITED_GENBANK);
  });
});
