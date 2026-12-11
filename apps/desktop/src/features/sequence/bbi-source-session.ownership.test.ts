import { afterEach, expect, it, vi } from 'vitest';
import { buildAssembly } from '@waypoint/genome-renderer/pure';
import type { UcscTrackSource } from '@waypoint/genome-data';
import type { Assembly } from '@waypoint/genome-renderer';
import { createBbiSourceSession } from './bbi-source-session';

const assembly: Assembly = buildAssembly('fixture', 'Fixture', [
  { id: 'chr1', displayName: 'chr1', length: 100, cytobands: [] },
]);
const source: UcscTrackSource = {
  admissionVersion: 1,
  uri: 'https://fixture.invalid/signal.bw',
  formatId: 'bigwig',
  readerKind: 'bbi',
  scientificKind: 'quantitative',
  quantitativeColumnSemantics: 'continuous-signal',
  assemblyId: 'fixture',
  referenceReceipt: {
    assemblyId: 'fixture',
    referenceSignature: 'chr1',
    sourceSignature: 'chr1',
    contigMap: { chr1: 'chr1' },
    checkedContigs: 1,
    status: 'compatible',
    checkedAt: '2026-11-02T00:00:00Z',
  },
  provenance: {
    provider: 'ucsc',
    sourceKind: 'ucsc-native',
    catalogId: 'fixture:signal',
    ucscGenome: 'fixture',
    track: 'signal',
    label: 'Signal',
  },
  fingerprint: 'fixture',
};
function fixture() {
  const reader = {
    open: vi
      .fn()
      .mockResolvedValue({
        fileType: 'bigwig',
        references: [{ name: 'chr1', length: 100 }],
        zoomReductionLevels: [],
      }),
    closeSource: vi.fn().mockResolvedValue(undefined),
  };
  const admit = vi
    .fn()
    .mockResolvedValue({
      baseUrl: 'http://127.0.0.1:8099',
      sourceUri: source.uri,
      sourceToken: 'fixture',
      canonicalUrlHash: 'fixture',
      byteLength: 100,
      provenanceId: 'fixture',
      expiresAtMs: Date.now() + 60000,
    });
  return {
    reader,
    session: createBbiSourceSession({ assembly, source, format: 'bigwig', reader, admit }),
  };
}
afterEach(() => vi.restoreAllMocks());

it('joins disposal when the worker calls back during close', async () => {
  const { session, reader } = fixture();
  let repeated: Promise<void> | undefined;
  reader.closeSource.mockImplementationOnce(() => {
    repeated = session.dispose();
    return Promise.resolve();
  });
  const completion = session.dispose();
  await completion;
  expect(repeated).toBe(completion);
  expect(reader.closeSource).toHaveBeenCalledOnce();
});

it('retires opening while real reference hashing is pending', async () => {
  let began!: () => void;
  const started = new Promise<void>((resolve) => {
    began = resolve;
  });
  let release!: () => void;
  const paused = new Promise<void>((resolve) => {
    release = resolve;
  });
  const digest = crypto.subtle.digest.bind(crypto.subtle);
  vi.spyOn(crypto.subtle, 'digest').mockImplementationOnce(async (...args) => {
    const result = await digest(...args);
    began();
    await paused;
    return result;
  });
  const { session, reader } = fixture();
  const query = vi.fn().mockResolvedValue([]);
  const pending = session.execute(new AbortController().signal, query);
  await started;
  const disposal = session.dispose();
  release();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await disposal;
  expect(query).not.toHaveBeenCalled();
  expect(reader.closeSource).toHaveBeenCalledTimes(1);
});

it('retires cached-open continuation before it can dispatch a query', async () => {
  const { session } = fixture();
  await session.execute(new AbortController().signal, async () => []);
  const query = vi.fn().mockResolvedValue([]);
  const pending = session.execute(new AbortController().signal, query);
  const disposal = session.dispose();
  await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
  await disposal;
  expect(query).not.toHaveBeenCalled();
});

