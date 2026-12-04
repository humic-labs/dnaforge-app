import { decodeSequenceDocument, parseAb1, reverseComplement } from '@waypoint/sequence-utils';
import { platform } from '../../platform';
import { isPathInsideBoundary } from '../../shared/path-boundary';
import type { WorkspaceFolder } from '../../stores/workspaceStore';
import {
  fromPackageRelative,
  parseSequencePackageDocument,
  resolveSequenceProductFile,
} from '../../db/sequence-package';
import { locateSequencePackageMetaPath } from '../../db/sequence-package-io';
import { resolveMultiRootPath } from '../workspace/public/path-resolve';
import { callPairwiseCircularAware } from './utils/circular-alignment';

export interface CloneCheckMatchEvidence {
  referencePath: string;
  strand: 'forward' | 'reverse' | 'undetermined';
  matchedBases: number;
  alignedBases: number;
  readLength: number;
  identity: number;
  coverage: number;
}

type MatchedRead = { readPath: string; sampleName?: string; evidence: CloneCheckMatchEvidence };
type Unresolved = {
  readPath: string;
  status: 'unmatched' | 'ambiguous';
  candidates: CloneCheckMatchEvidence[];
};
const traceFile = /\.(ab1|abi)$/i;
const referenceFile = /\.(gb|gbk|genbank|dna|fa|fna|fasta)$/i;

export function measureReadMatch(
  referencePath: string,
  strand: CloneCheckMatchEvidence['strand'],
  readLength: number,
  alignedQuery: string,
  alignedReference: string
): CloneCheckMatchEvidence {
  if (alignedQuery.length !== alignedReference.length)
    throw new Error('Incomplete pairwise alignment.');
  const q = alignedQuery.toUpperCase(),
    r = alignedReference.toUpperCase();
  let alignedBases = 0,
    matchedBases = 0,
    start = -1,
    end = -1;
  for (let i = 0; i < q.length; i++) {
    if (q[i] === '-' || r[i] === '-') continue;
    if (start < 0) start = i;
    end = i;
    alignedBases++;
    if (q[i] === r[i] && 'ACGT'.includes(q[i])) matchedBases++;
  }
  return {
    referencePath,
    strand,
    readLength,
    alignedBases,
    matchedBases,
    coverage: alignedBases / readLength,
    identity: start < 0 ? 0 : matchedBases / (end - start + 1),
  };
}

const minimumMatchedBases = 40;
const minimumReadCoverage = 0.65;
const minimumIdentity = 0.9;
const minimumReferenceSeparation = 0.03;

const strength = (c: CloneCheckMatchEvidence) => c.identity * c.coverage;
export function classifyReadMatch(
  candidates: CloneCheckMatchEvidence[]
): 'matched' | Unresolved['status'] {
  const [best, next] = [...candidates].sort((a, b) => strength(b) - strength(a));
  if (
    !best ||
    best.matchedBases < minimumMatchedBases ||
    best.coverage < minimumReadCoverage ||
    best.identity < minimumIdentity
  )
    return 'unmatched';
  if (next && strength(best) - strength(next) < minimumReferenceSeparation) return 'ambiguous';
  return 'matched';
}

