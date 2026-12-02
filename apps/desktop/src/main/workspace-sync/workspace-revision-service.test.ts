// @vitest-environment node
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WorkspaceSyncBundle } from '@waypoint/share-bundle';
import { createTestDb } from '../__tests__/test-db';
import { ensureSchema } from '../schema';
import {
  selectBundleDesignIds,
  selectBundleNotebookIds,
  type BundleMetadataParseError,
} from './bundle-selection';
import { REPLACEMENT_ARCHIVED_PROJECTION_TABLES } from './replacement-migration';
import { createWorkspaceRevisionService } from './workspace-revision-service';

let db: Database.Database;

beforeEach(() => {
  db = createTestDb();
  ensureSchema(db, ':memory:');
  db.prepare(
    'INSERT INTO workspaces (id, name, path, repo_uuid, created_at) VALUES (1, ?, ?, ?, 1)'
  ).run('Revision Workspace', '/tmp/revision-workspace', 'ws-rev-uuid');
});

afterEach(() => {
  db.close();
});

describe('WorkspaceRevisionService', () => {
  it('inspects unified revision authorities across git, share-bundle, and scientific history', async () => {
    db.prepare(
      `INSERT INTO workspace_sync_bindings (
        workspace_id, workspace_uuid, remote_workspace_id, owner_account_id,
        remote_latest_version_id, remote_latest_version_number,
        remote_latest_content_sha256, last_acked_local_head_sha, enabled, created_at, updated_at
      ) VALUES (1, 'ws-rev-uuid', '11111111-1111-4111-8111-111111111111', 'acct-1',
        '22222222-2222-4222-8222-222222222222', 4,
        'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        'head-sha-1', 1, 1, 1)`
    ).run();

    const service = createWorkspaceRevisionService({
      resolveGitHead: async () => 'head-sha-1',
    });

    const summary = await service.inspectWorkspaceRevisionAuthority(db, 1);
    expect(summary).toEqual({
      workspaceId: 1,
      workspaceRoot: '/tmp/revision-workspace',
      authorities: ['workspace-git', 'share-bundle'],
      activeBinding: {
        remoteWorkspaceId: '11111111-1111-4111-8111-111111111111',
        remoteLatestVersionId: '22222222-2222-4222-8222-222222222222',
        remoteLatestVersionNumber: 4,
        remoteLatestContentSha256:
          'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        lastAckedLocalHeadSha: 'head-sha-1',
      },
      hasScientificHistory: false,
      localHeadSha: 'head-sha-1',
    });
  });

  it('serializes overlapping revision operations under lease and database fence', async () => {
    const service = createWorkspaceRevisionService();
    const order: string[] = [];

    const first = service.withSerializedRevisionOperation(
      { db, workspaceRoot: '/tmp/revision-workspace', mode: 'mutation' },
      async () => {
        order.push('first:start');
        await new Promise((resolve) => setTimeout(resolve, 25));
        order.push('first:end');
        return 'first';
      }
    );
    const second = service.withSerializedRevisionOperation(
      { db, workspaceRoot: '/tmp/revision-workspace', mode: 'replica-apply' },
      async () => {
        order.push('second:start');
        order.push('second:end');
        return 'second';
      }
    );

    const results = await Promise.all([first, second]);
    expect(results).toEqual(['first', 'second']);
    expect(order).toEqual(['first:start', 'first:end', 'second:start', 'second:end']);
  });
});

describe('workspace-sync domain hardening', () => {
  it('keeps REPLACEMENT_ARCHIVED_PROJECTION_TABLES deduplicated', () => {
    expect(REPLACEMENT_ARCHIVED_PROJECTION_TABLES.has('workspace_sync_merge_conflicts')).toBe(true);
    expect(REPLACEMENT_ARCHIVED_PROJECTION_TABLES.size).toBe(9);
  });

  it('logs and reports corrupt notebook and design metadata in bundles instead of swallowing', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const parseErrors: BundleMetadataParseError[] = [];
    const bundle = {
      schemaVersion: 3,
      capturedAt: '2026-09-01T00:00:00.000Z',
      workspace: { id: 'ws-1', name: 'Test' },
      files: [
        {
          id: '1',
          relativePath: 'Broken/.forge/notebook.json',
          name: 'notebook.json',
          kind: 'notebook',
          contentType: 'application/json',
          sizeBytes: 3,
          sha256: 'a'.repeat(64),
          content: '{bad',
        },
        {
          id: '2',
          relativePath: 'Good/.forge/notebook.json',
          name: 'notebook.json',
          kind: 'notebook',
          contentType: 'application/json',
          sizeBytes: 12,
          sha256: 'b'.repeat(64),
          content: JSON.stringify({ id: 'nb-good' }),
        },
        {
          id: '3',
          relativePath: 'Broken.wpdesign.json',
          name: 'Broken.wpdesign.json',
          kind: 'assembly-design',
          contentType: 'application/json',
          sizeBytes: 3,
          sha256: 'c'.repeat(64),
          content: '{bad',
        },
      ],
    } as unknown as WorkspaceSyncBundle;

    try {
      expect(selectBundleNotebookIds(bundle, (error) => parseErrors.push(error))).toEqual([
        'nb-good',
      ]);
      expect(selectBundleDesignIds(bundle, (error) => parseErrors.push(error))).toEqual([]);
      expect(parseErrors).toHaveLength(2);
      expect(parseErrors[0]).toMatchObject({
        kind: 'notebook',
        relativePath: 'Broken/.forge/notebook.json',
      });
      expect(parseErrors[1]).toMatchObject({
        kind: 'design',
        relativePath: 'Broken.wpdesign.json',
      });
      expect(warnSpy).toHaveBeenCalledTimes(2);
    } finally {
      warnSpy.mockRestore();
    }
  });
});
