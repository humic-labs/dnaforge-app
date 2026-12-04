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
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import {
  canonicalWorkspacePath,
  WorkspaceFilePreconditionError,
  writeWorkspaceTextFileAtomicInMain,
} from './primer-artifact-files';
import { isPathInsideBoundary } from '@waypoint/scientific-artifacts/shared/path-boundary';
import {
  TRACK_VIEW_SUFFIX,
  TRACK_VIEW_SCHEMA_V4,
  getSavedTrackViewState,
  withSavedTrackViewState,
  parseTrackViewDocument,
  serializeTrackViewDocument,
  trackViewIdSchema,
  validateTrackViewDocument,
  type SavedTrackView,
  type TrackViewDocument,
  type SaveTrackViewRequest,
  type TrackViewList,
} from '../shared/track-view';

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

  private recordedFiles(
    id?: string
  ): Array<{ id: string; path: string; workspaceRoot: string | null }> {
    if (!this.store) return [];
    return this.store
      .db()
      .prepare(
        `
      SELECT DISTINCT entity_id AS id, source_path AS path, w.path AS workspaceRoot
      FROM retained_file_source_revisions AS r LEFT JOIN workspaces AS w ON w.id = r.workspace_id
      WHERE r.status='committed' AND r.entity_id LIKE 'track-view-%' AND r.source_path LIKE ?
        AND (r.workspace_id IS NULL OR (w.id IS NOT NULL AND w.archived_at IS NULL AND w.trashed_at IS NULL))
        AND (? IS NULL OR r.entity_id = ?)
      UNION
      SELECT f.entity_id, f.path, w.path FROM catalog_entity_files AS f
      JOIN workspaces AS w ON w.id = f.workspace_id
      WHERE f.file_kind='dnaforge-track-view' AND f.status='current'
        AND w.archived_at IS NULL AND w.trashed_at IS NULL AND (? IS NULL OR f.entity_id = ?)
    `
      )
      .all('%' + TRACK_VIEW_SUFFIX, id ?? null, id ?? null, id ?? null, id ?? null) as Array<{
      id: string;
      path: string;
      workspaceRoot: string | null;
    }>;
  }

  private async location(id: string): Promise<{ path: string; workspaceRoot?: string }> {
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
      return { path: value.path, workspaceRoot: value.workspaceRoot };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const unique = new Map<string, string>();
      for (const row of this.recordedFiles(id)) {
        const root = row.workspaceRoot ?? this.root;
        if (!isPathInsideBoundary(resolve(row.path), resolve(root))) continue;
        try {
          await canonicalWorkspacePath({ workspaceRoot: root, path: row.path });
          const record = await checkedDocument(row.path);
          if (record.document.id !== id) continue;
          const path = record.document.legacyOrigin
            ? join(dirname(dirname(row.path)), record.document.legacyOrigin.filename)
            : row.path;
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
      return record ? { path: record[0], workspaceRoot: record[1] } : { path: this.path(id) };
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

  async read(id: string): Promise<SavedTrackView> {
    const byPath = isAbsolute(id);
    let location = byPath ? { path: id, workspaceRoot: dirname(id) } : await this.location(id);
    const { path } = location;
    if (!path.endsWith(TRACK_VIEW_SUFFIX)) throw new Error('Invalid Track view file.');
    const inLibrary = this.isLibraryPath(path);
    if (inLibrary) await canonicalWorkspacePath({ workspaceRoot: this.root, path });
    const original = await checkedDocument(path);
    const { document } = original;
    if (!byPath && document.id !== id)
      throw new Error('Track view file identity does not match its library entry.');
    const legacyPath = document.legacyOrigin
      ? join(dirname(dirname(path)), document.legacyOrigin.filename)
      : path;
    if (byPath) {
      const known = await this.location(document.id).catch((error) => {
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
    const active = await resolveTrackViewFile(path, original);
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

  async list(): Promise<TrackViewList> {
    await mkdir(this.root, { recursive: true });
    const result: TrackViewList = { views: [], errors: [] };
    const names = (await readdir(this.root)).sort();
    const ids = new Map<string, string>();
    for (const name of names) {
      if (name.endsWith(TRACK_VIEW_SUFFIX)) {
        try {
          const stat = await lstat(join(this.root, name));
          if (!stat.isFile() || stat.size > 4 * 1024 * 1024)
            throw new Error('Invalid Track view file.');
          const document = parseTrackViewDocument(await readFile(join(this.root, name), 'utf8'));
          ids.set(document.id, name);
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
    for (const row of this.recordedFiles()) {
      if (!ids.has(row.id) && basename(dirname(row.path)) !== convertedDirectory)
        ids.set(row.id, row.id);
    }
    for (const [id, name] of ids) {
      try {
        result.views.push(
          await this.read(name.endsWith(TRACK_VIEW_SUFFIX) ? join(this.root, name) : id)
        );
      } catch (error) {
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
    const content = serializeTrackViewDocument(request.document);
    const document = parseTrackViewDocument(content);
    const location = request.destination ?? (await this.location(document.id));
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
      if (current.document.id !== document.id)
        throw new Error('This file belongs to another Track view.');
      if (
        current.document.schema === TRACK_VIEW_SCHEMA_V4 &&
        document.schema !== TRACK_VIEW_SCHEMA_V4
      )
        throw new Error('The saved Track View has been upgraded. Reopen it before editing.');
      if (
        current.document.schema !== TRACK_VIEW_SCHEMA_V4 &&
        document.schema === TRACK_VIEW_SCHEMA_V4
      ) {
        if (current.revision !== request.expectedRevision)
          throw new Error('The legacy Track View changed before conversion.');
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
      } else if (current.document.schema !== TRACK_VIEW_SCHEMA_V4) {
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
      revision: result.contentHash,
      ...(warning ? { warning } : {}),
    };
  }
}
