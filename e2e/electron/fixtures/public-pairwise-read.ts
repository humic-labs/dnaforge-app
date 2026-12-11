import { createHash } from 'node:crypto';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { constants, gunzipSync } from 'node:zlib';
import { serializeGenBank } from '../../../packages/core/sequence-utils/src/writers/genbank';

export const PAIRWISE_SESSION = 'human-mouse-reference-alignment';
export const PAIRWISE_REFERENCE = 'human-reference.gb';
const QUERY = 'mouse-reference.gb';
const blockHeader = '9 chr1 15889 19053 chr6 28088504 28091393 - 35480';
const archiveUrl = 'https://hgdownload.soe.ucsc.edu/goldenPath/hg38/vsMm39/hg38.mm39.net.axt.gz';
const prefixSha256 = 'a6c2aebb747f4cc3b757b42efa7c123c73531e445aa2d81b6e0f6b534eeb3b6a';
const sha256 = (input: Buffer | string) => createHash('sha256').update(input).digest('hex');

export async function writePublicPairwiseRead(directory: string): Promise<void> {
  const response = await fetch(archiveUrl, {
    headers: { Range: 'bytes=0-8191' },
    signal: AbortSignal.timeout(30_000),
  });
  if (response.status !== 206 || response.headers.get('content-length') !== '8192') {
    await response.body?.cancel();
    throw new Error('Expected the first 8 KiB of the public UCSC alignment archive');
  }
  const prefix = Buffer.from(await response.arrayBuffer());
  if (sha256(prefix) !== prefixSha256) throw new Error('Public alignment checksum mismatch');
  const text = gunzipSync(prefix, { finishFlush: constants.Z_SYNC_FLUSH }).toString('ascii');
  const record = text.split('\n\n').find((entry) => entry.startsWith(blockHeader + '\n'));
  if (!record) throw new Error('Missing published human/mouse alignment block');
  const [, alignedReference, alignedQuery] = record.split('\n');
  if (alignedReference.length !== 3354 || alignedQuery.length !== 3354) {
    throw new Error('Incomplete public pairwise alignment');
  }
  const reference = alignedReference.replaceAll('-', '').toUpperCase();
  const query = alignedQuery.replaceAll('-', '').toUpperCase();
  const date = new Date('2020-08-17T00:00:00Z');
  const file = (name: string, sequence: string) =>
    serializeGenBank(
      {
        id: name,
        name,
        sequence,
        length: sequence.length,
        annotations: [],
        circular: false,
      },
      { date }
    );
  const refFile = file('human-reference', reference);
  const queryFile = file('mouse-reference', query);
  let matches = 0;
  for (let i = 0; i < alignedReference.length; i++) {
    if (alignedReference[i].toUpperCase() === alignedQuery[i].toUpperCase()) matches++;
  }
  const savedAt = date.toISOString();
  const history = {
    type: 'alignment-history',
    version: '3.0',
    savedAt,
    reference: { name: PAIRWISE_REFERENCE, checksum: 'sha256:' + sha256(refFile) },
    activeSessionId: PAIRWISE_SESSION,
    viewPreferences: {},
    sessions: [
      {
        id: PAIRWISE_SESSION,
        name: 'Human and mouse reference alignment',
        createdAt: savedAt,
        mode: 'one-per-clone',
        tracks: [
          {
            id: 'mouse-read',
            queryPath: join(directory, QUERY),
            queryFingerprint: 'seq-v1:dna:linear:sha256:' + sha256(query),
            label: 'Mouse reference',
            alignedAt: savedAt,
            status: 'variants',
            mutations: [],
            alignment: {
              alignedReference,
              alignedQuery,
              identity: (100 * matches) / alignedReference.length,
              coverageStart: 1,
              coverageEnd: reference.length,
              algorithm: 'UCSC lastz net AXT',
            },
          },
        ],
      },
    ],
  };
  await Promise.all([
    writeFile(join(directory, PAIRWISE_REFERENCE), refFile, { flag: 'wx' }),
    writeFile(join(directory, QUERY), queryFile, { flag: 'wx' }),
    writeFile(join(directory, PAIRWISE_REFERENCE + '.waypoint.json'), JSON.stringify(history), {
      flag: 'wx',
    }),
  ]);
}
