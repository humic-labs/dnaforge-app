import './workspace-sync-test-environment';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { createDeepShareBundleV1 } from '@waypoint/share-bundle';

import { syntheticGenBank } from '../../test/fixtures/sequence-data';

vi.mock('@sentry/electron/main', () => ({ captureMessage: vi.fn() }));
vi.mock('../workspace-git', () => ({
  initManagedRepo: vi.fn(async () => undefined),
  commitAllIfDirty: vi.fn(async () => undefined),
  resolveHeadCommit: vi.fn(async () => 'head'),
  hasWorkingChanges: vi.fn(async () => false),
}));
vi.mock('../workspace-sync-restore', () => ({
  LEGACY_LIMS_NOT_IMPORTED_WARNING: 'Legacy LIMS data was preserved but not imported.',
  validateWorkspaceSyncStateForStrictRestore: vi.fn(),
  rehydrateWorkspaceSyncState: vi.fn(() => ({
    notebooksRestored: 0,
    lims: null,
    legacyLimsIgnored: false,
  })),
}));

import { createSchemaTestDb } from './schema-test-db';
import {
  importShareIntoManagedWorkspace,
  prepareDeepShareImport,
  type PreparedDeepShareImport,
} from '../workspace-sync-import-share';

const CONTENT = syntheticGenBank('pUC19');
const CONTENT_SHA = createHash('sha256').update(CONTENT).digest('hex');
const CONTENT_BYTES = Buffer.byteLength(CONTENT);

function makeDeepBundle(relativePath: string) {
  return createDeepShareBundleV1({
    schema: 'dnaforge.deep-share/v1',
    appVersion: '0.8.0',
    createdAt: '2026-08-27T02:30:00Z',
    source: {
      workspaceId: 'sender-workspace-1',
      workspaceName: 'Sender Project',
      artifact: { id: 'artifact-root', type: 'sequence', name: 'pUC19' },
      pinnedVersionId: 'version-1',
      pinnedVersionNumber: 4,
      pinnedVersionContentSha256: 'a'.repeat(64),
    },
    parent: null,
    manifest: {
      rootArtifactId: 'artifact-root',
      artifacts: [{ id: 'artifact-root', type: 'sequence', name: 'pUC19', required: true }],
      relationships: [],
      files: [{ fileId: 'file-1', ownerArtifactId: 'artifact-root', role: 'primary' }],
      chats: [],
      omissions: [],
    },
    files: [
      {
        id: 'file-1',
        ownerArtifactId: 'artifact-root',
        relativePath,
        name: relativePath.split(/[\\/]/).pop() || 'file',
        role: 'primary',
        contentType: 'text/plain',
        sizeBytes: CONTENT_BYTES,
        sha256: CONTENT_SHA,
        content: { encoding: 'utf8', text: CONTENT },
      },
    ],
    chats: [],
    limits: { maxFileBytes: 4096, maxBundleBytes: 100_000, maxFiles: 10 },
  });
}

function makeDirectPrepared(
  managedRootDir: string,
  workspaceUuid: string,
  bundle: ReturnType<typeof makeDeepBundle>
): PreparedDeepShareImport {
  return {
    response: {
      status: 'ok',
      shareId: 'share-direct',
      shortId: 'deep12345',
      createdAt: null,
      bundle,
    },
    managedRootDir: resolve(managedRootDir),
    review: {
      source: {
        shareId: 'share-direct',
        shortId: 'deep12345',
        bundleSha256: bundle.contentSha256,
        artifactName: bundle.source.artifact.name,
        fileCount: bundle.files.length,
        conversationCount: bundle.chats.length,
        totalBytes: bundle.files.reduce((sum, file) => sum + file.sizeBytes, 0),
      },
      destination: {
        kind: 'new-private-project',
        workspaceUuid,
        displayName: 'Private fork of pUC19',
        repoPath: join(managedRootDir, workspaceUuid, 'repo'),
      },
    },
  };
}