export async function discoverCloneCheckInputs(
  folders: WorkspaceFolder[],
  input: { inputPaths: string[]; referencePath?: string }
) {
  if (!input.inputPaths.length) throw new Error('Select a folder or raw Sanger files.');
  const inputs = input.inputPaths.map((path) => resolveMultiRootPath(folders, path));
  const folder = inputs[0].folder;
  if (
    folder.pinned ||
    !folders.some((f) => f.path === folder.path) ||
    inputs.some((p) => p.folder.path !== folder.path)
  )
    throw new Error('Select reads from one writable project.');
  const fs = platform().fs;
  const root = (await fs.stat(folder.path)).canonicalPath;
  const reads = new Set<string>(),
    refs = new Set<string>();
  async function checked(path: string) {
    const info = await fs.stat(path);
    if (!isPathInsideBoundary(info.canonicalPath, root))
      throw new Error('The selected inputs must stay within their project.');
    return info;
  }
  async function collect(
    path: string,
    kind: 'reads' | 'references',
    visited: Set<string>,
    explicit: boolean
  ): Promise<void> {
    const info = await checked(path);
    if (visited.has(info.canonicalPath)) return;
    visited.add(info.canonicalPath);
    if (info.isDirectory) {
      const metadata = await locateSequencePackageMetaPath(path, (p) => fs.exists(p));
      if (metadata) {
        await checked(metadata);
        const doc = parseSequencePackageDocument(await fs.readTextFile(metadata));
        const product = resolveSequenceProductFile(doc.product.file, await fs.readDir(path));
        await collect(fromPackageRelative(product, path), kind, visited, explicit);
        return;
      }
      for (const e of await fs.readDir(path)) {
        if (e.name.startsWith('.') || e.name === 'node_modules') continue;
        if (e.isDirectory || (kind === 'reads' ? traceFile : referenceFile).test(e.name))
          await collect(path + '/' + e.name, kind, visited, false);
      }
    } else if (info.isFile && (kind === 'reads' ? traceFile : referenceFile).test(path)) {
      (kind === 'reads' ? reads : refs).add(info.canonicalPath);
    } else if (explicit)
      throw new Error('Choose raw AB1 reads and a supported sequence reference.');
  }
  const seenReads = new Set<string>();
  for (const item of inputs) await collect(item.absolutePath, 'reads', seenReads, true);
  if (!reads.size) throw new Error('No raw Sanger traces were found in the selected inputs.');
  if (input.referencePath) {
    const ref = resolveMultiRootPath(folders, input.referencePath);
    if (ref.folder.path !== folder.path)
      throw new Error('Choose a reference from the same project.');
    if (
      (await checked(ref.absolutePath)).isDirectory &&
      !(await locateSequencePackageMetaPath(ref.absolutePath, (p) => fs.exists(p)))
    )
      throw new Error('Choose a sequence as the reference.');
    await collect(ref.absolutePath, 'references', new Set(), true);
  } else {
    await collect(folder.path, 'references', new Set(), false);
  }
  const skippedReferences: {
    referencePath: string;
    reason: 'too-large' | 'multiple-records' | 'not-nucleotide' | 'invalid-format';
  }[] = [];
  const skip = (
    referencePath: string,
    reason: (typeof skippedReferences)[number]['reason'],
    message: string
  ) => {
    if (input.referencePath) throw new Error(message + ': ' + referencePath);
    skippedReferences.push({ referencePath, reason });
  };
  const referenceSequences = [];
  for (const path of [...refs].sort()) {
    const stat = await checked(path);
    if (stat.size > 32 * 1024 * 1024) {
      skip(path, 'too-large', 'Reference is too large for a small-reference clone check');
      continue;
    }
    const content = /\.dna$/i.test(path) ? await fs.readFile(path) : await fs.readTextFile(path);
    if (typeof content === 'string' && (content.match(/^(?:>|LOCUS[ \t])/gm)?.length ?? 0) > 1) {
      skip(path, 'multiple-records', 'Choose a single-record reference');
      continue;
    }
    let sequence: ReturnType<typeof decodeSequenceDocument>['sequence'];
    try {
      sequence = decodeSequenceDocument(content, {
        path,
        filename: path.split('/').pop(),
      }).sequence;
    } catch (error) {
      skip(
        path,
        'invalid-format',
        error instanceof Error ? error.message : 'Invalid sequence reference'
      );
      continue;
    }
    if (!sequence.sequence || !/^[ACGTURYSWKMBDHVN]+$/i.test(sequence.sequence)) {
      skip(path, 'not-nucleotide', 'Choose a nucleotide reference');
      continue;
    }
    referenceSequences.push({
      path,
      sequence: sequence.sequence.toUpperCase(),
      circular: !!sequence.circular,
    });
  }
  const groups = new Map<string, MatchedRead[]>(),
    unresolved: Unresolved[] = [];
  for (const readPath of [...reads].sort()) {
    const bytes = await fs.readFile(readPath);
    const read = parseAb1(new Uint8Array(bytes).buffer, readPath.split('/').pop());
    if (!read.sequence.length || !read.metadata?.trace)
      throw new Error('Missing Sanger trace or base calls in ' + readPath);
    const forward = read.sequence.toUpperCase(),
      reverse = reverseComplement(forward);
    const candidates: CloneCheckMatchEvidence[] = [];
    for (const ref of referenceSequences) {
      if (Math.min(ref.sequence.length, forward.length) < minimumMatchedBases) continue;
      const pair = await Promise.all(
        [forward, reverse].map(async (query) => {
          const a = await callPairwiseCircularAware({
            query,
            reference: ref.sequence,
            isCircular: ref.circular,
          });
          const aligned = a.aligned_query.replaceAll('-', '').toUpperCase();
          const matchesForward = forward.includes(aligned);
          const matchesReverse = reverse.includes(aligned);
          const orientation =
            matchesForward === matchesReverse
              ? 'undetermined'
              : matchesForward
                ? 'forward'
                : 'reverse';
          return measureReadMatch(
            ref.path,
            orientation,
            forward.length,
            a.aligned_query,
            a.aligned_reference
          );
        })
      );
      pair.sort((a, b) => strength(b) - strength(a));
      if (strength(pair[0]) === strength(pair[1]) && pair[0].strand !== pair[1].strand)
        pair[0].strand = 'undetermined';
      candidates.push(pair[0]);
    }
    candidates.sort(
      (a, b) => strength(b) - strength(a) || a.referencePath.localeCompare(b.referencePath)
    );
    const status = classifyReadMatch(candidates);
    if (status !== 'matched') {
      unresolved.push({ readPath, status, candidates: candidates.slice(0, 5) });
      continue;
    }
    const evidence = candidates[0];
    const sampleName =
      typeof read.metadata.sampleName === 'string' ? read.metadata.sampleName.trim() : undefined;
    const group = groups.get(evidence.referencePath) ?? [];
    group.push({ readPath, sampleName, evidence });
    groups.set(evidence.referencePath, group);
  }
  return {
    projectRoot: folder.path,
    referencePaths: referenceSequences.map((ref) => ref.path),
    skippedReferences,
    unresolved,
    groups: [...groups].map(([referencePath, reads]) => ({ referencePath, reads })),
  };
}
