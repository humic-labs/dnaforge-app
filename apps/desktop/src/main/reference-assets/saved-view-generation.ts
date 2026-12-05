import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import type { PreparedReferenceAssemblyEntryV1 } from '../../shared/reference-assets-ipc';
import { canonicalWorkspacePath } from '../primer-artifact-files';
import { fileRevisionStamp, stableFileDigest } from '../stable-file-digest';
import {
  gziPathForPreparedFasta,
  readPreparedFaiLength,
} from './reference-preparation-file-integrity';
import {
  LOCAL_PREPARED_REFERENCE_SOURCE_RECEIPT_FILE,
  localPreparedSourceReceiptMatches,
} from './prepared-reference-source-receipt';
import { parsePortablePreparedReferenceSourceReceiptV2 } from './portable-prepared-reference-source-receipt';
import {
  parsePreparedReferenceDefinition,
  preparedReferenceAssemblyEntry,
  PREPARED_REFERENCE_DEFINITION_FILE,
} from './reference-preparation-manifest';

export async function readSavedViewGeneration(
  root: string,
  catalog: string,
  id: string,
  expectedIdentity: string
) {
  const snapshots = new Map<string, string>();
  const observe = async (path: string) => {
    await canonicalWorkspacePath({ workspaceRoot: root, path, artifactNoun: 'prepared reference' });
    snapshots.set(path, await fileRevisionStamp(path));
    return path;
  };
  const definitionPath = await observe(join(root, PREPARED_REFERENCE_DEFINITION_FILE));
  const definition = parsePreparedReferenceDefinition(
    JSON.parse(await readFile(definitionPath, 'utf8')),
    catalog
  );
  const entry = preparedReferenceAssemblyEntry(definition);
  if (entry.id !== id || entry.referenceIdentity?.sequenceIdentity !== expectedIdentity)
    throw Error('The saved reference sequence revision does not match this generation.');
  const hash = createHash('sha256');
  hash.update(await stableFileDigest(definitionPath, snapshots.get(definitionPath)!));
  const members: PreparedReferenceAssemblyEntryV1['members'][number][] = [];
  for (const member of entry.members) {
    if (!member.manifest) throw Error('A saved reference chromosome has no prepared files.');
    const manifest = member.manifest;
    const fastaPath = resolve(root, manifest.fastaPath);
    const faiPath = resolve(root, manifest.faiPath);
    const gziPath = gziPathForPreparedFasta(fastaPath);
    const annotation =
      manifest.gffPath && manifest.tbiPath
        ? {
            gffPath: resolve(root, manifest.gffPath),
            tbiPath: resolve(root, manifest.tbiPath),
          }
        : undefined;
    const paths = {
      fasta: fastaPath,
      fai: faiPath,
      ...(gziPath && { gzi: gziPath }),
      ...(annotation && { gff: annotation.gffPath, tbi: annotation.tbiPath }),
    };
    const receiptPath = await observe(
      join(dirname(fastaPath), LOCAL_PREPARED_REFERENCE_SOURCE_RECEIPT_FILE)
    );
    const raw: unknown = JSON.parse(await readFile(receiptPath, 'utf8'));
    const portable = parsePortablePreparedReferenceSourceReceiptV2(raw);
    if (
      portable &&
      (portable.chrom !== member.chrom ||
        portable.source.fastaSha256 !== definition.source.fastaSha256 ||
        portable.source.gffSha256 !== definition.source.gffSha256)
    )
      throw Error('Prepared reference provenance does not match its generation.');
    for (const [key, path] of Object.entries(paths)) {
      await observe(path);
      const digest = await stableFileDigest(path, snapshots.get(path)!);
      if (
        portable &&
        key !== 'gzi' &&
        portable.output[key as keyof typeof portable.output].sha256 !== digest
      )
        throw Error('The prepared reference failed content verification.');
      hash.update(JSON.stringify([member.chrom, key, digest]));
    }
    if (
      !portable &&
      !localPreparedSourceReceiptMatches({
        value: raw,
        chrom: member.chrom,
        source: null,
        output: {
          fasta: await stat(fastaPath),
          fai: await stat(faiPath),
          ...(annotation && {
            gff: await stat(annotation.gffPath),
            tbi: await stat(annotation.tbiPath),
          }),
        },
      })
    )
      throw Error('The prepared files have changed since the reference was indexed.');
    if ((await readPreparedFaiLength(faiPath, member.chrom)) !== member.lengthBp)
      throw Error('The chromosome index does not match the saved reference.');
    members.push({ ...member, manifest: { fastaPath, faiPath, ...annotation } });
  }
  for (const [path, before] of snapshots) {
    if (before !== (await fileRevisionStamp(path)))
      throw Error('The prepared generation changed during verification.');
  }
  return { entry: { ...entry, members }, artifactsSha256: hash.digest('hex') };
}
