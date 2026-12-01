import { constants, type Stats } from 'node:fs';
import { access, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { constants as zlib, createGunzip } from 'node:zlib';
import { LocalIndexedGenomeDataSource } from '@waypoint/genome-data/node';
import { app } from 'electron';
import {
  buildIndexedGenomePaths,
  extensionForPath,
} from '../features/sequence/indexed-genome-paths';
import { DocumentReadError, documentReadError } from '../shared/document-read-failure';
import type { IndexedGenomeManifest } from '../shared/indexed-genome';
import { isBinaryContent } from '../utils/fileTypes';
import type { DocumentOpenSource } from './document-open-source';
import { readCurrentIndexedGenomeCache } from './ipc/indexed-genome-session-prep';
import { resolveDnaIndexerHelperPath } from './reference-assets/local-reference-asset-authority';
import { sidecarSessionAuthority } from './sidecar-session-runtime';

const HEADER_BYTES = 8192;
const fastaCompanionSuffixes = ['.fa', '.fa.gz', '.fasta', '.fasta.gz', '.fna', '.fna.gz'];

export async function inspectIndexedGenomeDocument(
  source: DocumentOpenSource,
  canonicalPath: string,
  metadata: Stats
): Promise<'needs-index' | void> {
  if (!source.workspaceRoot) throw new DocumentReadError('project');
  const extension = extensionForPath(canonicalPath);
  const cached = await readCurrentIndexedGenomeCache(
    {
      source: { sourcePath: canonicalPath, sourceExt: extension },
      stat: metadata,
      workspaceRoot: source.workspaceRoot,
    },
    source
  );
  if (cached) {
    try {
      await readPreparedSequence(cached.manifest);
    } catch (error) {
      if (documentReadError(error).code === 'permission') throw error;
      throw new DocumentReadError('runtime', false, { cause: error });
    }
    return;
  }

  const prefix = await readIndexedPrefix(source, source.path, metadata.size);
  if (extension === 'gff' || extension === 'gff3') {
    const firstFeature = readGffHeader(prefix);
    const companion = await findCompanionFasta(source, canonicalPath);
    const companionSize = (await stat(await source.localPath(companion))).size;
    const reference = readFastaHeader(await readIndexedPrefix(source, companion, companionSize));
    if (firstFeature && reference && firstFeature !== reference)
      throw new DocumentReadError('missing-asset', true);
  } else if (extension === 'fa' || extension === 'fasta' || extension === 'fna') {
    readFastaHeader(prefix);
  } else if (!/^\s*LOCUS\b/u.test(prefix.text)) {
    throw new DocumentReadError('malformed');
  }

  await source.observeRevision('genome-index-runtime', () => {
    const { generation, state } = sidecarSessionAuthority.snapshot();
    if (state !== 'ready') throw new DocumentReadError('runtime');
    return String(generation);
  });
  const { outputDir } = buildIndexedGenomePaths({
    sourcePath: canonicalPath,
    workspaceRoot: source.workspaceRoot,
    sizeBytes: metadata.size,
    sourceMtimeMs: metadata.mtimeMs,
    sourceCtimeMs: metadata.ctimeMs,
  });
  await checkIndexDestination(source, dirname(outputDir));
  await checkNativeIndexer();
  return 'needs-index';
}

async function readIndexedPrefix(source: DocumentOpenSource, path: string, size: number) {
  const bytes = await source.readPrefix(path, HEADER_BYTES);
  const complete = bytes.length === size;
  let textBytes = bytes;
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const decoder = createGunzip({
      finishFlush: complete ? zlib.Z_FINISH : zlib.Z_SYNC_FLUSH,
    });
    const chunks: Buffer[] = [];
    let length = 0;
    try {
      decoder.end(bytes);
      for await (const chunk of decoder) {
        const prefix = chunk.subarray(0, HEADER_BYTES - length) as Buffer;
        chunks.push(prefix);
        length += prefix.length;
        if (length >= HEADER_BYTES) break;
      }
    } catch (error) {
      throw new DocumentReadError('malformed', false, { cause: error });
    } finally {
      decoder.destroy();
    }
    textBytes = Buffer.concat(chunks, length);
  }
  if (isBinaryContent(textBytes)) throw new DocumentReadError('malformed');
  return {
    text: textBytes.toString('utf8'),
    complete: complete && textBytes.length < HEADER_BYTES,
  };
}

function readFastaHeader({ text, complete }: { text: string; complete: boolean }) {
  const lines = text.split(/\r?\n/u);
  const first = lines.find((line) => line.trim());
  if (!first && !complete) return;
  const id = first?.startsWith('>')
    ? first
        .slice(1)
        .split(/[ \t\f\r\n]+/u)
        .find(Boolean)
    : undefined;
  if (!id) throw new DocumentReadError('malformed');
  if (lines.filter((line) => line.startsWith('>')).length > 1)
    throw new DocumentReadError('unsupported-format', true);
  if (complete && !lines.some((line) => line.trim() && !line.startsWith('>')))
    throw new DocumentReadError('malformed', true);
  return id;
}

function readGffHeader({ text, complete }: { text: string; complete: boolean }) {
  const lines = text.split(/\r?\n/u);
  if (!complete) lines.pop();
  const first = lines.find((line) => line.trim() && !line.startsWith('#'));
  if (!first) {
    if (complete) throw new DocumentReadError('malformed', text.startsWith('##gff-version'));
    return;
  }
  const columns = first.split('\t');
  const start = Number(columns[3]);
  const end = Number(columns[4]);
  if (
    columns.length < 9 ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 1 ||
    end < start
  )
    throw new DocumentReadError('malformed', text.startsWith('##gff-version'));
  return columns[0];
}

async function findCompanionFasta(source: DocumentOpenSource, path: string): Promise<string> {
  const fileStem = basename(path).replace(/\.gff3?(?:\.gz)?$/iu, '');
  for (const suffix of fastaCompanionSuffixes) {
    const candidate = join(dirname(path), `${fileStem}${suffix}`);
    try {
      await source.localPath(candidate);
      return candidate;
    } catch (error) {
      const { code } = documentReadError(error);
      if (code !== 'missing' && code !== 'missing-asset' && code !== 'unsupported-format')
        throw error;
    }
  }
  throw new DocumentReadError('missing-asset');
}

async function checkIndexDestination(source: DocumentOpenSource, directory: string): Promise<void> {
  await source.observe(directory);
  try {
    await access(directory, constants.W_OK | constants.X_OK);
  } catch (error) {
    if (documentReadError(error).code !== 'missing' || directory === source.workspaceRoot)
      throw error;
    await checkIndexDestination(source, dirname(directory));
  }
}

async function checkNativeIndexer(): Promise<void> {
  try {
    await access(
      resolveDnaIndexerHelperPath({
        appPath: app.getAppPath(),
        resourcesPath: process.resourcesPath,
        isPackaged: app.isPackaged,
        explicitPath: process.env.DNA_INDEXER_PATH,
      }),
      constants.X_OK
    );
  } catch (error) {
    throw new DocumentReadError('runtime', false, { cause: error });
  }
}

async function readPreparedSequence(manifest: IndexedGenomeManifest): Promise<void> {
  const reader = new LocalIndexedGenomeDataSource(manifest);
  try {
    const length = await reader.getChromosomeLength(manifest.chrom);
    if (!length || !(await reader.getSequence(manifest.chrom, 0, 1)))
      throw new DocumentReadError('runtime');
  } finally {
    await reader.close();
  }
}
