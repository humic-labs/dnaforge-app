// @vitest-environment node
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { getSequenceDocumentMetadata } from '@waypoint/sequence-utils';
import { parseVerifiedSequenceBytes } from './parse-sequence-file';

const genbank = readFileSync(
  new URL('../../../../test-fixtures/sequences/circular/pUC19.gb', import.meta.url)
);
const cases = [
  {
    path: 'reference.gbk',
    bytes: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), genbank]),
    format: 'genbank',
    length: 2686,
  },
  { path: 'reference.gb.gz', bytes: gzipSync(genbank), format: 'genbank', length: 2686 },
  {
    path: 'reference.fq',
    bytes: Buffer.from('@read\r\nACGT\r\n+\r\nI!II\r\n'),
    format: 'fastq',
    length: 4,
  },
];
it.each(cases)(
  'uses the original byte digest while displaying $path',
  async ({ path, bytes, format, length }) => {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    const parsed = await parseVerifiedSequenceBytes(bytes, path, sha256);
    expect(parsed.sequence.length).toBe(length);
    expect(parsed.format).toBe(format);
    expect(getSequenceDocumentMetadata(parsed.sequence)?.source.contentHash).toBe(sha256);
    const changed = Buffer.from(bytes);
    changed[0] ^= 1;
    await expect(parseVerifiedSequenceBytes(changed, path, sha256)).rejects.toThrow(
      'changed before parsing'
    );
  }
);
