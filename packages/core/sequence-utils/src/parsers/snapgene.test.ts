import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

import { cdsToProteinSpliced } from '../translation';
import { detectFormat, parseSequenceFile } from './index';
import { isSnapGeneFormat, parseSnapGene } from './snapgene';

const SAMPLE_F =
  [
    resolve(process.cwd(), 'test-fixtures/sequences/snapgene/sample-f.dna'),
    resolve(process.cwd(), '../../test-fixtures/sequences/snapgene/sample-f.dna'),
    resolve(process.cwd(), '../../../test-fixtures/sequences/snapgene/sample-f.dna'),
  ].find((candidate) => existsSync(candidate)) ??
  resolve(process.cwd(), 'test-fixtures/sequences/snapgene/sample-f.dna');

describe('SnapGene parser', () => {
  it('detects public SnapGene .dna files by cookie and filename', () => {
    const bytes = readFileSync(SAMPLE_F);

    expect(isSnapGeneFormat(bytes)).toBe(true);
    expect(detectFormat(bytes)).toBe('snapgene');
    expect(detectFormat(bytes, 'sample-f.dna')).toBe('snapgene');
  });

  it('decodes sequence, circular topology, features, primers, and notes', () => {
    const bytes = readFileSync(SAMPLE_F);

    const parsed = parseSnapGene(bytes, 'sample-f.dna');
    const annotationsByName = new Map(
      parsed.annotations.map((annotation) => [annotation.name, annotation])
    );

    expect(parsed.name).toBe('Sample');
    expect(parsed.description).toBe('Sample Sequence F');
    expect(parsed.sequence).toHaveLength(1000);
    expect(parsed.circular).toBe(true);
    expect(parsed.annotations).toHaveLength(3);

    expect(annotationsByName.get('FeatureB')).toMatchObject({
      type: 'terminator',
      start: 400,
      end: 724,
      direction: -1,
      segments: [
        { start: 400, end: 499 },
        { start: 517, end: 634 },
        { start: 635, end: 724 },
      ],
      qualifiers: {
        label: ['FeatureB'],
        note: ['An example of a reverse-strand split feature'],
        parts: ['1:subfeature1;3:subfeature3'],
      },
    });
    expect(annotationsByName.get('FeatureA')).toMatchObject({
      type: 'rep_origin',
      start: 161,
      end: 241,
      direction: 1,
      segments: [
        { start: 161, end: 180 },
        { start: 188, end: 207 },
        { start: 215, end: 241 },
      ],
      qualifiers: {
        label: ['FeatureA'],
        note: ['An example of a split feature'],
        parts: ['2:subfeature2'],
      },
    });
    expect(annotationsByName.get('Primer 1')).toMatchObject({
      type: 'primer_bind',
      start: 752,
      end: 776,
      direction: 1,
      qualifiers: {
        label: ['Primer 1'],
        sequence: ['aaataaaaaacgattgaaggttaca'],
      },
    });
  });

  it('routes .dna through the unified parser without falling through to text sniffing', () => {
    const bytes = readFileSync(SAMPLE_F);

    const [parsed] = parseSequenceFile(bytes, { filename: 'sample-f.dna' });

    expect(parsed.format).toBe('snapgene');
    expect(parsed.name).toBe('Sample');
    expect(parsed.sequence).toHaveLength(1000);
    expect(parsed.metadata).toMatchObject({
      circular: true,
      annotationCount: 3,
    });
  });

  it('preserves canonical genomic segment order for reverse multi-exon CDS translation and multi-segment origin wraps', () => {
    const packet = (type: number, payload: Buffer): Buffer => {
      const header = Buffer.alloc(5);
      header.writeUInt8(type, 0);
      header.writeUInt32BE(payload.length, 1);
      return Buffer.concat([header, payload]);
    };
    const cookie = Buffer.concat([Buffer.from('SnapGene', 'ascii'), Buffer.alloc(6)]);
    const sequence = 'TTAACCGGGGTTTCAT' + 'A'.repeat(84);
    const dnaPayload = Buffer.concat([Buffer.from([0x03]), Buffer.from(sequence, 'ascii')]);
    const featuresXml = `<Features>
      <Feature name="RevSpliced" type="CDS" directionality="2">
        <Segment range="1-6" type="standard" />
        <Segment range="11-16" type="standard" />
      </Feature>
      <Feature name="WrapMulti" type="misc_feature" directionality="1">
        <Segment range="91-100" type="standard" />
        <Segment range="1-15" type="standard" />
      </Feature>
    </Features>`;
    const bytes = Buffer.concat([
      packet(0x09, cookie),
      packet(0x00, dnaPayload),
      packet(0x0a, Buffer.from(featuresXml, 'utf8')),
    ]);

    const parsed = parseSnapGene(bytes, 'synthetic.dna');
    const rev = parsed.annotations.find((a) => a.name === 'RevSpliced');
    expect(rev).toMatchObject({
      type: 'CDS',
      start: 1,
      end: 16,
      direction: -1,
      segments: [
        { start: 1, end: 6 },
        { start: 11, end: 16 },
      ],
    });
    expect(cdsToProteinSpliced(rev!, parsed.sequence, { sequenceLength: parsed.length })).toBe(
      'MKG'
    );

    const wrapped = parsed.annotations.find((a) => a.name === 'WrapMulti');
    expect(wrapped).toMatchObject({
      start: 91,
      end: 15,
      direction: 1,
      segments: [
        { start: 91, end: 100 },
        { start: 1, end: 15 },
      ],
    });
  });
});
