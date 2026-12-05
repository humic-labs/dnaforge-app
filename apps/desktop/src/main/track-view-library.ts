import { isDeepStrictEqual } from 'node:util';
import {
  assertSequenceReferenceLength,
  TrackViewReferenceFiles,
} from './track-view-reference-files';
import type { TrackViewFileProof } from '../shared/track-view-reference';
import { TRACK_VIEW_SCHEMA_V5 } from '../shared/track-view';
import { readLastRetainedFile } from './saved-file-sources';
import { workspaceScopeKey } from '../shared/workspace-scoped-identity';
import {
  checkedDocument,
  convertedDirectory,
  resolveTrackViewFile,
  versionPath,
} from './track-view-file';
import type { ComparisonSourceCommands } from './comparison-source-commands';
import { createHash, randomUUID } from 'node:crypto';
import { reconcileTrackView } from './reconcile-track-view';
import type Database from 'better-sqlite3';
import { publishTypedSavedText } from './saved-file-publication';
import { mkdir, readdir, readFile, lstat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve, relative } from 'node:path';
import {
  canonicalWorkspacePath,
  WorkspaceFilePreconditionError,
  writeWorkspaceTextFileAtomicInMain,
} from './primer-artifact-files';
import { isPathInsideBoundary } from '@waypoint/scientific-artifacts/shared/path-boundary';
import {
  TRACK_VIEW_SUFFIX,
  getSavedTrackViewState,
  bindTrackViewDocument,
  withSavedTrackViewState,
  parseTrackViewDocument,
  serializeTrackViewDocument,
  trackViewIdSchema,
  validateTrackViewDocument,
  type SavedTrackView,
  type TrackViewDocument,
  type SaveTrackViewRequest,
  type TrackViewList,
  type SessionViewReceipt,
} from '../shared/track-view';

type RecordedViewFile = {
  id: string;
  path: string;
  workspaceRoot: string | null;
  workspaceId: number | null;
  repoUuid: string | null;
};
class AmbiguousTrackViewIdentityError extends Error {}

export class TrackViewLibrary {
  private readonly saves = new Map<string, Promise<void>>();
  constructor(
    private readonly root: string,
    private readonly store?: {
      db(): Database.Database;
      blobRoot?: string;
      comparisons?: Pick<ComparisonSourceCommands, 'retain'>;
      contacts?: Pick<ComparisonSourceCommands, 'retain'>;
    }
  ) {}

  private isLibraryPath(path: string): boolean {
    return isAbsolute(path) && isPathInsideBoundary(resolve(path), resolve(this.root));
  }

  private path(id: string): string {
    return join(this.root, `${trackViewIdSchema.parse(id)}${TRACK_VIEW_SUFFIX}`);
  }

  private locationPath(id: string): string {
    return join(this.root, `${trackViewIdSchema.parse(id)}.location.json`);
  }

  private recordedFiles(id?: string): RecordedViewFile[] {
    if (!this.store) return [];
    return this.store
      .db()
      .prepare(
        `
      SELECT DISTINCT entity_id AS id, source_path AS path, w.path AS workspaceRoot,r.workspace_id AS workspaceId,w.repo_uuid AS repoUuid
      FROM retained_file_source_revisions AS r LEFT JOIN workspaces AS w ON w.id = r.workspace_id
      WHERE r.status='committed' AND r.entity_id LIKE 'track-view-%' AND r.source_path LIKE ?
        AND (r.workspace_id IS NULL OR (w.id IS NOT NULL AND w.archived_at IS NULL AND w.trashed_at IS NULL))
        AND (? IS NULL OR r.entity_id = ?)
      UNION
      SELECT f.entity_id, CASE WHEN f.relative_path IS NOT NULL THEN RTRIM(w.path,'/') || '/' || f.relative_path ELSE f.path END, w.path,w.id,w.repo_uuid FROM catalog_entity_files AS f
      JOIN workspaces AS w ON w.id = f.workspace_id
      WHERE f.file_kind='dnaforge-track-view' AND f.status IN ('current','missing','historical')
        AND w.archived_at IS NULL AND w.trashed_at IS NULL AND (? IS NULL OR f.entity_id = ?)
    `
      )
      .all(
        '%' + TRACK_VIEW_SUFFIX,
        id ?? null,
        id ?? null,
        id ?? null,
        id ?? null
      ) as RecordedViewFile[];
  }

