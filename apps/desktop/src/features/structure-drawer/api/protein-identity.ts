import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex } from '@noble/hashes/utils';

export type IdentityConfidence = 'authoritative' | 'exact' | 'strong' | 'heuristic' | 'degraded';

export type IdentityEvidenceKind =
  | 'allele_translation'
  | 'qualifier_translation'
  | 'qualifier_translation_invalid'
  | 'qualifier_translation_mismatch'
  | 'derived_cds_translation'
  | 'registered_protein_entity'
  | 'initiator_normalization'
  | 'internal_stop'
  | 'non_standard_residue'
  | 'protein_invalid_residue'
  | 'canonicalization_mismatch'
  | 'genbank_db_xref'
  | 'genbank_protein_id'
  | 'genbank_locus_tag'
  | 'genbank_gene_name'
  | 'label_gene_token'
  | 'exact_sequence_checksum'
  | 'exact_sequence_no_match'
  | 'ambiguous_exact_sequence'
  | 'provider_cross_reference'
  | 'provider_validation'
  | 'provider_metadata'
  | 'provider_no_match'
  | 'provider_error'
  | 'provider_timeout'
  | 'provider_unavailable'
  | 'similarity_search';

export interface IdentityEvidenceInput {
  schemaVersion: 2;
  kind: IdentityEvidenceKind;
  source: 'genbank' | 'sequence_viewer' | 'uniprot' | 'rcsb' | 'alphafold' | 'waypoint';
  confidence: IdentityConfidence;
  label: string;
  details?: Record<string, string | number | boolean | null | undefined>;
}

export interface IdentityEvidence {
  schemaVersion: 2;
  id: string;
  kind: IdentityEvidenceKind;
  source: IdentityEvidenceInput['source'];
  confidence: IdentityConfidence;
  label: string;
  details?: Record<string, string | number | boolean | null>;
}

export interface FeatureLocationSegment {
  start0: number;
  end0: number;
  strand: 1 | -1;
}

export interface FeatureIdentityInput {
  type: string;
  label?: string;
  entityId?: string;
  circular: boolean;
  segments: FeatureLocationSegment[];
  hintSummary: {
    dbXrefCount: number;
    hasProteinId: boolean;
    hasLocusTag: boolean;
    hasGeneName: boolean;
    taxonId?: number;
  };
  evidenceIds?: string[];
}

export interface FeatureIdentity {
  kind: 'sequence_feature';
  entityId?: string;
  featureKey: string;
  label?: string;
  location: {
    segments: FeatureLocationSegment[];
    circular: boolean;
  };
  hintSummary: FeatureIdentityInput['hintSummary'];
  evidenceIds: string[];
}

export type StructureProteinSource =
  | 'allele_translation'
  | 'qualifier_translation'
  | 'derived_cds'
  | 'standalone_protein_entity';

export interface ProteinSequenceIdentity {
  kind: 'protein_sequence';
  schemaVersion: 2;
  identityKey: string;
  canonicalizationStatus: 'renderer_preflight' | 'sidecar_confirmed';
  lookupSequence: string;
  canonicalLookupSequence: string;
  length: number;
  source: StructureProteinSource;
  rawSequence?: string;
  derivedSequence?: string;
  qualifierSequence?: string;
  startCodon: string | null;
  initiatorNormalized: boolean;
  translationConfig?: {
    geneticCode: number;
    frame: 0 | 1 | 2;
  };
  digests: {
    md5?: string;
    sha256: string;
  };
  evidenceIds: string[];
}

export interface ExternalProteinMatch {
  id: string;
  kind: 'uniprot';
  accession: string;
  providerIdentityKey: string;
  reviewed?: boolean;
  taxonId?: number;
  organism?: string;
  match: 'exact_sequence' | 'xref' | 'id_mapping' | 'name_search';
  sequenceIdentity?: number;
  checksumMd5?: string;
  rank: number;
  rankReasons: string[];
  selected: boolean;
  lastValidatedAt?: string;
  evidenceIds: string[];
}

export type ExternalProteinIdentity =
  | {
      kind: 'uniprot';
      id: string;
      accession: string;
      providerIdentityKey: string;
      reviewed?: boolean;
      taxonId?: number;
      organism?: string;
      match: 'exact_sequence' | 'xref' | 'id_mapping' | 'name_search';
      sequenceIdentity?: number;
      checksumMd5?: string;
      rankReasons?: string[];
      lastValidatedAt?: string;
      evidenceIds: string[];
    }
  | {
      kind: 'refseq_protein' | 'genbank_protein' | 'ncbi_gene' | 'gene_symbol';
      id: string;
      taxonId?: number;
      evidenceIds: string[];
    };