const segArb = fc.stringMatching(/^[a-zA-Z0-9_-]{1,8}$/);

const caseRandomized = (literal: string): fc.Arbitrary<string> =>
  fc
    .array(fc.boolean(), { minLength: literal.length, maxLength: literal.length })
    .map((flips) =>
      literal
        .split('')
        .map((ch, idx) => (flips[idx] ? ch.toUpperCase() : ch.toLowerCase()))
        .join('')
    );

const gitSegmentArb = fc
  .tuple(caseRandomized('.git'), fc.constantFrom('', '.', '..'))
  .map(([gitWord, trailingDots]) => `${gitWord}${trailingDots}`);

const reservedOrUnsafePathArb = fc.oneof(
  fc
    .tuple(
      fc.array(segArb, { minLength: 0, maxLength: 2 }),
      gitSegmentArb,
      fc.array(segArb, { minLength: 1, maxLength: 2 }),
      fc.constantFrom('/', '\\'),
      fc.constantFrom('', ' ', '  '),
      fc.constantFrom('', ' ')
    )
    .map(([prefix, gitSeg, suffix, sep, leadSpace, trailSpace]) => {
      const joined = [...prefix, gitSeg, ...suffix].join(sep);
      return `${leadSpace}${joined}${trailSpace}`;
    }),
  fc
    .tuple(
      caseRandomized('.dnaforge'),
      caseRandomized('share-lineage.json'),
      fc.option(segArb, { nil: null }),
      fc.constantFrom('/', '\\'),
      fc.constantFrom('', ' '),
      fc.constantFrom('', ' ')
    )
    .map(([dir, file, child, sep, leadSpace, trailSpace]) => {
      const base = child ? `${dir}${sep}${file}${sep}${child}` : `${dir}${sep}${file}`;
      return `${leadSpace}${base}${trailSpace}`;
    }),
  fc
    .tuple(segArb, segArb, fc.constantFrom<'lead' | 'trail' | 'both'>('lead', 'trail', 'both'))
    .map(([dir, file, pad]) => {
      const core = `${dir}/${file}.gb`;
      if (pad === 'lead') return ` ${core}`;
      if (pad === 'trail') return `${core} `;
      return ` ${core} `;
    }),
  fc.tuple(segArb, segArb).map(([dir, file]) => `${dir}\\${file}.gb`)
);

const traversalOrAbsolutePathArb = fc.oneof(
  fc.tuple(segArb, segArb).map(([a, b]) => `../${a}/${b}.gb`),
  fc.tuple(segArb, segArb).map(([a, b]) => `${a}/../${b}.gb`),
  fc.tuple(segArb, segArb).map(([a, b]) => `/${a}/${b}.gb`),
  fc.tuple(segArb, segArb).map(([a, b]) => `${a}//${b}.gb`),
  fc.tuple(fc.constantFrom('C', 'D'), segArb).map(([drive, file]) => `${drive}:${file}.gb`)
);

const safeDeepSharePathArb = fc.oneof(
  fc
    .array(segArb, { minLength: 1, maxLength: 3 })
    .map((segs) => `${segs.join('/')}.gb`),
  segArb.map((file) => `.forge/${file}.txt`),
  segArb.map((file) => `git-${file}.gb`),
  segArb.map((dir) => `${dir}/.gitignore`),
  segArb.map((file) => `.dnaforge/${file}.json`),
  fc.tuple(segArb, segArb).map(([dir, file]) => `${dir}..v2/${file}.gb`)
);

