import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { convertPlasmid } from '@waypoint/plasmid-viewer';
import { decodeSequenceDocument } from '@waypoint/sequence-utils';
import type { Feature, Genome } from '@waypoint/genome-renderer';
import manifest from '../../../../../../test-fixtures/alignments/sanger-frameshifts/manifest.json';
import observations from '../../../../../../test-fixtures/alignments/sanger-frameshifts/observations.json';
import { annotatedSequenceToParsedPlasmid } from '../adapters';
import { projectSampleAnnotations } from './sample-annotation-projection';
import { buildSharedAlignmentProjection } from './shared-alignment-projection';
import { buildSharedSequenceAxis, type SharedAlignmentLane } from './shared-sequence-read-model';

const filename = manifest.reference.file;
const raw = readFileSync(
  resolve(__dirname, '../../../../../../test-fixtures/alignments/sanger-frameshifts', filename),
  'utf8'
);
const genome = convertPlasmid(
  annotatedSequenceToParsedPlasmid(decodeSequenceDocument(raw, { filename }).sequence)
);

describe('sample annotation translation', () => {
  for (const { id, reads } of manifest.cases) {
    it('translates the measured ' + id + ' in both individual traces and their consensus', () => {
      const tracks = reads.map(({ file }) => {
        const read = observations.reads.find((row) => row.file === file)!;
        return {
          ...read,
          id: file,
          label: file,
          sample: { id, label: id },
          referenceOffset: observations.referenceStart1 - 1,
        };
      });
      const projection = buildSharedAlignmentProjection(genome.sequence!, tracks)!;
      const axis = buildSharedSequenceAxis(genome.sequence!, projection.coordinateSpace);
      expect(projection.lanes).toHaveLength(3);
      for (const lane of projection.lanes) {
        const annotations = projectSampleAnnotations(genome, axis, lane);
        const coding = annotations.find((annotation) => annotation.codons.length)!;
        const peptide = [
          ...new Map(coding.codons.map((codon) => [codon.residueIndex, codon.aa])).entries(),
        ]
          .sort(([a], [b]) => a! - b!)
          .map(([, aa]) => aa)
          .join('');
        expect(peptide, lane.id).toBe(id === 'insertion' ? 'MEIATRL*' : 'MEIATRLVQ*');
        const stop = coding.codons.find((codon) => codon.isStop)!;
        expect(stop).toMatchObject({
          codon: 'TGA',
          mutation: { prematureStop: true, frameShifted: true },
        });
        expect(axis.columnToBio(stop.startBp)! + 1).toBe(id === 'insertion' ? 323 : 309);
        expect(axis.columnToBio(stop.endBp - 1)! + 1).toBe(id === 'insertion' ? 325 : 311);
      }
    });
  }
  const feature: Feature = {
    id: 1,
    type: 'CDS',
    displayName: 'CDS',
    start: 0,
    end: 12,
    direction: 'forward',
    color: 0,
    lane: 0,
  };
  const sequence = 'ATGAAACCCTAA';
  function projected(
    query: string,
    overrides: Partial<SharedAlignmentLane>,
    features: Feature[] = [feature]
  ) {
    const ref: Genome = {
      name: 'reference',
      length: sequence.length,
      sequence,
      circular: false,
      features,
    };
    const coordinate = { mode: 'gapped' as const, gappedSequence: sequence, alignedQuery: query };
    return projectSampleAnnotations(ref, buildSharedSequenceAxis(sequence, coordinate), {
      kind: 'alignment',
      id: 'sample',
      label: 'Sample',
      alignedReference: sequence,
      alignedQuery: query,
      ...overrides,
    });
  }
  it('uses the annotated splice intervals, initial phase, and translation table', () => {
    const phased = {
      ...feature,
      segments: [
        { start: 1, end: 5 },
        { start: 8, end: 12 },
      ],
      qualifiers: { codon_start: '2', transl_table: '4' },
    };
    const [{ source, geometry, codons }] = projected(
      sequence,
      { uncertainLengthColumns: new Set([5, 6]) },
      [phased]
    );
    expect([...new Set(codons.map((codon) => codon.aa))]).toEqual(['W', 'T', '*']);
    expect(source).toBe(phased);
    expect(geometry.segments).toEqual(phased.segments);
    expect(geometry).not.toHaveProperty('qualifiers');
  });
  it('retains feature spans for partial reads without borrowing a frame from the reference', () => {
    const annotations = projected('---AAACCCTAA', {}, [
      feature,
      { ...feature, id: 2, type: 'promoter', start: 3, end: 6 },
    ]);
    expect(
      annotations.map(({ source, geometry, codons }) => [
        source.type,
        geometry.start,
        geometry.end,
        geometry.lane,
        codons.length,
      ])
    ).toEqual([
      ['CDS', 3, 12, 0, 0],
      ['promoter', 3, 6, 0, 0],
    ]);
  });
  it('keeps circular segment order and gives the renderer a bounding box containing both pieces', () => {
    const source = { ...feature, type: 'promoter', start: 9, end: 3 };
    const ref: Genome = {
      name: 'circle',
      length: 12,
      sequence,
      circular: true,
      features: [source],
    };
    const space = { mode: 'gapped' as const, gappedSequence: sequence, alignedQuery: sequence };
    const [result] = projectSampleAnnotations(ref, buildSharedSequenceAxis(sequence, space), {
      kind: 'alignment',
      id: 'read',
      label: 'Read',
      alignedReference: sequence,
      alignedQuery: sequence,
    });
    expect(result.source).toBe(source);
    expect(result.geometry).toMatchObject({
      start: 0,
      end: 12,
      segments: [
        { start: 10, end: 12 },
        { start: 1, end: 3 },
      ],
    });
    expect(source.start).toBe(9);
  });
  it.each(['forward', 'reverse'] as const)(
    'projects only spanned %s splice junctions into gapped columns',
    (direction) => {
      const source = {
        ...feature,
        direction,
        segments: [
          { start: 1, end: 3 },
          { start: 7, end: 12 },
        ],
      };
      const ref: Genome = {
        name: 'spliced CDS',
        length: sequence.length,
        sequence,
        circular: false,
        features: [source],
      };
      const alignedReference = sequence.slice(0, 4) + '-' + sequence.slice(4);
      const alignedQuery = sequence.slice(0, 4) + 'C' + sequence.slice(4);
      const axis = buildSharedSequenceAxis(sequence, {
        mode: 'gapped',
        gappedSequence: alignedReference,
        alignedQuery,
      });
      const project = (coveredColumns: { start: number; end: number }[]) =>
        projectSampleAnnotations(ref, axis, {
          kind: 'alignment',
          id: 'sample',
          label: 'sample',
          alignedReference,
          alignedQuery,
          coveredColumns,
        })[0].introns;
      expect(project([{ start: 0, end: 13 }])).toMatchObject([
        { number: 1, genomicStart: 3, genomicEnd: 6, length: 4, phase: 0 },
      ]);
      expect(project([{ start: 0, end: 7 }])).toEqual([]);
      expect(project([{ start: 7, end: 13 }])).toEqual([]);
      expect(
        project([
          { start: 0, end: 5 },
          { start: 6, end: 13 },
        ])
      ).toEqual([]);
    }
  );
  it('stops translation at unknown length and at coverage gaps on a consensus', () => {
    for (const lane of [
      { uncertainLengthColumns: new Set([4]) },
      {
        coveredColumns: [
          { start: 0, end: 4 },
          { start: 5, end: 12 },
        ],
      },
    ]) {
      const [{ codons }] = projected(sequence, { ...lane, isConsensus: true });
      expect(codons.map((codon) => codon.aa)).toEqual(['M']);
    }
  });
});