export interface ProteinResolutionSet {
  kind: 'protein_resolution_set';
  queryMd5: string;
  selectedExternalProteinId: string | null;
  matches: ExternalProteinMatch[];
  evidenceIds: string[];
}

export type StructureIdentity =
  | {
      kind: 'rcsb';
      id: string;
      pdbId: string;
      providerIdentityKey: string;
      pdbEntityId?: string;
      labelAsymIds?: string[];
      authAsymIds?: string[];
      assemblyId?: string;
      uniprotIds?: string[];
      referenceSequenceIds?: string[];
      entitySequenceLength?: number;
      chainCoverage?: number;
      source: 'direct_xref' | 'uniprot_xref' | 'rcsb_metadata' | 'sequence_similarity';
      sequenceIdentity?: number;
      coverage?: number;
      lastValidatedAt?: string;
      evidenceIds: string[];
    }
  | {
      kind: 'alphafold';
      id: string;
      accession: string;
      providerIdentityKey: string;
      modelId?: string;
      version?: string;
      fragment?: string;
      source: 'uniprot_accession' | 'provider_validation';
      meanPlddt?: number;
      lastValidatedAt?: string;
      evidenceIds: string[];
    };

export interface ProteinIdentityLedger {
  schemaVersion: 2;
  feature?: FeatureIdentity;
  sequence: ProteinSequenceIdentity;
  externalProteins: ExternalProteinIdentity[];
  resolutionSets: ProteinResolutionSet[];
  structures: StructureIdentity[];
  evidence: IdentityEvidence[];
}

export type CanonicalProteinResult =
  | {
      ok: true;
      sequence: string;
      exactLookupEligible: boolean;
      evidence: Array<
        { kind: 'internal_stop'; residue: '*' } | { kind: 'non_standard_residue'; residue: string }
      >;
    }
  | {
      ok: false;
      reason: 'empty' | 'invalid_residue';
      evidence: Array<{ kind: 'protein_invalid_residue'; residue?: string }>;
    };

const INITIATOR_CODONS = new Set(['ATG', 'GTG', 'TTG', 'CTG']);
const NON_STANDARD_RESIDUES = new Set(['U', 'O', 'X', 'B', 'Z', 'J']);
const TEXT_ENCODER = new TextEncoder();

export function canonicalProtein(input: string): CanonicalProteinResult {
  const withoutWhitespace = input.replace(/\p{White_Space}/gu, '');
  const upper = withoutWhitespace.toUpperCase();
  const sequence = upper.endsWith('*') ? upper.slice(0, -1) : upper;

  if (!sequence) {
    return {
      ok: false,
      reason: 'empty',
      evidence: [{ kind: 'protein_invalid_residue' }],
    };
  }

  for (const residue of sequence) {
    if (!/^[A-Z*]$/.test(residue)) {
      return {
        ok: false,
        reason: 'invalid_residue',
        evidence: [{ kind: 'protein_invalid_residue', residue }],
      };
    }
  }

  const evidence: Extract<CanonicalProteinResult, { ok: true }>['evidence'] = [];
  let exactLookupEligible = true;

  if (sequence.includes('*')) {
    exactLookupEligible = false;
    evidence.push({ kind: 'internal_stop', residue: '*' });
  }

  for (const residue of sequence) {
    if (NON_STANDARD_RESIDUES.has(residue)) {
      evidence.push({ kind: 'non_standard_residue', residue });
    }
  }

  return {
    ok: true,
    sequence,
    exactLookupEligible,
    evidence,
  };
}

export function normalizeInitiator(
  sequence: string,
  startCodon: string | null,
  source: StructureProteinSource
): { sequence: string; applied: boolean } {
  const codon = startCodon?.toUpperCase() ?? null;
  if (source !== 'derived_cds' || !sequence || !codon || !INITIATOR_CODONS.has(codon)) {
    return { sequence, applied: false };
  }
  if (sequence[0] === 'M') {
    return { sequence, applied: false };
  }
  return { sequence: `M${sequence.slice(1)}`, applied: true };
}

export function canonicalJson(value: unknown): string {
  return canonicalJsonInternal(value, { allowArrays: false });
}

export function canonicalJsonWithArrays(value: unknown): string {
  return canonicalJsonInternal(value, { allowArrays: true });
}

