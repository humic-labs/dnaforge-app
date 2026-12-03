import { mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  BENCHLING_MIGRATION_WORKSPACE_MARKER,
  MANAGED_WORKSPACE_MARKER,
} from '../shared/workspace-git-types';
import { createTestDb } from './__tests__/test-db';
import {
  clearDialogGrantedPathsForTest,
  registerDialogWritablePath,
} from './admitted-project-roots';
import {
  assertProjectFilesystemMutationAllowed,
  resolveProjectRootInMain,
} from './project-filesystem-authority';
import { ensureSchema } from './schema';
import { relinkWorkspaceRoot } from './workspace-root-recovery';

const electronPaths = vi.hoisted(() => ({ home: '', userData: '' }));
vi.mock('electron', () => ({
  app: { getPath: (name: keyof typeof electronPaths) => electronPaths[name] },
}));

describe('managed project root identity', () => {
  let root: string;
  let managedRootDir: string;
  let db: Database.Database;

  beforeAll(async () => {
    root = await realpath(await mkdtemp(join(tmpdir(), 'managed-project-identity-')));
    electronPaths.home = join(root, 'home');
    electronPaths.userData = join(root, 'user-data');
    managedRootDir = join(electronPaths.userData, 'managed-workspaces');
    await mkdir(electronPaths.home);
    await mkdir(managedRootDir, { recursive: true });
    db = createTestDb();
    ensureSchema(db, ':memory:');
  });

  afterAll(async () => {
    db.close();
    await rm(root, { recursive: true, force: true });
  });

  async function managedProject(uuid: string, marker: { path: string; body: unknown }) {
    const repo = join(managedRootDir, uuid, 'repo');
    await mkdir(join(repo, '.git'), { recursive: true });
    await mkdir(join(repo, marker.path, '..'), { recursive: true });
    await writeFile(join(repo, marker.path), `${JSON.stringify(marker.body)}\n`);
    db.prepare('INSERT INTO workspaces(name,path,repo_uuid,created_at) VALUES(?,?,?,1)').run(
      uuid,
      repo,
      uuid
    );
    return repo;
  }

  function benchlingMarker(workspaceId: string) {
    return {
      path: BENCHLING_MIGRATION_WORKSPACE_MARKER,
      body: {
        schema: 'dnaforge.benchling-migration-workspace.v1',
        workspaceId,
        runId: `migration-${workspaceId}`,
        status: 'unlocked',
        createdAt: '2026-11-12T00:00:00.000Z',
      },
    };
  }

  it('opens a project that Benchling import created in managed storage', async () => {
    const uuid = '6b0f2c47-5f0e-4d1e-9a3b-0d3c1a2b5001';
    const repo = await managedProject(uuid, benchlingMarker(uuid));

    await expect(
      resolveProjectRootInMain({ path: repo }, { db, managedRootDir })
    ).resolves.toMatchObject({ rootPath: repo, repoUuid: uuid });
  });

  it('still opens a project that carries the managed workspace marker', async () => {
    const uuid = '6b0f2c47-5f0e-4d1e-9a3b-0d3c1a2b5002';
    const repo = await managedProject(uuid, {
      path: MANAGED_WORKSPACE_MARKER,
      body: { schema: 1, workspaceUuid: uuid },
    });

    await expect(
      resolveProjectRootInMain({ path: repo }, { db, managedRootDir })
    ).resolves.toMatchObject({ rootPath: repo, repoUuid: uuid });
  });

  it('refuses a Benchling identity that names another project', async () => {
    const uuid = '6b0f2c47-5f0e-4d1e-9a3b-0d3c1a2b5003';
    const repo = await managedProject(
      uuid,
      benchlingMarker('6b0f2c47-5f0e-4d1e-9a3b-0d3c1a2b5099')
    );

    await expect(resolveProjectRootInMain({ path: repo }, { db, managedRootDir })).rejects.toThrow(
      'PROJECT_ROOT_INVALID: The project identity does not match its registered owner.'
    );
  });

  it('refuses a Benchling identity reached through a linked folder', async () => {
    const uuid = '6b0f2c47-5f0e-4d1e-9a3b-0d3c1a2b5004';
    const repo = join(managedRootDir, uuid, 'repo');
    const elsewhere = join(root, 'elsewhere-migration');
    await mkdir(join(repo, '.git'), { recursive: true });
    await mkdir(join(repo, '.dnaforge'), { recursive: true });
    await mkdir(elsewhere, { recursive: true });
    await writeFile(
      join(elsewhere, 'workspace.json'),
      `${JSON.stringify(benchlingMarker(uuid).body)}\n`
    );
    await symlink(elsewhere, join(repo, '.dnaforge', 'migration'), 'dir');
    db.prepare('INSERT INTO workspaces(name,path,repo_uuid,created_at) VALUES(?,?,?,1)').run(
      uuid,
      repo,
      uuid
    );

    await expect(resolveProjectRootInMain({ path: repo }, { db, managedRootDir })).rejects.toThrow(
      'PROJECT_ROOT_INVALID: The project identity or repository structure is missing.'
    );
  });

  it('refuses a managed project without any app-written identity', async () => {
    const uuid = '6b0f2c47-5f0e-4d1e-9a3b-0d3c1a2b5005';
    const repo = join(managedRootDir, uuid, 'repo');
    await mkdir(join(repo, '.git'), { recursive: true });
    db.prepare('INSERT INTO workspaces(name,path,repo_uuid,created_at) VALUES(?,?,?,1)').run(
      uuid,
      repo,
      uuid
    );

    await expect(resolveProjectRootInMain({ path: repo }, { db, managedRootDir })).rejects.toThrow(
      'PROJECT_ROOT_INVALID: The project identity or repository structure is missing.'
    );
  });

  it('opens a managed project after Locate folder relinks it inside its own storage folder', async () => {
    const uuid = '6b0f2c47-5f0e-4d1e-9a3b-0d3c1a2b5006';
    const repo = await managedProject(uuid, {
      path: MANAGED_WORKSPACE_MARKER,
      body: { schema: 1, workspaceUuid: uuid },
    });
    const moved = `${repo}-moved`;
    await rename(repo, moved);

    expect(
      relinkWorkspaceRoot(db, { repoPath: repo, selectedPath: moved }, managedRootDir)
    ).toMatchObject({ status: 'relinked', repoPath: moved });
    await expect(
      resolveProjectRootInMain({ path: moved }, { db, managedRootDir })
    ).resolves.toMatchObject({ rootPath: moved, repoUuid: uuid });
  });

  it('refuses a managed project registered in another project storage folder', async () => {
    const uuid = '6b0f2c47-5f0e-4d1e-9a3b-0d3c1a2b5007';
    const repo = join(managedRootDir, '6b0f2c47-5f0e-4d1e-9a3b-0d3c1a2b5098', 'repo');
    await mkdir(join(repo, '.git'), { recursive: true });
    await writeFile(
      join(repo, MANAGED_WORKSPACE_MARKER),
      `${JSON.stringify({ schema: 1, workspaceUuid: uuid })}\n`
    );
    db.prepare('INSERT INTO workspaces(name,path,repo_uuid,created_at) VALUES(?,?,?,1)').run(
      uuid,
      repo,
      uuid
    );

    await expect(resolveProjectRootInMain({ path: repo }, { db, managedRootDir })).rejects.toThrow(
      'PROJECT_ROOT_INVALID: The content directory does not match its project identity.'
    );
  });

  it('allows spreadsheet and import-set records only when asked and still refuses project identity', async () => {
    const repo = join(root, 'sheet-project');
    await mkdir(join(repo, '.git'), { recursive: true });
    db.prepare('INSERT INTO workspaces(name,path,repo_uuid,created_at) VALUES(?,?,?,1)').run(
      'sheet',
      repo,
      '6b0f2c47-5f0e-4d1e-9a3b-0d3c1a2b5010'
    );
    const records = [
      join(repo, '.waypoint/sheet-sync/d788e456-ebdf-4672-818c-d5e6a1ff99b4.json'),
      join(repo, '.waypoint/sheet-sync/snapshots/abc123.json'),
      join(repo, '.waypoint/import-sets/import-set-abc/manifest.json'),
      join(repo, '.waypoint/import-sets/import-set-abc/source/0123456789ab-primers.xlsx'),
    ];
    const allow = { allowAppProjectRecords: true };

    for (const record of records) {
      await expect(
        assertProjectFilesystemMutationAllowed(db, [record], managedRootDir, allow)
      ).resolves.toBeUndefined();
      await expect(
        assertProjectFilesystemMutationAllowed(db, [record], managedRootDir)
      ).rejects.toThrow('PROJECT_FILESYSTEM_AUTHORITY_REQUIRED');
    }
    for (const refused of [
      '.waypoint',
      '.waypoint/sheet-sync',
      '.waypoint/import-sets',
      '.waypoint/forged-identity',
      '.waypoint/lims/manifest.json',
      '.git/config',
      '.dnaforge-workspace.json',
      '.forge/project.json',
      '.dnaforge/sheet-sync/connection.json',
    ]) {
      await expect(
        assertProjectFilesystemMutationAllowed(db, [join(repo, refused)], managedRootDir, allow)
      ).rejects.toThrow('PROJECT_FILESYSTEM_AUTHORITY_REQUIRED');
    }
  });

  it('denies ungranted filesystem mutations outside registered projects and app scratch roots', async () => {
    const unregisteredHomeFile = join(electronPaths.home, 'unregistered-note.txt');
    await expect(
      assertProjectFilesystemMutationAllowed(db, [unregisteredHomeFile], managedRootDir)
    ).rejects.toThrow(/PROJECT_FILESYSTEM_AUTHORITY_REQUIRED/);

    const scratchFile = join(electronPaths.userData, 'cli-scratch', 'temp.txt');
    await expect(
      assertProjectFilesystemMutationAllowed(db, [scratchFile], managedRootDir)
    ).resolves.toBeUndefined();

    const logsRoot = join(electronPaths.userData, 'logs');
    const ipcWarmup = join(electronPaths.userData, '.ipc-warmup');
    await expect(
      assertProjectFilesystemMutationAllowed(db, [logsRoot, ipcWarmup], managedRootDir)
    ).resolves.toBeUndefined();

    const dialogTarget = join(electronPaths.home, 'exported-report.csv');
    registerDialogWritablePath(dialogTarget);
    try {
      await expect(
        assertProjectFilesystemMutationAllowed(db, [dialogTarget], managedRootDir)
      ).resolves.toBeUndefined();
    } finally {
      clearDialogGrantedPathsForTest();
    }
  });
});