describe('workspace-sync-import-share path safety property invariants', () => {
  it('rejects reserved, untrimmed, and backslash paths in both prepare and materialize with zero side effects', async () => {
    const db = createSchemaTestDb();
    const root = mkdtempSync(join(tmpdir(), 'deep-share-pbt-reserved-'));
    let counter = 0;

    try {
      await fc.assert(
        fc.asyncProperty(reservedOrUnsafePathArb, async (unsafePath) => {
          const uuid = `33333333-3333-4333-8333-${String(++counter).padStart(12, '0')}`;
          const bundle = makeDeepBundle(unsafePath);
          const input = {
            shortId: 'deep12345',
            token: 'secret',
            managedRootDir: root,
            db,
            createWorkspaceUuid: () => uuid,
            client: {
              load: async () => ({
                status: 'ok' as const,
                shareId: 'share-unsafe',
                shortId: 'deep12345',
                createdAt: null,
                bundle,
              }),
            },
          };

          await expect(prepareDeepShareImport(input)).rejects.toThrow(/reserved or unsafe/i);
          await expect(importShareIntoManagedWorkspace(input)).rejects.toThrow(
            /reserved or unsafe/i
          );
          await expect(
            importShareIntoManagedWorkspace({
              ...input,
              prepared: makeDirectPrepared(root, uuid, bundle),
            })
          ).rejects.toThrow(/reserved or unsafe/i);

          expect(readdirSync(root)).toEqual([]);
          expect(db.prepare('SELECT COUNT(*) AS count FROM workspaces').get()).toEqual({ count: 0 });
        }),
        { numRuns: 40 }
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
      db.close();
    }
  });

  it('rejects traversal, absolute, empty-segment, and drive-prefixed paths with zero side effects', async () => {
    const db = createSchemaTestDb();
    const root = mkdtempSync(join(tmpdir(), 'deep-share-pbt-traversal-'));
    let counter = 0;

    try {
      await fc.assert(
        fc.asyncProperty(traversalOrAbsolutePathArb, async (unsafePath) => {
          const uuid = `44444444-4444-4444-8444-${String(++counter).padStart(12, '0')}`;
          const bundle = makeDeepBundle(unsafePath);
          const input = {
            shortId: 'deep12345',
            token: 'secret',
            managedRootDir: root,
            db,
            createWorkspaceUuid: () => uuid,
            client: {
              load: async () => ({
                status: 'ok' as const,
                shareId: 'share-unsafe',
                shortId: 'deep12345',
                createdAt: null,
                bundle,
              }),
            },
          };

          await expect(prepareDeepShareImport(input)).rejects.toThrow(
            /bundle validation failed|reserved or unsafe/i
          );
          await expect(importShareIntoManagedWorkspace(input)).rejects.toThrow(
            /bundle validation failed|reserved or unsafe/i
          );
          expect(readdirSync(root)).toEqual([]);
          expect(db.prepare('SELECT COUNT(*) AS count FROM workspaces').get()).toEqual({ count: 0 });
        }),
        { numRuns: 30 }
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
      db.close();
    }
  });

  it('accepts safe POSIX relative paths during prepareDeepShareImport without writing files or rows', async () => {
    const db = createSchemaTestDb();
    const root = mkdtempSync(join(tmpdir(), 'deep-share-pbt-safe-'));
    let counter = 0;

    try {
      await fc.assert(
        fc.asyncProperty(safeDeepSharePathArb, async (safePath) => {
          const uuid = `55555555-5555-4555-8555-${String(++counter).padStart(12, '0')}`;
          const bundle = makeDeepBundle(safePath);
          const prepared = await prepareDeepShareImport({
            shortId: 'deep12345',
            token: 'secret',
            managedRootDir: root,
            db,
            createWorkspaceUuid: () => uuid,
            client: {
              load: async () => ({
                status: 'ok' as const,
                shareId: 'share-safe',
                shortId: 'deep12345',
                createdAt: null,
                bundle,
              }),
            },
          });

          expect(prepared.review.source.fileCount).toBe(1);
          expect(prepared.review.destination.workspaceUuid).toBe(uuid);
          expect(readdirSync(root)).toEqual([]);
          expect(db.prepare('SELECT COUNT(*) AS count FROM workspaces').get()).toEqual({ count: 0 });
        }),
        { numRuns: 30 }
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
      db.close();
    }
  });
});