export function evidenceId(evidence: IdentityEvidenceInput): string {
  const payload = {
    schemaVersion: evidence.schemaVersion,
    kind: evidence.kind,
    source: evidence.source,
    confidence: evidence.confidence,
    label: evidence.label,
    details: evidence.details,
  };
  const digest = sha256Hex(canonicalJson(payload));
  return `ev:${evidence.kind}:${evidence.source}:${digest.slice(0, 16)}`;
}

export function makeIdentityEvidence(
  input: Omit<IdentityEvidenceInput, 'schemaVersion'>
): IdentityEvidence {
  const payload: IdentityEvidenceInput = { schemaVersion: 2, ...input };
  const details = stripUndefinedDetails(input.details);
  return {
    schemaVersion: 2,
    id: evidenceId(payload),
    kind: input.kind,
    source: input.source,
    confidence: input.confidence,
    label: input.label,
    ...(details ? { details } : {}),
  };
}

export function buildFeatureIdentity(input: FeatureIdentityInput): FeatureIdentity {
  const segments = [...input.segments].sort(
    (left, right) =>
      left.start0 - right.start0 || left.end0 - right.end0 || left.strand - right.strand
  );
  const keyPayload = canonicalJsonInternal(
    {
      schemaVersion: 2,
      kind: 'sequence_feature',
      type: input.type,
      entityId: input.entityId ?? null,
      label: input.label ?? null,
      circular: input.circular,
      segments,
    },
    { allowArrays: true }
  );

  return {
    kind: 'sequence_feature',
    entityId: input.entityId,
    featureKey: `feature:v2:${sha256Hex(keyPayload)}`,
    label: input.label,
    location: {
      segments,
      circular: input.circular,
    },
    hintSummary: input.hintSummary,
    evidenceIds: input.evidenceIds ?? [],
  };
}

export function buildProteinSequenceIdentity(input: {
  lookupSequence: string;
  rawSequence?: string;
  source: StructureProteinSource;
  startCodon: string | null;
  initiatorNormalized: boolean;
  translationConfig?: ProteinSequenceIdentity['translationConfig'];
  evidenceIds: string[];
}): ProteinSequenceIdentity | null {
  const canonical = canonicalProtein(input.lookupSequence);
  if (!canonical.ok) return null;
  const sha256 = sha256Hex(canonical.sequence);
  return {
    kind: 'protein_sequence',
    schemaVersion: 2,
    identityKey: `protein-sequence:v2:${sha256}`,
    canonicalizationStatus: 'renderer_preflight',
    lookupSequence: canonical.sequence,
    canonicalLookupSequence: canonical.sequence,
    length: canonical.sequence.length,
    source: input.source,
    rawSequence: input.rawSequence,
    startCodon: input.startCodon,
    initiatorNormalized: input.initiatorNormalized,
    ...(input.translationConfig ? { translationConfig: input.translationConfig } : {}),
    digests: { sha256 },
    evidenceIds: input.evidenceIds,
  };
}

export function buildIdentityRequestKey(featureKey: string, proteinIdentityKey: string): string {
  return `req:${featureKey}:${proteinIdentityKey}`;
}

function stripUndefinedDetails(
  details: IdentityEvidenceInput['details']
): Record<string, string | number | boolean | null> | undefined {
  if (!details) return undefined;
  const entries = Object.entries(details).filter(([, value]) => value !== undefined);
  if (entries.length === 0) return undefined;
  return Object.fromEntries(entries) as Record<string, string | number | boolean | null>;
}

function canonicalJsonInternal(value: unknown, opts: { allowArrays: boolean }): string {
  if (value === undefined) return '';
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? JSON.stringify(value) : JSON.stringify(String(value));
  }
  if (Array.isArray(value)) {
    if (!opts.allowArrays) {
      throw new Error('canonicalJson does not accept arrays');
    }
    return `[${value.map((item) => canonicalJsonInternal(item, opts)).join(',')}]`;
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, entryValue]) => entryValue !== undefined)
      .sort(([left], [right]) => left.localeCompare(right));
    return `{${entries
      .map(
        ([key, entryValue]) => `${JSON.stringify(key)}:${canonicalJsonInternal(entryValue, opts)}`
      )
      .join(',')}}`;
  }
  throw new Error(`Unsupported canonical JSON value type: ${typeof value}`);
}

export function sha256Hex(input: string): string {
  return bytesToHex(sha256(TEXT_ENCODER.encode(input)));
}