it('keeps shared admission open when one waiter cancels and aborts upstream when the last waiter cancels', async () => {
  const admitSignals: Array<AbortSignal | undefined> = [];
  let resolveAdmit!: (value: {
    baseUrl: string;
    sourceUri: string;
    sourceToken: string;
    canonicalUrlHash: string;
    byteLength: number;
    provenanceId: string;
    expiresAtMs: number;
  }) => void;
  const admit = vi.fn(
    (_input: unknown, options?: { signal?: AbortSignal }) =>
      new Promise((resolve, reject) => {
        admitSignals.push(options?.signal);
        resolveAdmit = resolve as typeof resolveAdmit;
        options?.signal?.addEventListener(
          'abort',
          () => reject(new DOMException('aborted', 'AbortError')),
          { once: true }
        );
      })
  );
  const reader = {
    open: vi.fn().mockResolvedValue({
      fileType: 'bigwig' as const,
      references: [{ name: 'chr1', length: 100 }],
      zoomReductionLevels: [],
    }),
    closeSource: vi.fn().mockResolvedValue(undefined),
  };
  const session = createBbiSourceSession({
    assembly,
    source,
    format: 'bigwig',
    reader,
    admit: admit as never,
  });

  const firstAbort = new AbortController();
  const secondAbort = new AbortController();
  const first = session.execute(firstAbort.signal, async () => 'one');
  const second = session.execute(secondAbort.signal, async () => 'two');
  expect(admit).toHaveBeenCalledTimes(1);

  firstAbort.abort();
  await expect(first).rejects.toMatchObject({ name: 'AbortError' });
  expect(admitSignals[0]?.aborted).toBe(false);

  resolveAdmit({
    baseUrl: 'http://127.0.0.1:8099',
    sourceUri: source.uri,
    sourceToken: 'tok-1',
    canonicalUrlHash: 'hash',
    byteLength: 100,
    provenanceId: 'fixture',
    expiresAtMs: Date.now() + 60_000,
  });
  await expect(second).resolves.toBe('two');

  const thirdAbort = new AbortController();
  const session2 = createBbiSourceSession({
    assembly,
    source,
    format: 'bigwig',
    reader,
    admit: admit as never,
  });
  const third = session2.execute(thirdAbort.signal, async () => 'three');
  thirdAbort.abort();
  await expect(third).rejects.toMatchObject({ name: 'AbortError' });
  expect(admitSignals[1]?.aborted).toBe(true);
});

it('uses direct URL grant refresh before UCSC metadata re-admission on expired grants', async () => {
  const now = vi.spyOn(Date, 'now').mockReturnValue(1_000);
  const validatedSource: UcscTrackSource = {
    ...source,
    expectedValidators: { etag: '"v1"', contentLength: 100 },
  };
  const grant = (token: string) => ({
    baseUrl: 'http://127.0.0.1:8099',
    sourceUri: validatedSource.uri,
    sourceToken: token,
    canonicalUrlHash: 'hash',
    byteLength: 100,
    etag: '"v1"',
    provenanceId: 'fixture',
    expiresAtMs: Date.now() + 60_000,
  });
  const admit = vi.fn().mockResolvedValue(grant('ucsc-initial'));
  const admitIndexed = vi.fn().mockResolvedValue(grant('direct-refresh'));
  const reader = {
    open: vi.fn().mockResolvedValue({
      fileType: 'bigwig' as const,
      references: [{ name: 'chr1', length: 100 }],
      zoomReductionLevels: [],
    }),
    closeSource: vi.fn().mockResolvedValue(undefined),
  };
  const session = createBbiSourceSession({
    assembly,
    source: validatedSource,
    format: 'bigwig',
    reader,
    admit,
    admitIndexed,
  });

  await session.execute(new AbortController().signal, async () => 'first');
  expect(admit).toHaveBeenCalledTimes(1);
  expect(admitIndexed).not.toHaveBeenCalled();

  now.mockReturnValue(62_000);
  await session.execute(new AbortController().signal, async () => 'second');
  expect(admit).toHaveBeenCalledTimes(1);
  expect(admitIndexed).toHaveBeenCalledTimes(1);
  now.mockRestore();
});
