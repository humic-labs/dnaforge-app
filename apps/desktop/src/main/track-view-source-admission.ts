import { createHash } from 'node:crypto';
import { stat } from 'node:fs/promises';
import { BigBed, BigWig } from '@gmod/bbi';
import type { TrackViewSourceInput } from '@waypoint/domain-services';
import {
  ALIGNED_READ_SOURCE_GENERATION_V1,
  alignedReadSourceGenerationKey,
  directTrackAdmissionRequest,
  formatInputUri,
  parseTrackAdmissionRequestV1,
  type AdmittedTrackSource,
  type AlignedReadFileGenerationV1,
  type AlignedReadSourceGenerationV1,
} from '@waypoint/genome-data';
import { BbiRangeFile } from '../shared/genome/bbi-range-file';
import {
  admitIndexedBigWigRequest,
  admitIndexedBigBedRequest,
  type BbiAdmissionRuntime,
} from '../shared/genome/indexed-track-admission';
import type { PreparedReferenceAssemblyEntryV1 } from '../shared/reference-assets-ipc';
import { issueLocalIndexedTrackAuthority } from './local-indexed-track-authority';
import { sidecarFetch } from './sidecar-session-runtime';
import { getApiUrl } from './config';
import { resolveCanonicalPath } from './ipc/path-allowlist';
import { isPathInsideBoundary } from '@waypoint/scientific-artifacts/shared/path-boundary';
import { sha256Hex } from '../shared/sha256-sync';

