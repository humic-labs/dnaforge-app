import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  classifyReadMatch,
  discoverCloneCheckInputs,
  measureReadMatch,
} from './clone-check-inputs';
const mocks = vi.hoisted(() => ({
  stat: vi.fn(),
  readDir: vi.fn(),
  readFile: vi.fn(),
  exists: vi.fn(),
  readTextFile: vi.fn(),
  parseAb1: vi.fn(),
  align: vi.fn(),
}));
vi.mock('../../platform', () => ({ platform: () => ({ fs: mocks }) }));
vi.mock('./utils/circular-alignment', () => ({ callPairwiseCircularAware: mocks.align }));
vi.mock('@waypoint/sequence-utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@waypoint/sequence-utils')>()),
  parseAb1: mocks.parseAb1,
}));
const reference = 'ACTGACTTGTTTCGACTACCGGTAGACAATGCATAGCGTACTAACCTCCG';
const reverse = 'CGGAGGTTAGTACGCTATGCATTGTCTACCGGTAGTCGAAACAAGTCAGT';
const folders = [{ path: '/p', name: 'p', addedAt: 0 }];
describe('project Sanger input discovery', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.stat.mockImplementation(async (p: string) => ({
      canonicalPath: p,
      isDirectory: p === '/p',
      isFile: p !== '/p',
      size: 128,
    }));
    mocks.readDir.mockResolvedValue(
      ['one.ab1', 'ref.fa'].map((name) => ({ name, isDirectory: false }))
    );
    mocks.exists.mockResolvedValue(false);
    mocks.readTextFile.mockResolvedValue('>reference\n' + reference);
    mocks.readFile.mockResolvedValue(new Uint8Array(8));
    mocks.parseAb1.mockReturnValue({
      sequence: reverse,
      metadata: { trace: {}, sampleName: ' clone A ' },
    });
    mocks.align.mockImplementation(async ({ query, reference }) => ({
      aligned_query: query,
      aligned_reference: reference,
    }));
  });
  it('finds a reverse read in a dropped folder and deduplicates explicitly selected files', async () => {
    const r = await discoverCloneCheckInputs(folders, { inputPaths: ['/p', '/p/one.ab1'] });
    expect(r.unresolved).toEqual([]);
    expect(r.groups).toMatchObject([
      {
        referencePath: '/p/ref.fa',
        reads: [
          {
            readPath: '/p/one.ab1',
            sampleName: 'clone A',
            evidence: { strand: 'reverse', identity: 1, coverage: 1 },
          },
        ],
      },
    ]);
    expect(mocks.readFile).toHaveBeenCalledTimes(1);
  });
  it('retains both reference identities for equally good matches', async () => {
    mocks.readDir.mockResolvedValue(
      ['one.ab1', 'ref.fa', 'other.fa'].map((name) => ({ name, isDirectory: false }))
    );
    const r = await discoverCloneCheckInputs(folders, { inputPaths: ['/p/one.ab1'] });
    expect(r.groups).toHaveLength(0);
    expect(r.unresolved[0].status).toBe('ambiguous');
    expect(r.unresolved[0].candidates.map((c) => c.referencePath)).toEqual([
      '/p/other.fa',
      '/p/ref.fa',
    ]);
  });
  it('rejects symlinked project inputs escaping their project before reading data', async () => {
    mocks.stat.mockImplementation(async (p: string) => ({
      canonicalPath: p.endsWith('.ab1') ? '/other/trace.ab1' : p,
      isFile: true,
    }));
    await expect(discoverCloneCheckInputs(folders, { inputPaths: ['/p/one.ab1'] })).rejects.toThrow(
      /within their project/
    );
    expect(mocks.readFile).not.toHaveBeenCalled();
  });
  it('counts deletions in identity and excludes ambiguous calls from matched bases', () => {
    const e = measureReadMatch('ref', 'forward', 4, 'TA-CN-', '-AACNT');
    expect(e).toMatchObject({
      readLength: 4,
      alignedBases: 3,
      matchedBases: 2,
      coverage: 0.75,
      identity: 0.5,
    });
    expect(classifyReadMatch([e])).toBe('unmatched');
  });
});
