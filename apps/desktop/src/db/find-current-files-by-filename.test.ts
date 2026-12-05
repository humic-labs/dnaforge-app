import { describe, expect, it, vi, beforeEach } from 'vitest';

import { findCurrentFilesByFilename } from './find-current-files-by-filename';
import { buildSequencePackageDocument, serializeSequencePackageDocument } from './sequence-package';

const selectMock = vi.fn();
const readTextFileMock = vi.fn();

vi.mock('../platform', () => ({
  platform: () => ({ db: { select: selectMock }, fs: { readTextFile: readTextFileMock } }),
}));

const ROOT = '/ws/alpha';

function row(path: string, extra: Record<string, unknown> = {}) {
  return {
    path,
    relative_path: path.startsWith(`${ROOT}/`) ? path.slice(ROOT.length + 1) : null,
    content_hash: 'git:abc123',
    object_uuid: 'uuid-1',
    entity_id: 'ent-1',
    status: 'current',
    ...extra,
  };
}

function packageMeta(productFile: string): string {
  return serializeSequencePackageDocument(
    buildSequencePackageDocument({ id: 'pkg-1', name: 'pkg', product: { file: productFile } })
  );
}

function selectByQuery(input: { files?: unknown[]; packages?: unknown[] }) {
  selectMock.mockImplementation(async (sql: string) =>
    String(sql).includes('file_kind IN') ? (input.packages ?? []) : (input.files ?? [])
  );
}

beforeEach(() => {
  selectMock.mockReset();
  readTextFileMock.mockReset();
});

