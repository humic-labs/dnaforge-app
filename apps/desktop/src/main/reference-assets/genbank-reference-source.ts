import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import {
  parseFeatureLocation,
  parseGenBankFull,
  type AnnotatedSequence,
  type Annotation,
} from '@waypoint/sequence-utils';

const GENBANK_EXTENSIONS = new Set(['.gb', '.gbk', '.gbff']);
const PRESERVED_QUALIFIER_KEYS = ['gene', 'product', 'label', 'locus_tag', 'note'] as const;

export function isGenbankPath(path: string): boolean {
  const extension = path.toLowerCase().slice(path.lastIndexOf('.'));
  return GENBANK_EXTENSIONS.has(extension);
}

export interface SplitGenbankFeature {
  readonly type: string;
  readonly start: number;
  readonly end: number;
  readonly strand: '+' | '-';
  readonly phase?: 0 | 1 | 2;
  readonly featureId?: string;
  readonly qualifiers?: Readonly<Record<string, readonly string[]>>;
}

export interface SplitGenbankRecord {
  readonly seqId: string;
  readonly organism: string | null;
  readonly accession: string | null;
  readonly sequence: string;
  readonly circular?: boolean;
  readonly features: readonly SplitGenbankFeature[];
}

export function splitGenbankText(text: string): SplitGenbankRecord[] {
  const rawChunks = splitRawRecordChunks(text);
  if (rawChunks.length === 0) {
    throw new Error('This GenBank file has no LOCUS record.');
  }
  return rawChunks.map((chunk) =>
    convertParsedRecord(parseGenBankFull(chunk, { featurePolicy: 'preserve' }), chunk)
  );
}

export async function materializeGenbankSources(
  genbankPath: string,
  stagingRoot: string
): Promise<readonly [string, string]> {
  const text = await readFile(genbankPath, 'utf8');
  const records = splitGenbankText(text);
  const directory = resolve(stagingRoot, 'genbank-sources');
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const stem = basename(genbankPath).replace(/\.(?:gb|gbk|gbff)(?:\.gz)?$/iu, '') || 'genbank';
  const fastaPath = resolve(directory, `${stem}.fna`);
  const gffPath = resolve(directory, `${stem}.gff`);
  const fasta = records
    .map((record) => `>${record.seqId}\n${wrapSequence(record.sequence)}\n`)
    .join('');
  const gff = ['##gff-version 3'];
  if (records.length === 1 && records[0].circular) {
    gff.push('##dna-indexer-topology circular');
  }
  for (const record of records) {
    gff.push(`##sequence-region ${record.seqId} 1 ${record.sequence.length}`);
    const sourceAttrs = [`ID=source-${encodeGff3Value(record.seqId)}`];
    if (record.organism) {
      sourceAttrs.push(`organism=${encodeGff3Value(record.organism)}`);
    }
    if (record.circular) {
      sourceAttrs.push('Is_circular=true');
    }
    gff.push(
      `${record.seqId}\tGenBank\tregion\t1\t${record.sequence.length}\t.\t+\t.\t${sourceAttrs.join(';')}`
    );
    record.features.forEach((feature, index) => {
      const attrs = formatFeatureAttributes(feature, index);
      gff.push(
        `${record.seqId}\tGenBank\t${feature.type}\t${feature.start}\t${feature.end}\t.\t${feature.strand}\t${feature.phase ?? '.'}\t${attrs}`
      );
    });
  }
  await writeFile(fastaPath, fasta, 'utf8');
  await writeFile(gffPath, `${gff.join('\n')}\n`, 'utf8');
  return [fastaPath, gffPath];
}

function splitRawRecordChunks(text: string): string[] {
  const chunks: string[] = [];
  const lines = text.split(/\r?\n/u);
  let current: string[] | null = null;
  for (const line of lines) {
    if (current === null) {
      if (/^LOCUS[ \t]+\S+/u.test(line)) {
        current = [line];
      }
      continue;
    }
    current.push(line);
    if (/^\/\/[ \t]*$/u.test(line)) {
      chunks.push(current.join('\n'));
      current = null;
    }
  }
  if (current !== null) {
    chunks.push(current.join('\n'));
  }
  return chunks;
}

