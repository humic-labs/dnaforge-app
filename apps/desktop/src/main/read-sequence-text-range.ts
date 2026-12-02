import type Database from 'better-sqlite3';
import { isAbsolute, relative, sep } from 'node:path';
import { isDeveloperImportSourcePath } from '../shared/developer-import-sources';
import { DocumentReadError } from '../shared/document-read-failure';
import {
  isSequenceTextRangeSource,
  MAX_SEQUENCE_TEXT_RANGE_BYTES,
  type SequenceTextRangeRequest,
  type SequenceTextRangeResult,
} from '../shared/sequence-text-range';
import { createDocumentOpenSource, documentOpenPath } from './document-open-source';
import { createRegisteredProjectAuthority } from './registered-project-authority';
import { developerImportSourceRootsInDb } from './registry-source-eligibility';

type SourceRevisionInput = Pick<
  SequenceTextRangeRequest,
  'path' | 'workspaceRoot' | 'expectedSize' | 'revision'
>;

function assertInsideProject(workspaceRoot: string, path: string): void {
  const pathWithinProject = relative(workspaceRoot, path);
  if (
    !pathWithinProject ||
    pathWithinProject === '..' ||
    pathWithinProject.startsWith(`..${sep}`) ||
    isAbsolute(pathWithinProject)
  )
    throw new DocumentReadError('permission');
}

function assertExpectedSize(expectedSize: number): void {
  if (!Number.isSafeInteger(expectedSize) || expectedSize < 1)
    throw new RangeError('Invalid sequence text source size.');
}

async function readSource<T>(
  db: Database.Database,
  input: SourceRevisionInput,
  read: (source: ReturnType<typeof createDocumentOpenSource>) => Promise<T>
): Promise<{ value: T; revision: string }> {
  const { path, workspaceRoot, expectedSize, revision: expectedRevision } = input;
  if (
    typeof workspaceRoot !== 'string' ||
    !isAbsolute(workspaceRoot) ||
    workspaceRoot.includes('\0') ||
    typeof path !== 'string' ||
    !isAbsolute(path) ||
    path.includes('\0')
  )
    throw new DocumentReadError('permission');
  assertInsideProject(workspaceRoot, path);

  const authority = createRegisteredProjectAuthority({ db: () => db });
  const project = authority.resolve(workspaceRoot);
  const canonicalRoot = await documentOpenPath(workspaceRoot);
  const isDeveloperSource = () =>
    isDeveloperImportSourcePath(canonicalRoot, developerImportSourceRootsInDb(db));
  if (project ? canonicalRoot !== project.path : !isDeveloperSource())
    throw new DocumentReadError('project');
  const assertProjectCurrent = () => {
    const current = project ? authority.resolve(project.projectId) : null;
    if (
      project ? current?.id !== project.id || current.path !== canonicalRoot : !isDeveloperSource()
    )
      throw new DocumentReadError('project');
  };

  const source = createDocumentOpenSource(db, workspaceRoot, path, canonicalRoot);
  const file = await source.observeFile(path);
  assertInsideProject(canonicalRoot, file.canonical);
  if (!file.stat) throw new DocumentReadError('missing');
  if (file.stat.size !== BigInt(expectedSize)) throw new DocumentReadError('changed');
  if (
    !file.stat.isFile() ||
    !isSequenceTextRangeSource(path, expectedSize) ||
    !isSequenceTextRangeSource(file.canonical, expectedSize)
  )
    throw new DocumentReadError('unsupported-format');
  if (expectedRevision !== undefined && (await source.verifyCurrent()) !== expectedRevision)
    throw new DocumentReadError('changed');

  const value = await read(source);
  const revision = await source.verifyCurrent();
  assertProjectCurrent();
  return { value, revision };
}

export async function readSequenceTextRange(
  db: Database.Database,
  input: SequenceTextRangeRequest
): Promise<SequenceTextRangeResult> {
  const { path, offset, length, expectedSize } = input;
  assertExpectedSize(expectedSize);
  if (
    !Number.isSafeInteger(offset) ||
    offset < 0 ||
    !Number.isSafeInteger(length) ||
    length < 1 ||
    length > MAX_SEQUENCE_TEXT_RANGE_BYTES ||
    length > expectedSize - offset
  )
    throw new RangeError('Invalid sequence text read range.');

  const { value, revision } = await readSource(db, input, (source) =>
    source.readRange(path, offset, length)
  );
  return { bytes: new Uint8Array(value.buffer, value.byteOffset, value.byteLength), revision };
}

export async function readSequenceTextSourceRevision(
  db: Database.Database,
  input: SourceRevisionInput
): Promise<string> {
  assertExpectedSize(input.expectedSize);
  const { revision } = await readSource(db, input, (source) => source.checkReadable(input.path));
  return revision;
}
