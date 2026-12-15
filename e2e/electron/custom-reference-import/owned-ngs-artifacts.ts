import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { basename, join, resolve, sep } from 'node:path';
import { z } from 'zod';

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const sha = z.string().regex(/^[0-9a-f]{64}$/u);
const plainName = z
  .string()
  .refine((name) => basename(name) === name && !['.', '..'].includes(name));
const fileIdentity = z.object({ file: plainName, sha256: sha, bytes: z.number().int().positive() });
const relativeLicense = z
  .string()
  .refine(
    (name) =>
      !name.includes('\\') &&
      name.split('/').every((part) => part.length > 0 && !['.', '..'].includes(part))
  );
const sourceArchive = z.object({
  url: z.string().url(),
  bytes: z.number().int().positive(),
  sha256: sha,
  root: plainName,
  licenses: z.array(relativeLicense).min(1),
});
const sources = z
  .record(z.string(), sourceArchive)
  .refine((value) => Object.keys(value).length > 0);
const lockSchema = z.object({ schema: z.literal('dnaforge.ngs-tools-source.v1'), sources });
const receiptSchema = z.object({
  schema: z.literal('dnaforge.ngs-tools-build.v1'),
  phase: z.literal('source-build-before-package-signing'),
  sourceCommit: z.string().regex(/^[0-9a-f]{40}$/u),
  runId: z.string().min(1).nullable(),
  recipeKey: sha,
  builderSha256: sha,
  verifierSha256: sha,
  nativeBinaryVerifierSha256: sha,
  sourceLockSha256: sha,
  compiler: z.string().min(1),
  sdk: z.string().min(1),
  deploymentTarget: z.literal('12.0'),
  target: z.enum(['aarch64-apple-darwin', 'x86_64-apple-darwin']),
  profile: z.literal('local-bam-v1'),
  sources,
  tools: z.object({ minimap2: fileIdentity, samtools: fileIdentity }).strict(),
  licenses: z.array(fileIdentity).min(1),
  staticLibraries: z.object({ htslib: sha }),
});

export interface OwnedNgsArtifact {
  readonly path: string;
  readonly kind: 'producer-receipt' | 'source-lock' | 'tool' | 'license' | 'input' | 'output';
  readonly name: string;
  readonly sha256: string;
  readonly bytes: number;
}

function readBounded(file: string, limit: number): Buffer {
  const info = lstatSync(file);
  if (!info.isFile() || info.size > limit)
    throw new Error(`Not a bounded regular artifact: ${file}`);
  const bytes = readFileSync(file);
  if (bytes.length > limit) throw new Error(`Artifact grew beyond its bound: ${file}`);
  return bytes;
}

export function collectOwnedNgsArtifacts(input: {
  helpers: string;
  inputs: readonly string[];
  outputs: readonly string[];
}): readonly OwnedNgsArtifact[] {
  const root = realpathSync(input.helpers);
  const files: OwnedNgsArtifact[] = [];
  const add = (
    file: string,
    kind: OwnedNgsArtifact['kind'],
    limit: number,
    expected?: { sha256: string; bytes?: number }
  ) => {
    if (kind !== 'input' && kind !== 'output' && !realpathSync(file).startsWith(root + sep))
      throw new Error('Producer artifact escaped its Helpers directory');
    const data = readBounded(file, limit);
    const hash = digest(data);
    if (
      expected &&
      (hash !== expected.sha256 || (expected.bytes !== undefined && data.length !== expected.bytes))
    )
      throw new Error(`Artifact differs from its producer receipt: ${file}`);
    files.push({
      path: resolve(file),
      kind,
      name: basename(file),
      sha256: hash,
      bytes: data.length,
    });
    return data;
  };
  const receiptBytes = add(join(root, 'ngs-tools.build.json'), 'producer-receipt', 256 * 1024);
  const receipt = receiptSchema.parse(JSON.parse(receiptBytes.toString('utf8')));
  const lockBytes = add(join(root, 'ngs-tools.source.lock.json'), 'source-lock', 256 * 1024, {
    sha256: receipt.sourceLockSha256,
  });
  const lock = lockSchema.parse(JSON.parse(lockBytes.toString('utf8')));
  if (JSON.stringify(receipt.sources) !== JSON.stringify(lock.sources))
    throw new Error('Producer archives differ from the source lock');
  const expectedLicenses = Object.entries(lock.sources)
    .flatMap(([source, spec]) =>
      spec.licenses.map((file) => `${source}-${file.replaceAll('/', '-')}`)
    )
    .sort();
  const actualLicenses = receipt.licenses.map(({ file }) => file).sort();
  if (
    new Set(actualLicenses).size !== actualLicenses.length ||
    JSON.stringify(actualLicenses) !== JSON.stringify(expectedLicenses)
  )
    throw new Error('Producer license inventory does not cover the source lock');
  for (const [name, tool] of Object.entries(receipt.tools)) {
    if (tool.file !== `${name}-${receipt.target}`)
      throw new Error('Producer tool does not match its target');
    add(join(root, tool.file), 'tool', 64 * 1024 * 1024, tool);
  }
  for (const license of receipt.licenses)
    add(join(root, 'ngs-tools.licenses', license.file), 'license', 256 * 1024, license);
  for (const file of input.inputs) add(file, 'input', 8 * 1024 * 1024);
  for (const file of input.outputs) add(file, 'output', 8 * 1024 * 1024);
  if (new Set(files.map(({ path }) => path)).size !== files.length)
    throw new Error('Duplicate retained artifact');
  return files;
}

export function assertOwnedNgsArtifactsUnchanged(files: readonly OwnedNgsArtifact[]): void {
  for (const file of files) {
    const bytes = readBounded(file.path, file.bytes);
    if (bytes.length !== file.bytes || digest(bytes) !== file.sha256)
      throw new Error(`Retained artifact changed during native import: ${file.name}`);
  }
}