function isAdmissionBody(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function createRuntime(root: string): BbiAdmissionRuntime {
  const readers = new Map<string, BigBed | BigWig>();
  return {
    async admit(input) {
      const source = input.source;
      if (source.kind !== 'path' && source.kind !== 'url')
        throw new Error('Unsupported Track View source.');
      const baseUrl = getApiUrl().replace(/\/+$/, '');
      const local = source.kind === 'path' ? await resolveCanonicalPath(source.path) : null;
      if (local && !isPathInsideBoundary(local, root))
        throw new Error('Track source resolves outside the selected project.');
      const authority = local
        ? issueLocalIndexedTrackAuthority({ path: local, workspaceGrounded: true })
        : null;
      const response = await sidecarFetch(`${baseUrl}/external/indexed-tracks/admit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source_kind: source.kind === 'path' ? 'path' : 'url',
          source: authority?.canonicalPath ?? (source.kind === 'url' ? source.url : source.path),
          ...(authority ? { local_path_authority: authority.authority } : {}),
          format_id: input.formatId,
          provenance_id:
            input.provenanceId.length <= 500
              ? input.provenanceId
              : `indexed-source:${sha256Hex(input.provenanceId)}`,
          granted_capabilities: ['external-fetch:annotation'],
        }),
      });
      if (!response.ok) throw new Error(`Track source admission failed (${response.status}).`);
      const body = await response.json();
      if (
        !isAdmissionBody(body) ||
        body.format !== input.formatId ||
        typeof body.source_token !== 'string' ||
        typeof body.source_uri !== 'string' ||
        typeof body.canonical_url_hash !== 'string' ||
        typeof body.provenance_id !== 'string' ||
        typeof body.byte_length !== 'number' ||
        !Number.isFinite(body.byte_length) ||
        body.byte_length <= 0 ||
        typeof body.expires_in_seconds !== 'number' ||
        !Number.isFinite(body.expires_in_seconds) ||
        body.expires_in_seconds <= 0
      )
        throw new Error('Track source admission returned invalid metadata.');
      return {
        baseUrl,
        sourceUri: body.source_uri,
        sourceToken: body.source_token,
        canonicalUrlHash: body.canonical_url_hash,
        byteLength: body.byte_length,
        provenanceId: body.provenance_id,
        expiresAtMs: Date.now() + body.expires_in_seconds * 1000,
        ...(typeof body.etag === 'string' ? { etag: body.etag } : {}),
        ...(typeof body.last_modified === 'string' ? { lastModified: body.last_modified } : {}),
      };
    },
    reader: {
      async open(key, format, grant, signal) {
        const filehandle = new BbiRangeFile(`${grant.baseUrl}/external/range`, {
          headers: { 'X-DNAForge-Source-Token': grant.sourceToken },
          fetch: (input, init) => sidecarFetch(input.toString(), init),
        });
        const reader =
          format === 'bigwig' ? new BigWig({ filehandle }) : new BigBed({ filehandle });
        readers.set(key, reader);
        const header = await reader.getHeader({ signal });
        return {
          fileType: header.fileType,
          references: Object.values(header.refsByNumber)
            .filter((entry) => entry != null)
            .map((entry) => ({ name: entry.name, length: entry.length })),
          zoomReductionLevels: header.zoomLevels.map((entry) => entry.reductionLevel),
          ...(header.fileType === 'bigbed'
            ? { autoSql: header.autoSql, fieldCount: header.fieldCount }
            : {}),
          totalSummary: {
            basesCovered: header.totalSummary.basesCovered,
            scoreMin: header.totalSummary.scoreMin,
            scoreMax: header.totalSummary.scoreMax,
          },
        };
      },
      async closeSource(key) {
        readers.delete(key);
      },
      async queryQuantitative(key, regions, basesPerSpan, signal) {
        const reader = readers.get(key);
        if (!(reader instanceof BigWig)) throw new Error('Quantitative source is not open.');
        const packed = await reader.getFeaturesAsArraysMulti([...regions], {
          basesPerSpan,
          signal,
        });
        return regions.map((_region, index) => {
          const start = packed.regionOffsets[index] ?? 0;
          const end = packed.regionOffsets[index + 1] ?? start;
          return {
            starts: packed.starts.slice(start, end),
            ends: packed.ends.slice(start, end),
            values: packed.scores.slice(start, end),
          };
        });
      },
    },
  };
}

async function captureFileGeneration(filePath: string): Promise<AlignedReadFileGenerationV1> {
  const canonicalPath = await resolveCanonicalPath(filePath);
  const info = await stat(canonicalPath, { bigint: true });
  if (!info.isFile()) throw new Error(`Expected regular file: ${canonicalPath}`);
  return {
    canonicalPath,
    size: Number(info.size),
    mtimeNs: info.mtimeNs.toString(),
    ctimeNs: info.ctimeNs.toString(),
    device: info.dev.toString(),
    inode: info.ino.toString(),
  };
}

async function resolveCompanionIndexPath(
  bamPath: string,
  format: 'bam' | 'cram',
  explicitIndexPath: string | undefined,
  root: string
): Promise<string> {
  const candidates = explicitIndexPath
    ? [explicitIndexPath]
    : format === 'bam'
      ? [`${bamPath}.bai`, `${bamPath}.csi`, bamPath.replace(/\.bam$/i, '.bai')]
      : [`${bamPath}.crai`, `${bamPath}.csi`, bamPath.replace(/\.cram$/i, '.crai')];
  for (const candidate of candidates) {
    try {
      const canonical = await resolveCanonicalPath(candidate);
      if (!isPathInsideBoundary(canonical, root)) continue;
      const info = await stat(canonical);
      if (info.isFile()) return canonical;
    } catch {
      continue;
    }
  }
  const expectedExt = format === 'bam' ? '.bai or .csi' : '.crai or .csi';
  throw new Error(`This ${format.toUpperCase()} needs a matching ${expectedExt} index inside the project.`);
}

function sha256Prefixed(value: string): string {
  return `sha256:${createHash('sha256').update(value).digest('hex')}`;
}

function normalizeChromForDiagnostic(name: string): string {
  return name.replace(/^chr/i, '').toLowerCase();
}

async function admitAlignedReadTrackViewSource(
  input: TrackViewSourceInput,
  reference: PreparedReferenceAssemblyEntryV1,
  root: string
): Promise<AdmittedTrackSource> {
  if (input.source.kind !== 'path') {
    throw new Error('BAM and CRAM tracks in Track View creation require a local project path.');
  }
  const format = input.format as 'bam' | 'cram';
  const bamPath = await resolveCanonicalPath(input.source.path);
  if (!isPathInsideBoundary(bamPath, root)) {
    throw new Error('Track source resolves outside the selected project.');
  }
  const indexPath = await resolveCompanionIndexPath(bamPath, format, input.indexPath, root);
  let referencePath: string | undefined;
  if (format === 'cram') {
    if (!input.referencePath) {
      throw new Error('Local CRAM tracks require a companion indexed referencePath.');
    }
    referencePath = await resolveCanonicalPath(input.referencePath);
    if (!isPathInsideBoundary(referencePath, root)) {
      throw new Error('CRAM reference FASTA resolves outside the selected project.');
    }
  }
  const alignmentGen = await captureFileGeneration(bamPath);
  const indexGen = await captureFileGeneration(indexPath);
  const referenceGen = referencePath ? await captureFileGeneration(referencePath) : undefined;
  const generation: AlignedReadSourceGenerationV1 = {
    contract: ALIGNED_READ_SOURCE_GENERATION_V1,
    alignment: alignmentGen,
    index: indexGen,
    ...(referenceGen ? { reference: referenceGen } : {}),
  };

  const baseUrl = getApiUrl().replace(/\/+$/, '');
  const response = await sidecarFetch(`${baseUrl}/tiles/alignment/header`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      bamPath,
      indexPath,
      ...(referencePath ? { referencePath } : {}),
      sourceGeneration: generation,
    }),
  });
  const body = (await response.json().catch(() => null)) as {
    format?: string;
    references?: Array<{ name: string; length: number }>;
    index?: { state?: string };
    detail?: string;
  } | null;
  if (!response.ok || !body) {
    throw new Error(
      typeof body?.detail === 'string' && body.detail.trim()
        ? body.detail.trim()
        : `Could not verify ${format.toUpperCase()} header (${response.status}).`
    );
  }
  if (body.format !== format) {
    throw new Error(`Expected ${format.toUpperCase()} alignment header, received ${String(body.format)}.`);
  }
  if (body.index?.state !== 'present') {
    throw new Error(`Could not verify the ${format.toUpperCase()} index.`);
  }
  const actualRefs = Array.isArray(body.references) ? body.references : [];
  const actualByName = new Map(actualRefs.map((entry) => [entry.name, entry]));
  const contigMap: Record<string, string> = {};
  const incompatibilities: string[] = [];
  for (const expected of reference.members) {
    const expectedLen = expected.lengthBp;
    if (!Number.isSafeInteger(expectedLen) || expectedLen! <= 0) {
      throw new Error(`Reference chromosome ${expected.chrom} has no verified length.`);
    }
    const actual = actualByName.get(expected.chrom);
    if (!actual) {
      const alias = actualRefs.find(
        (candidate) =>
          normalizeChromForDiagnostic(candidate.name) === normalizeChromForDiagnostic(expected.chrom)
      );
      incompatibilities.push(
        `missing exact reference "${expected.chrom}" (${expectedLen} bp)` +
          (alias ? `; found "${alias.name}" (rename contigs with samtools reheader)` : '')
      );
      continue;
    }
    if (actual.length !== expectedLen) {
      incompatibilities.push(
        `reference "${expected.chrom}" is ${actual.length} bp, expected ${expectedLen} bp`
      );
      continue;
    }
    contigMap[expected.chrom] = actual.name;
  }
  if (incompatibilities.length > 0) {
    throw new Error(
      `${format.toUpperCase()} is incompatible with ${reference.name}: ${incompatibilities.join('; ')}.`
    );
  }

  const checkedAt = new Date().toISOString();
  const referenceSignature = sha256Prefixed(
    JSON.stringify(
      reference.members.map((member) => [member.chrom, member.lengthBp]).sort((a, b) => String(a[0]).localeCompare(String(b[0])))
    )
  );
  const sourceSignature = sha256Prefixed(
    JSON.stringify(
      actualRefs
        .map((entry): [string, number] => [entry.name, entry.length])
        .sort((a, b) => a[0].localeCompare(b[0]))
    )
  );
  const sourceInput = { kind: 'path' as const, path: bamPath };
  const indexInput = { kind: 'path' as const, path: indexPath };
  const referenceInput = referencePath ? ({ kind: 'path' as const, path: referencePath } as const) : undefined;
  const request = parseTrackAdmissionRequestV1({
    contract: 'dnaforge.track-admission-request.v1',
    assemblyId: reference.id,
    source: { kind: 'local-file', path: bamPath },
    index: { kind: 'local-file', path: indexPath },
    ...(referencePath ? { reference: { kind: 'local-file', path: referencePath } } : {}),
    formatId: format,
    scientificKind: 'reads',
    ...(input.label ? { label: input.label } : {}),
    ingress: { kind: 'automation' },
  });
  const fingerprint = sha256Prefixed(
    `dnaforge:aligned-read-source:v1\u0000${format}\u0000${alignedReadSourceGenerationKey(generation)}`
  );

  return {
    admissionVersion: 2,
    request,
    admittedAt: checkedAt,
    uri: formatInputUri(sourceInput),
    formatId: format,
    input: sourceInput,
    index: indexInput,
    ...(referenceInput ? { reference: referenceInput } : {}),
    recommendedTypes: ['pileup'],
    fingerprint,
    readerKind: 'bam',
    scientificKind: 'reads',
    assemblyId: reference.id,
    referenceReceipt: {
      assemblyId: reference.id,
      referenceSignature,
      sourceSignature,
      contigMap,
      checkedContigs: Object.keys(contigMap).length,
      status: 'compatible',
      checkedAt,
    },
    provenance: {
      provider: 'local-file',
      sourceKind: 'local-file',
      ...(input.label ? { label: input.label } : {}),
    },
    expectedValidators: {
      contentLength: alignmentGen.size,
    },
    alignedReadGeneration: generation,
    alignedReadIndexState: 'present',
  };
}

export async function admitTrackViewSource(
  input: TrackViewSourceInput,
  reference: PreparedReferenceAssemblyEntryV1,
  root: string
): Promise<AdmittedTrackSource> {
  if (input.format === 'bam' || input.format === 'cram') {
    return admitAlignedReadTrackViewSource(input, reference, root);
  }
  const request = directTrackAdmissionRequest({
    assemblyId: reference.id,
    input: input.source,
    formatId: input.format,
    ...(input.label ? { label: input.label } : {}),
    ingress: 'automation',
  });
  const admit = input.format === 'bigwig' ? admitIndexedBigWigRequest : admitIndexedBigBedRequest;
  return admit({
    request,
    assemblyReferences: reference.members.map((entry) => ({
      name: entry.chrom,
      length: entry.lengthBp!,
      aliases: entry.aliases
        ? Object.values(entry.aliases).flatMap((value) =>
            typeof value === 'string' ? [value] : (value ?? [])
          )
        : undefined,
    })),
    runtime: createRuntime(root),
  });
}