  private async location(
    id: string,
    knownFiles?: RecordedViewFile[],
    scope?: { workspaceRoot: string | null }
  ): Promise<{ path: string; workspaceRoot?: string }> {
    let previous: { path: string; workspaceRoot: string } | undefined;
    try {
      const value: unknown = JSON.parse(await readFile(this.locationPath(id), 'utf8'));
      if (
        !value ||
        typeof value !== 'object' ||
        !('path' in value) ||
        typeof value.path !== 'string' ||
        !isAbsolute(value.path) ||
        !value.path.endsWith(TRACK_VIEW_SUFFIX) ||
        !('workspaceRoot' in value) ||
        typeof value.workspaceRoot !== 'string' ||
        !isAbsolute(value.workspaceRoot)
      ) {
        throw new Error('Invalid saved view location.');
      }
      previous = { path: value.path, workspaceRoot: value.workspaceRoot };
      if (
        scope &&
        previous.workspaceRoot !== scope.workspaceRoot &&
        !this.isLibraryPath(previous.path) &&
        !knownFiles?.some(
          (row) => row.workspaceRoot === scope.workspaceRoot || row.workspaceRoot === null
        )
      )
        return previous;
      await lstat(previous.path);
      return previous;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const unique = new Map<string, string>();
      const files = knownFiles ? [...knownFiles] : this.recordedFiles(id);
      if (
        previous &&
        isPathInsideBoundary(resolve(previous.path), resolve(previous.workspaceRoot))
      ) {
        const relativePath = relative(previous.workspaceRoot, previous.path);
        for (const file of files.filter(
          (row) => row.workspaceRoot && row.path === previous!.path
        )) {
          files.push({ ...file, path: join(file.workspaceRoot!, relativePath) });
        }
      }
      for (const row of files) {
        const root = row.workspaceRoot ?? this.root;
        if (!isPathInsideBoundary(resolve(row.path), resolve(root))) continue;
        try {
          await canonicalWorkspacePath({ workspaceRoot: root, path: row.path });
          const record = await checkedDocument(row.path);
          if (record.document.id !== id) continue;
          const path = record.document.legacyOrigin
            ? join(dirname(dirname(row.path)), record.document.legacyOrigin.filename)
            : row.path;
          if (record.document.legacyOrigin) await lstat(path);
          unique.set(path, root);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      }
      if (unique.size > 1)
        throw new AmbiguousTrackViewIdentityError(
          'Several current files share this Track View identity.'
        );
      const [record] = unique;
      return record
        ? { path: record[0], workspaceRoot: record[1] }
        : (previous ?? { path: this.path(id) });
    }
  }

  private async remember(
    id: string,
    location: { path: string; workspaceRoot: string }
  ): Promise<void> {
    await mkdir(this.root, { recursive: true });
    const path = this.locationPath(id);
    const content = JSON.stringify(location) + '\n';
    let previous: string | null = null;
    try {
      previous = await readFile(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (previous === content) return;
    await writeWorkspaceTextFileAtomicInMain({
      workspaceRoot: this.root,
      path,
      content,
      artifactNoun: 'view location',
      mode: previous === null ? 'create' : 'replace',
      ...(previous === null
        ? {}
        : { expectedContentHash: createHash('sha256').update(previous).digest('hex') }),
    });
  }

  private async movedRevision(
    originalPath: string,
    current: Awaited<ReturnType<typeof checkedDocument>>,
    records = this.recordedFiles(current.document.id)
  ): Promise<SavedTrackView | null> {
    const stages = records.filter(
      (row) =>
        basename(dirname(row.path)) === convertedDirectory &&
        isPathInsideBoundary(resolve(originalPath), resolve(row.workspaceRoot ?? this.root))
    );
    if (!stages.length) return null;
    const local = versionPath(originalPath);
    if (stages.some((row) => resolve(row.path) === resolve(local))) {
      try {
        await lstat(local);
        return null;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      throw new Error(
        'The upgraded Track View file is missing. Restore its saved revision before opening the original.'
      );
    }
    let found: SavedTrackView | null = null;
    for (const row of stages) {
      const workspaceRoot = row.workspaceRoot ?? this.root;
      if (!isPathInsideBoundary(resolve(row.path), resolve(workspaceRoot))) continue;
      let stage: Awaited<ReturnType<typeof checkedDocument>>;
      try {
        await canonicalWorkspacePath({ workspaceRoot, path: row.path });
        stage = await checkedDocument(row.path);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue;
        throw error;
      }
      const origin = stage.document.legacyOrigin;
      if (!origin || stage.document.id !== current.document.id) continue;
      const old = join(dirname(dirname(row.path)), origin.filename);
      if (resolve(versionPath(old)) !== resolve(row.path))
        throw new Error('Invalid converted Track View lineage.');
      if (origin.sha256 !== current.revision)
        throw new Error(
          'The moved legacy Track View differs from its retained original. Both files are preserved.'
        );
      try {
        await lstat(old);
        throw new AmbiguousTrackViewIdentityError(
          'An original Track View with this identity is still present in the project.'
        );
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      const revision = createHash('sha256')
        .update(JSON.stringify([current.revision, stage.revision]))
        .digest('hex');
      if (found && found.revision !== revision)
        throw new AmbiguousTrackViewIdentityError(
          'Several edited Track Views match the moved original. Restore the intended file.'
        );
      const { legacyOrigin: _origin, ...document } = stage.document;
      found = {
        path: originalPath,
        legacyPath: originalPath,
        document,
        revision,
        ...(!this.isLibraryPath(originalPath) && { workspaceRoot }),
      };
    }
    return found;
  }

  private async bind(
    document: TrackViewDocument,
    workspaceRoot?: string,
    proof?: TrackViewFileProof,
    publish = false
  ) {
    const existing = document.referenceBinding;
    const ref = document.sequenceView?.reference ?? document.fileIndexedView?.reference;
    if (ref) {
      const db = this.store?.db() ?? (await import('./ipc/database')).getDb();
      const files = new TrackViewReferenceFiles(
        db,
        join(dirname(this.root), 'track-view-reference-files'),
        this.store?.blobRoot,
        this.root
      );
      const projectRoot =
        workspaceRoot && !this.isLibraryPath(workspaceRoot) ? workspaceRoot : undefined;
      const session = document.sequenceView?.alignment?.sessionId;
      const fromHistory = async () => {
        if (proof && 'sessionId' in proof && proof.sessionId !== session)
          throw Error('The reference proof belongs to another alignment.');
        const historical = await files.historical(projectRoot, ref, session);
        if (proof && historical.sha256 !== proof.sha256)
          throw Error('The recorded alignment uses a different reference revision.');
        return historical;
      };
      const binding =
        existing?.kind === 'project-file'
          ? existing
          : proof && 'sourcePath' in proof
            ? await files.capture(projectRoot, ref, proof).catch((error) => {
                if (!session) throw error;
                return fromHistory();
              })
            : await fromHistory();
      const resolvedReference = await files.resolve(projectRoot, binding, publish);
      if (document.sequenceView) {
        await assertSequenceReferenceLength(resolvedReference, document.reference.chromosomes);
      } else {
        const { readPinnedIndexedCoordinates } = await import('./ipc/indexed-genome-session-prep');
        const axis = await readPinnedIndexedCoordinates(resolvedReference, {
          prepareIfMissing: true,
        });
        const [expected] = document.reference.chromosomes;
        if (
          !axis ||
          document.reference.chromosomes.length !== 1 ||
          axis.chrom !== expected.chrom ||
          axis.length !== expected.length
        )
          throw Error('The saved coordinates do not match the retained file index.');
      }
      return { binding, resolvedReference };
    }
    const prepared = await (
      await import('./features/reference-assets')
    ).bindPreparedTrackViewReference(
      document.reference,
      existing?.kind === 'prepared-assembly' ? existing : undefined
    );
    if (
      prepared.entry.members.length !== document.reference.chromosomes.length ||
      prepared.entry.members.some(
        (member, index) =>
          member.chrom !== document.reference.chromosomes[index].chrom ||
          member.lengthBp !== document.reference.chromosomes[index].length
      )
    )
      throw Error('The reference chromosome order or lengths do not match this view.');
    return {
      binding: prepared.binding,
      resolvedReference: { kind: 'prepared-assembly' as const, entry: prepared.entry },
    };
  }

  async read(id: string): Promise<SavedTrackView> {
    const saved = await this.readFile(id);
    try {
      const { resolvedReference } = await this.bind(saved.document, saved.workspaceRoot);
      return { ...saved, resolvedReference };
    } catch (error) {
      return {
        ...saved,
        referenceProblem:
          error instanceof Error ? error.message : 'The pinned reference is unavailable.',
      };
    }
  }

  private async readFile(
    id: string,
    listed?: {
      location?: { path: string; workspaceRoot?: string };
      document?: Awaited<ReturnType<typeof checkedDocument>>;
      records?: RecordedViewFile[];
    }
  ): Promise<SavedTrackView> {
    const byPath = isAbsolute(id);
    let location =
      listed?.location ??
      (byPath ? { path: id, workspaceRoot: dirname(id) } : await this.location(id));
    const { path } = location;
    if (!path.endsWith(TRACK_VIEW_SUFFIX)) throw new Error('Invalid Track view file.');
    const inLibrary = this.isLibraryPath(path);
    if (inLibrary) await canonicalWorkspacePath({ workspaceRoot: this.root, path });
    const original = listed?.document ?? (await checkedDocument(path));
    const { document } = original;
    if (!byPath && document.id !== id)
      throw new Error('Track view file identity does not match its library entry.');
    const legacyPath = document.legacyOrigin
      ? join(dirname(dirname(path)), document.legacyOrigin.filename)
      : path;
    if (byPath) {
      const known = await this.location(document.id, listed?.records).catch((error) => {
        if (error instanceof AmbiguousTrackViewIdentityError) throw error;
        return undefined;
      });
      if (known?.path === legacyPath && known.workspaceRoot) location = known;
      else if (known?.workspaceRoot && known.path !== legacyPath) {
        const stillExists = await lstat(known.path).then(
          () => true,
          (error) => {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            return false;
          }
        );
        if (stillExists)
          throw new Error(
            'Another saved Track View has the same identity. Open its original location or save a copy with a new identity.'
          );
      } else location = { path: legacyPath, workspaceRoot: dirname(legacyPath) };
    }
    if (byPath && !inLibrary && this.store && location.workspaceRoot === dirname(legacyPath)) {
      const projects = this.store
        .db()
        .prepare(
          'SELECT path FROM workspaces WHERE archived_at IS NULL AND trashed_at IS NULL ORDER BY length(path) DESC'
        )
        .all() as Array<{ path: string }>;
      const owner = projects.find((project) =>
        isPathInsideBoundary(resolve(legacyPath), resolve(project.path))
      );
      if (owner) location = { path: legacyPath, workspaceRoot: owner.path };
    }
    if (!inLibrary && location.workspaceRoot)
      await canonicalWorkspacePath({ workspaceRoot: location.workspaceRoot, path });
    const active = await resolveTrackViewFile(path, original);
    if (!active.legacyPath && original.document.schema !== TRACK_VIEW_SCHEMA_V5) {
      const moved = await this.movedRevision(path, original, listed?.records);
      if (moved) {
        if (byPath)
          await this.remember(document.id, {
            path,
            workspaceRoot: moved.workspaceRoot ?? this.root,
          });
        return moved;
      }
    }
    if (active.legacyPath)
      return {
        ...active,
        ...(!inLibrary && { workspaceRoot: location.workspaceRoot ?? dirname(active.legacyPath) }),
      };
    let warning: string | undefined;
    if (byPath) {
      try {
        await this.remember(document.id, {
          path,
          workspaceRoot: location.workspaceRoot ?? dirname(path),
        });
      } catch {
        warning = `The view file at ${path} is available, but its reference sidebar entry could not be updated.`;
      }
    }
    return {
      document,
      path,
      ...(!inLibrary && location.workspaceRoot ? { workspaceRoot: location.workspaceRoot } : {}),
      revision: original.revision,
      ...(warning ? { warning } : {}),
    };
  }

  private async missingSessionReceipts(
    files: RecordedViewFile[],
    id: string
  ): Promise<SessionViewReceipt[]> {
    if (!this.store) return [];
    const receipts: SessionViewReceipt[] = [];
    const owners = new Map(
      files.filter((file) => file.id === id).map((file) => [file.workspaceId, file])
    );
    for (const file of owners.values()) {
      const bytes = await readLastRetainedFile(this.store.db(), {
        workspaceId: file.workspaceId,
        entityId: id,
        maxBytes: 4 * 1024 * 1024,
        blobRoot: this.store.blobRoot,
      });
      const document = bytes ? parseTrackViewDocument(bytes.toString('utf8')) : undefined;
      const entry =
        document?.id === id && document.sequenceView?.alignment
          ? {
              referenceId: document.reference.assemblyId,
              sessionId: document.sequenceView.alignment.sessionId,
            }
          : null;
      const catalogRow = entry
        ? null
        : (this.store
            .db()
            .prepare(
              "SELECT metadata FROM catalog_entities WHERE id=? AND workspace_id IS ? AND type='track-view'"
            )
            .get(id, file.workspaceId) as { metadata: string | null } | undefined);
      const catalog = catalogRow?.metadata ? JSON.parse(catalogRow.metadata) : null;
      const identity =
        entry ??
        (typeof catalog?.referenceId === 'string' && typeof catalog?.sessionId === 'string'
          ? { referenceId: catalog.referenceId, sessionId: catalog.sessionId }
          : null);
      if (identity)
        receipts.push({
          projectScope: workspaceScopeKey(file.repoUuid, file.workspaceId) ?? 'personal',
          ...identity,
          viewId: id,
        });
    }
    return receipts;
  }

  async list(scope?: { workspaceRoot: string | null }): Promise<TrackViewList> {
    await mkdir(this.root, { recursive: true });
    const result: TrackViewList = { views: [], errors: [] };
    const names = (await readdir(this.root)).sort();
    const ids = new Map<string, string>();
    const personal = new Map<string, Awaited<ReturnType<typeof checkedDocument>>>();
    const duplicate = new Set<string>();
    for (const name of names) {
      if (name.endsWith(TRACK_VIEW_SUFFIX)) {
        try {
          const checked = await checkedDocument(join(this.root, name));
          const { document } = checked;
          personal.set(name, checked);
          const prior = ids.get(document.id);
          if (prior?.endsWith(TRACK_VIEW_SUFFIX)) {
            duplicate.add(document.id);
            result.errors.push({
              name,
              message: 'Both ' + prior + ' and ' + name + ' claim the same Track View identity.',
            });
          } else ids.set(document.id, name);
        } catch (error) {
          result.errors.push({
            name,
            message: error instanceof Error ? error.message : String(error),
          });
        }
      } else if (name.endsWith('.location.json')) {
        const id = name.slice(0, -'.location.json'.length);
        if (!ids.has(id)) ids.set(id, name);
      }
    }
    const files = this.recordedFiles();
    const byId = new Map<string, RecordedViewFile[]>();
    for (const row of files) {
      const records = byId.get(row.id);
      if (records) records.push(row);
      else byId.set(row.id, [row]);
      if (!ids.has(row.id) && basename(dirname(row.path)) !== convertedDirectory)
        ids.set(row.id, row.id);
    }
    for (const [id, name] of ids) {
      const records = byId.get(id) ?? [];
      try {
        if (duplicate.has(id))
          throw new AmbiguousTrackViewIdentityError('This Track View has conflicting files.');
        const captured = personal.get(name);
        if (
          scope &&
          !captured &&
          !name.endsWith('.location.json') &&
          records.length &&
          records.every(
            (row) => row.workspaceRoot !== null && row.workspaceRoot !== scope.workspaceRoot
          )
        )
          continue;
        const location = captured ? undefined : await this.location(id, records, scope);
        if (
          scope &&
          location &&
          !this.isLibraryPath(location.path) &&
          location.workspaceRoot !== scope.workspaceRoot
        )
          continue;
        const view = await this.readFile(captured ? join(this.root, name) : id, {
          document: captured,
          location,
          records,
        });
        if (!scope || !view.workspaceRoot || view.workspaceRoot === scope.workspaceRoot)
          result.views.push(view);
      } catch (error) {
        try {
          const receipts = await this.missingSessionReceipts(
            scope
              ? records.filter(
                  (row) => row.workspaceRoot === scope.workspaceRoot || row.workspaceRoot === null
                )
              : records,
            id
          );
          if (receipts.length) (result.retainedSessions ??= []).push(...receipts);
        } catch (reason) {
          result.errors.push({
            name,
            message:
              'Cannot verify historical Track View: ' +
              (reason instanceof Error ? reason.message : String(reason)),
          });
        }
        result.errors.push({
          name,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
    result.views.sort((a, b) => b.document.updatedAt.localeCompare(a.document.updatedAt));
    return result;
  }

  private async saveRecoveredCopy(
    draft: TrackViewDocument,
    expectedRevision: string,
    destination: { workspaceRoot: string; path: string }
  ): Promise<SavedTrackView> {
    const { creationRequest: _request, legacyOrigin: _origin, updatedAt, ...fields } = draft;
    const digest = createHash('sha256')
      .update(expectedRevision)
      .update(JSON.stringify(fields))
      .digest('hex');
    const write = async (suffix: string) => {
      const id = `track-view-${suffix}`;
      const recoveryDir = draft.legacyOrigin
        ? dirname(dirname(destination.path))
        : dirname(destination.path);
      const path = join(recoveryDir, `${id}${TRACK_VIEW_SUFFIX}`);
      const document = {
        ...fields,
        id,
        name: `${draft.name.slice(0, 183)} (recovered copy)`,
        createdAt: updatedAt,
        updatedAt,
      };
      try {
        return await this.save({
          document,
          expectedRevision: null,
          destination: { ...destination, path },
        });
      } catch (error) {
        if (
          !(error instanceof Error) ||
          error.message !== 'A track view artifact already exists at that location.'
        )
          throw error;
        const existing = await this.read(path);
        const sameEdit =
          serializeTrackViewDocument({ ...existing.document, createdAt: updatedAt, updatedAt }) ===
          serializeTrackViewDocument(document);
        return sameEdit ? existing : null;
      }
    };
    const saved = (await write(digest)) ?? (await write(randomUUID()));
    if (!saved) throw new Error('A recovered Track view already exists at the copy destination.');
    return { ...saved, reconciliation: 'saved-copy' };
  }

  async save(request: SaveTrackViewRequest): Promise<SavedTrackView> {
    const draft = request.document;
    const id = trackViewIdSchema.parse(
      draft && typeof draft === 'object' && 'id' in draft ? draft.id : null
    );
    const prior = this.saves.get(id) ?? Promise.resolve();
    const result = prior.then(() => this.saveInternal(request));
    const settled = result.then(
      () => undefined,
      () => undefined
    );
    this.saves.set(id, settled);
    try {
      return await result;
    } finally {
      if (this.saves.get(id) === settled) this.saves.delete(id);
    }
  }

  private async saveInternal(request: SaveTrackViewRequest): Promise<SavedTrackView> {
    const draft = validateTrackViewDocument(request.document);
    const location = request.destination ?? (await this.location(draft.id));
    const bound = await this.bind(draft, location.workspaceRoot, request.referenceProof, true);
    const reference =
      !draft.reference.sequenceIdentity && bound.resolvedReference.kind === 'prepared-assembly'
        ? { ...draft.reference, ...bound.resolvedReference.entry.referenceIdentity }
        : draft.reference;
    const document = bindTrackViewDocument({ ...draft, reference }, bound.binding);
    const content = serializeTrackViewDocument(document);
    const path =
      !request.destination && document.legacyOrigin ? versionPath(location.path) : location.path;
    if (request.expectedRevision === null && request.destination && !document.legacyOrigin) {
      const known = await this.location(document.id).catch((error) => {
        if (error instanceof AmbiguousTrackViewIdentityError) throw error;
        return undefined;
      });
      if (known && resolve(known.path) !== resolve(path)) {
        const exists = await lstat(known.path).then(
          () => true,
          (error) => {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            return false;
          }
        );
        if (exists)
          throw new AmbiguousTrackViewIdentityError(
            'Another file already owns this Track View identity.'
          );
      }
    }
    if (document.legacyOrigin) {
      const legacyPath = join(dirname(dirname(path)), document.legacyOrigin.filename);
      if (versionPath(legacyPath) !== resolve(path))
        throw new Error('Invalid converted Track View destination.');
      await canonicalWorkspacePath({
        workspaceRoot: location.workspaceRoot ?? this.root,
        path: legacyPath,
      });
      const original = await checkedDocument(legacyPath);
      if (
        original.document.id !== document.id ||
        original.revision !== document.legacyOrigin.sha256
      )
        throw new Error(
          'The legacy Track View changed after conversion. Both versions are preserved.'
        );
    }
    const inLibrary = this.isLibraryPath(path);
    if (!path.endsWith(TRACK_VIEW_SUFFIX)) throw new Error('Choose a Track view file destination.');
    if (request.expectedRevision !== null) {
      const current = await checkedDocument(path);
      const originalBinding =
        current.document.referenceBinding ??
        (await this.bind(current.document, location.workspaceRoot)).binding;
      if (!isDeepStrictEqual(originalBinding, document.referenceBinding))
        throw Error('Create a new view to use a different reference revision.');
      if (current.document.id !== document.id)
        throw new Error('This file belongs to another Track view.');
      if (current.document.schema !== TRACK_VIEW_SCHEMA_V5 && !current.document.legacyOrigin) {
        if (current.revision !== request.expectedRevision) {
          const recovered = await this.movedRevision(path, current);
          if (recovered?.revision !== request.expectedRevision)
            throw new Error('The legacy Track View changed before conversion.');
        }
        const upgraded = versionPath(path);
        await canonicalWorkspacePath({
          workspaceRoot: location.workspaceRoot ?? this.root,
          path: upgraded,
          allowMissing: true,
        });
        const next = {
          ...document,
          legacyOrigin: { filename: basename(path), sha256: current.revision },
        };
        try {
          await this.saveInternal({
            document: next,
            expectedRevision: null,
            destination: { workspaceRoot: location.workspaceRoot ?? this.root, path: upgraded },
          });
        } catch (error) {
          if (
            !(error instanceof WorkspaceFilePreconditionError) &&
            !(
              error instanceof Error &&
              error.message === 'A track view artifact already exists at that location.'
            )
          )
            throw error;
          const active = await this.read(path);
          if (serializeTrackViewDocument(active.document) !== serializeTrackViewDocument(next)) {
            if (!draft.referenceBinding && !request.baseDocument)
              throw Error('This Track View has been upgraded. Reopen it before editing.');
            const destination = {
              workspaceRoot: location.workspaceRoot ?? this.root,
              path: upgraded,
            };
            if (request.baseDocument && !current.document.sequenceView?.alignment) {
              const baseline = {
                ...withSavedTrackViewState(
                  current.document,
                  getSavedTrackViewState(current.document)
                ),
                legacyOrigin: next.legacyOrigin,
              };
              const merged = reconcileTrackView(baseline, next, active.document);
              if (merged) {
                try {
                  const saved = await this.saveInternal({
                    document: merged,
                    expectedRevision: active.revision,
                    destination,
                  });
                  return { ...saved, reconciliation: 'merged' };
                } catch (retryError) {
                  if (!(retryError instanceof WorkspaceFilePreconditionError)) throw retryError;
                }
              }
            }
            return this.saveRecoveredCopy(next, current.revision, destination);
          }
        }
        return this.read(path);
      }
      if (current.document.legacyOrigin) {
        const origin = current.document.legacyOrigin;
        if (
          origin.filename !== document.legacyOrigin?.filename ||
          origin.sha256 !== document.legacyOrigin.sha256
        )
          throw new Error('The Track View migration source cannot be changed.');
        await this.read(path);
      } else if (current.document.schema !== TRACK_VIEW_SCHEMA_V5) {
        if (await this.movedRevision(path, current))
          throw new Error('This Track View has been upgraded. Reopen it before editing.');
        try {
          await lstat(versionPath(path));
          throw new Error('This Track View has been upgraded. Reopen it before editing.');
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
      }
    }
    if (request.expectedRevision !== null && !/^[a-f0-9]{64}$/u.test(request.expectedRevision)) {
      throw new Error('Invalid saved Track view revision.');
    }
    await mkdir(this.root, { recursive: true });
    let result: Awaited<ReturnType<typeof writeWorkspaceTextFileAtomicInMain>>;
    try {
      const db = this.store?.db() ?? (await import('./ipc/database')).getDb();
      const projection = document.comparisonProjection ?? document.contactProjection;
      if (projection) {
        const owner = document.comparisonProjection
          ? this.store?.comparisons
          : this.store?.contacts;
        if (!owner) throw new Error('The saved projection source requires its admitted project.');
        await owner.retain(
          db,
          { project: projection.project, source: projection.source },
          this.store?.blobRoot
        );
      }
      result = await publishTypedSavedText(
        db,
        {
          workspaceRoot: inLibrary ? undefined : location.workspaceRoot,
          entityId: document.id,
          path,
          content,
          expectedSha256: request.expectedRevision,
          blobRoot: this.store?.blobRoot,
        },
        (mark) =>
          writeWorkspaceTextFileAtomicInMain(
            {
              workspaceRoot: location.workspaceRoot ?? this.root,
              path,
              content,
              artifactNoun: 'track view',
              mode: request.expectedRevision === null ? 'create' : 'replace',
              ...(request.expectedRevision === null
                ? {}
                : { expectedContentHash: request.expectedRevision }),
            },
            { durable: true, beforePublish: mark }
          )
      );
    } catch (error) {
      if (
        !(error instanceof WorkspaceFilePreconditionError) ||
        !request.baseDocument ||
        !request.expectedRevision
      )
        throw error;
      const current = await this.read(path);
      if (
        current.document.referenceBinding &&
        !isDeepStrictEqual(current.document.referenceBinding, document.referenceBinding)
      )
        throw Error('Create a new view to use a different reference revision.');
      if (current.document.id !== document.id)
        throw new Error('This file belongs to another Track view.');
      const destination = { path, workspaceRoot: location.workspaceRoot ?? this.root };
      const baseline = validateTrackViewDocument(request.baseDocument);
      const capturedDigest = createHash('sha256')
        .update(`${JSON.stringify(request.baseDocument, null, 2)}\n`)
        .digest('hex');
      const merged =
        capturedDigest === request.expectedRevision
          ? reconcileTrackView(baseline, document, current.document)
          : null;
      if (merged) {
        try {
          const saved = await this.saveInternal({
            document: merged,
            expectedRevision: current.revision,
            destination,
          });
          return { ...saved, reconciliation: 'merged' };
        } catch (retryError) {
          if (!(retryError instanceof WorkspaceFilePreconditionError)) throw retryError;
        }
      }
      return this.saveRecoveredCopy(document, request.expectedRevision, destination);
    }
    let warning = result.cleanupWarning;
    if (location.workspaceRoot && !document.legacyOrigin) {
      try {
        await this.remember(document.id, { path, workspaceRoot: location.workspaceRoot });
      } catch {
        warning = `The view file was saved at ${path}, but its reference sidebar entry could not be updated.`;
      }
    }
    return {
      document,
      path,
      ...(!inLibrary && location.workspaceRoot ? { workspaceRoot: location.workspaceRoot } : {}),
      ...(document.legacyOrigin && {
        legacyPath: join(dirname(dirname(path)), document.legacyOrigin.filename),
      }),
      resolvedReference: bound.resolvedReference,
      revision: result.contentHash,
      ...(warning ? { warning } : {}),
    };
  }
}
