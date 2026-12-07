import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  clearMockData,
  seedMockData,
  setFileTree,
  setMockFileContent,
} from '../test/platform-mocks';
import { initializeTestSchema } from '../test/initializeTestSchema';
import { platform } from '../platform';
import {
  buildSequencePackageDocument,
  serializeSequencePackageDocument,
} from '../db/sequence-package';
import { reconcileWorkspaceRoot } from './workspace-reconcile';

const root = '/project';
const packageRoot = `${root}/Existing sequence`;
const metaPath = `${packageRoot}/.forge/plasmid.json`;

beforeEach(async () => {
  clearMockData();
  await initializeTestSchema();
  setFileTree(root, [{ name: 'Existing sequence', isDirectory: true }]);
  setFileTree(packageRoot, [{ name: 'Existing sequence.gb', isDirectory: false }]);
  setMockFileContent(
    `${packageRoot}/Existing sequence.gb`,
    'LOCUS existing 4 bp DNA\nORIGIN\n 1 atgc\n//\n'
  );
  const document = JSON.parse(
    serializeSequencePackageDocument(
      buildSequencePackageDocument({
        id: 'retained-sequence-id',
        name: 'Existing sequence',
        product: { file: 'Existing sequence.gb' },
      })
    )
  );
  document.formatVersion = 8;
  setMockFileContent(metaPath, JSON.stringify(document));
});

afterEach(() => vi.restoreAllMocks());

describe('filesystem discovery of old native sequence packages', () => {
  it('uses the owning project root for the admitted marker upgrade', async () => {
    const fs = platform().fs;
    const atomic = fs.writeWorkspaceTextFileAtomic.bind(fs);
    const write = vi.spyOn(fs, 'writeWorkspaceTextFileAtomic').mockImplementation(async (input) => {
      if (input.workspaceRoot !== root) throw new Error('The package is not the owning project.');
      return atomic(input);
    });

    const result = await reconcileWorkspaceRoot(root);

    expect(write).toHaveBeenCalledWith(
      expect.objectContaining({ workspaceRoot: root, path: metaPath, mode: 'replace' })
    );
    expect(result.errors).toEqual([]);
    const current = JSON.parse(await fs.readTextFile(metaPath));
    expect(current.id).toBe('retained-sequence-id');
    expect(current.formatVersion).toBe(9);
  });

  it('reports a failed marker migration and preserves the old source bytes', async () => {
    const fs = platform().fs;
    const original = await fs.readTextFile(metaPath);
    vi.spyOn(fs, 'writeWorkspaceTextFileAtomic').mockRejectedValue(
      new Error('A competing source version prevents marker publication.')
    );

    const result = await reconcileWorkspaceRoot(root);

    expect(result.errors).toContainEqual({
      path: metaPath,
      message: 'A competing source version prevents marker publication.',
    });
    expect(await fs.readTextFile(metaPath)).toBe(original);
  });
});

describe('legacy file migration during reconstruction', () => {
  const pinned = '/pinned';
  const refusal = 'This content change requires one active writable owning project.';
  type WorkspaceApi = { migrateLegacyProjectFiles?: unknown };

  beforeEach(() => {
    setFileTree(pinned, [{ name: 'loose.gb', isDirectory: false }]);
    setMockFileContent(`${pinned}/loose.gb`, 'LOCUS loose 4 bp DNA\nORIGIN\n 1 atgc\n//\n');
  });

  afterEach(() => {
    delete (platform().workspace as WorkspaceApi).migrateLegacyProjectFiles;
  });

  it.each([
    ['reference', 0],
    ['writable', 1],
  ] as const)('asks the owner to convert loose files only in a %s project', async (mode, calls) => {
    seedMockData('workspaces', [
      { id: 41, name: 'Pinned', path: pinned, access_mode: mode, created_at: 1 },
    ]);
    const migrate = vi.fn(async () => {
      if (mode !== 'writable') throw new Error(refusal);
      return { healedFileCount: 0, migrationIssues: [] };
    });
    (platform().workspace as WorkspaceApi).migrateLegacyProjectFiles = migrate;

    const result = await reconcileWorkspaceRoot(pinned, { strict: true });

    expect(migrate).toHaveBeenCalledTimes(calls);
    expect(result.migrationIssues ?? []).toEqual([]);
    expect(result.errors).toEqual([]);
  });
});