function convertParsedRecord(parsed: AnnotatedSequence, rawChunk: string): SplitGenbankRecord {
  const seqId = parsed.name.trim();
  if (!seqId) {
    throw new Error('A GenBank record is missing its LOCUS name.');
  }
  const sequence = parsed.sequence.toUpperCase();
  if (sequence.length === 0) {
    throw new Error(`GenBank record ${seqId} has an empty sequence.`);
  }
  const accession = rawChunk.match(/^ACCESSION\s+(\S+)/mu)?.[1] ?? null;
  const sourceAnn = parsed.annotations.find((annotation) => annotation.type === 'source');
  const organism =
    sourceAnn?.qualifiers?.organism?.[0] ?? rawChunk.match(/\/organism="([^"]+)"/u)?.[1] ?? null;
  const features: SplitGenbankFeature[] = [];
  let featureCounter = 0;

  for (const annotation of parsed.annotations) {
    if (annotation.type === 'source') continue;
    featureCounter += 1;
    const rawSpans = extractAnnotationSpans(annotation, sequence.length, Boolean(parsed.circular));
    if (rawSpans.length === 0) continue;
    const strand: '+' | '-' = annotation.direction === -1 ? '-' : '+';
    const codonStartRaw = Number(annotation.qualifiers?.codon_start?.[0] ?? '1');
    const codonStart =
      codonStartRaw === 1 || codonStartRaw === 2 || codonStartRaw === 3 ? codonStartRaw : 1;
    const spans = rawSpans.map((span) => ({ ...span, strand }));
    const phases = annotation.type === 'CDS' ? codingPhases(spans, codonStart) : null;
    const qualifiers = extractPreservedQualifiers(annotation);
    const hasQualifiers = Object.keys(qualifiers).length > 0;
    const sharedId = rawSpans.length > 1 ? `${annotation.type}-${featureCounter}` : undefined;

    spans.forEach((span, index) => {
      features.push({
        type: annotation.type,
        start: span.start,
        end: span.end,
        strand: span.strand,
        ...(phases ? { phase: phases[index] } : {}),
        ...(sharedId && hasQualifiers ? { featureId: sharedId } : {}),
        ...(hasQualifiers ? { qualifiers } : {}),
      });
    });
  }

  return {
    seqId,
    organism,
    accession,
    sequence,
    ...(parsed.circular ? { circular: true } : {}),
    features,
  };
}

function extractAnnotationSpans(
  annotation: Annotation,
  sequenceLength: number,
  circular: boolean
): Array<{ start: number; end: number }> {
  const locationString = annotation.qualifiers?._locationString?.[0];
  let segments = annotation.segments;
  if ((!segments || segments.length === 0) && locationString) {
    const parsedLocation = parseFeatureLocation(locationString);
    if (parsedLocation.segments && parsedLocation.segments.length > 0) {
      segments = parsedLocation.segments;
    }
  }
  const sourceSpans =
    segments && segments.length > 0
      ? segments
      : [{ start: annotation.start, end: annotation.end }];
  const expanded: Array<{ start: number; end: number }> = [];
  for (const seg of sourceSpans) {
    if (seg.start > seg.end && circular) {
      const startClamped = Math.max(1, Math.min(sequenceLength, seg.start));
      const endClamped = Math.max(1, Math.min(sequenceLength, seg.end));
      expanded.push({ start: startClamped, end: sequenceLength });
      expanded.push({ start: 1, end: endClamped });
    } else {
      const lo = Math.max(1, Math.min(seg.start, seg.end));
      const hi = Math.min(sequenceLength, Math.max(seg.start, seg.end));
      if (hi < lo) {
        throw new Error(`GenBank location ${seg.start}..${seg.end} is outside the sequence.`);
      }
      expanded.push({ start: lo, end: hi });
    }
  }
  return expanded;
}

function extractPreservedQualifiers(annotation: Annotation): Record<string, readonly string[]> {
  const out: Record<string, readonly string[]> = {};
  const source = annotation.qualifiers;
  if (!source) return out;
  for (const key of PRESERVED_QUALIFIER_KEYS) {
    const values = source[key];
    if (values && values.length > 0) {
      out[key] = values;
    }
  }
  return out;
}

function formatFeatureAttributes(feature: SplitGenbankFeature, index: number): string {
  const id = feature.featureId ?? `${feature.type}-${index + 1}`;
  const attrs = [`ID=${encodeGff3Value(id)}`];
  const qualifiers = feature.qualifiers;
  if (qualifiers) {
    const displayName =
      qualifiers.label?.[0] ??
      qualifiers.gene?.[0] ??
      qualifiers.product?.[0] ??
      qualifiers.locus_tag?.[0];
    if (displayName) {
      attrs.push(`Name=${encodeGff3Value(displayName)}`);
    }
    if (qualifiers.gene?.[0]) {
      attrs.push(`gene=${encodeGff3Value(qualifiers.gene[0])}`);
    }
    if (qualifiers.product?.[0]) {
      attrs.push(`product=${encodeGff3Value(qualifiers.product[0])}`);
    }
    if (qualifiers.locus_tag?.[0]) {
      attrs.push(`locus_tag=${encodeGff3Value(qualifiers.locus_tag[0])}`);
    }
    if (qualifiers.note?.length) {
      attrs.push(`Note=${qualifiers.note.map(encodeGff3Value).join(',')}`);
    }
  }
  return attrs.join(';');
}

function encodeGff3Value(value: string): string {
  return value.replace(/[\t\r\n%;=&,]/gu, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`
  );
}

function codingPhases(
  spans: ReadonlyArray<{ start: number; end: number; strand: '+' | '-' }>,
  codonStart: number
): Array<0 | 1 | 2> {
  const ascending = spans.every(
    (span, index) => index === 0 || span.start >= spans[index - 1].start
  );
  const order = spans.map((_, index) => index);
  if (spans.length > 1 && spans.every((span) => span.strand === '-') && ascending) order.reverse();
  const phases = new Array<0 | 1 | 2>(spans.length);
  let consumed = 0;
  for (const index of order) {
    phases[index] = ((((codonStart - 1 - consumed) % 3) + 3) % 3) as 0 | 1 | 2;
    consumed += spans[index].end - spans[index].start + 1;
  }
  return phases;
}

function wrapSequence(sequence: string): string {
  return sequence.replace(/(.{60})/gu, '$1\n').trimEnd();
}