describe('findCurrentFilesByFilename', () => {
  it('returns in-root current matches', async () => {
    selectByQuery({ files: [row(`${ROOT}/sequences/E1010m_CD/E1010m_CD.gb`)] });

    const found = await findCurrentFilesByFilename('E1010m_CD.gb', ROOT);

    expect(found).toEqual([
      {
        path: 'sequences/E1010m_CD/E1010m_CD.gb',
        contentHash: 'git:abc123',
        objectUuid: 'uuid-1',
        entityId: 'ent-1',
      },
    ]);
  });

  it('🟥 ESCAPES the LIKE wildcards in the filename', async () => {
    selectMock.mockResolvedValue([]);

    await findCurrentFilesByFilename('B0034m_BC.gb', ROOT);

    const [sql, params] = selectMock.mock.calls[0];
    expect(String(sql)).toContain("ESCAPE '\\'");
    expect(String(params[0])).toBe('%/B0034m\\_BC.gb');
  });

  it('escapes a percent sign too', async () => {
    selectMock.mockResolvedValue([]);
    await findCurrentFilesByFilename('100%_pure.gb', ROOT);
    expect(String(selectMock.mock.calls[0][1][0])).toBe('%/100\\%\\_pure.gb');
  });

  it('excludes rows outside the owning root', async () => {
    selectByQuery({
      files: [
        row(`${ROOT}/a/E1010m_CD.gb`),
        row('/ws/beta/a/E1010m_CD.gb', { relative_path: 'a/E1010m_CD.gb' }),
      ],
    });

    const found = await findCurrentFilesByFilename('E1010m_CD.gb', ROOT);
    expect(found.map((f) => f.path)).toEqual(['a/E1010m_CD.gb']);
  });

  it('does not treat a shared-prefix sibling root as in-root', async () => {
    selectByQuery({
      files: [row('/ws/alpha-archive/a/E1010m_CD.gb', { relative_path: 'a/E1010m_CD.gb' })],
    });

    expect(await findCurrentFilesByFilename('E1010m_CD.gb', ROOT)).toEqual([]);
  });

  it('asks only for CURRENT bindings', async () => {
    selectMock.mockResolvedValue([]);
    await findCurrentFilesByFilename('x.gb', ROOT);
    expect(String(selectMock.mock.calls[0][0])).toMatch(/status\s*=\s*'current'/);
  });

  it('returns every in-root match so the caller can judge ambiguity', async () => {
    selectByQuery({ files: [row(`${ROOT}/kits/pUC19.gb`), row(`${ROOT}/backup/pUC19.gb`)] });

    const found = await findCurrentFilesByFilename('pUC19.gb', ROOT);
    expect(found).toHaveLength(2);
  });

  it('derives the relative path when the column is null', async () => {
    selectByQuery({ files: [row(`${ROOT}/a/b.gb`, { relative_path: null })] });
    const found = await findCurrentFilesByFilename('b.gb', ROOT);
    expect(found[0].path).toBe('a/b.gb');
  });

  it('returns nothing for an empty filename or missing root', async () => {
    expect(await findCurrentFilesByFilename('', ROOT)).toEqual([]);
    expect(await findCurrentFilesByFilename('x.gb', null)).toEqual([]);
    expect(selectMock).not.toHaveBeenCalled();
  });

  it('accepts a full path and matches on its basename', async () => {
    selectMock.mockResolvedValue([]);
    await findCurrentFilesByFilename('sequences/kits/moclo-cidar/DVA_AE.gb', ROOT);
    expect(String(selectMock.mock.calls[0][1][0])).toBe('%/DVA\\_AE.gb');
  });

  it('finds the package a GenBank file was converted into', async () => {
    selectByQuery({
      packages: [row(`${ROOT}/sequences/E1010m_CD`, { entity_id: 'pkg-1', object_uuid: 'uuid-p' })],
    });
    readTextFileMock.mockResolvedValue(packageMeta('E1010m_CD.gb'));

    const found = await findCurrentFilesByFilename('sequences/E1010m_CD.gb', ROOT);

    expect(found).toEqual([
      {
        path: 'sequences/E1010m_CD',
        contentHash: 'git:abc123',
        objectUuid: 'uuid-p',
        entityId: 'pkg-1',
      },
    ]);
    expect(readTextFileMock).toHaveBeenCalledWith(
      `${ROOT}/sequences/E1010m_CD/.forge/plasmid.json`
    );
    const packageCall = selectMock.mock.calls.find(([sql]) => String(sql).includes('file_kind IN'));
    expect(String(packageCall?.[0])).toMatch(/status\s*=\s*'current'/);
    expect(packageCall?.[1]).toEqual(['waypoint-sequence', 'waypoint-plasmid', '%/E1010m\\_CD']);
  });

  it('🟥 does NOT take a stem-named package whose product is another file', async () => {
    selectByQuery({ packages: [row(`${ROOT}/sequences/E1010m_CD`)] });
    readTextFileMock.mockResolvedValue(packageMeta('E1010m_CD.gbk'));

    expect(await findCurrentFilesByFilename('E1010m_CD.gb', ROOT)).toEqual([]);
  });

  it('skips a package whose metadata cannot be read', async () => {
    selectByQuery({ packages: [row(`${ROOT}/sequences/E1010m_CD`)] });
    readTextFileMock.mockRejectedValue(new Error('ENOENT'));

    expect(await findCurrentFilesByFilename('E1010m_CD.gb', ROOT)).toEqual([]);
  });

  it('does not read packages outside the owning root', async () => {
    selectByQuery({
      packages: [row('/ws/beta/sequences/E1010m_CD', { relative_path: 'sequences/E1010m_CD' })],
    });

    expect(await findCurrentFilesByFilename('E1010m_CD.gb', ROOT)).toEqual([]);
    expect(readTextFileMock).not.toHaveBeenCalled();
  });

  it('returns a loose file and a package together so the caller can judge ambiguity', async () => {
    selectByQuery({
      files: [row(`${ROOT}/backup/E1010m_CD.gb`)],
      packages: [row(`${ROOT}/sequences/E1010m_CD`)],
    });
    readTextFileMock.mockResolvedValue(packageMeta('E1010m_CD.gb'));

    const found = await findCurrentFilesByFilename('E1010m_CD.gb', ROOT);
    expect(found.map((f) => f.path)).toEqual(['backup/E1010m_CD.gb', 'sequences/E1010m_CD']);
  });

  it('looks for packages only when the name is a GenBank file', async () => {
    selectMock.mockResolvedValue([]);

    await findCurrentFilesByFilename('E1010m (mRFP)', ROOT);
    await findCurrentFilesByFilename('notes.md', ROOT);

    expect(selectMock).toHaveBeenCalledTimes(2);
    expect(selectMock.mock.calls.every(([sql]) => !String(sql).includes('file_kind IN'))).toBe(
      true
    );
  });
});
