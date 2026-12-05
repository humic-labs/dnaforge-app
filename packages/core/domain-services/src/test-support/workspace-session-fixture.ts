import { vi } from 'vitest';
import type {
  WorkspaceSessionAdapter,
  WorkspaceSessionFile,
  WorkspaceSessionSnapshot,
} from '../workspace-sessions';

export const FIRST: WorkspaceSessionFile = {
  resourceId: 'resource-first',
  path: 'sequences/first.gbk',
  contentRevision: `sha256:${'1'.repeat(64)}`,
  contentSha256: '1'.repeat(64),
  sizeBytes: 3,
  contentType: 'application/genbank',
};
export const SECOND: WorkspaceSessionFile = {
  resourceId: 'resource-second',
  path: 'sequences/second.gbk',
  contentRevision: `sha256:${'2'.repeat(64)}`,
  contentSha256: '2'.repeat(64),
  sizeBytes: 3,
  contentType: 'application/genbank',
};

export function createWorkspaceSessionAdapter(): WorkspaceSessionAdapter {
  const snapshot: WorkspaceSessionSnapshot = {
    workspaceId: 'workspace-one',
    revisionId: 'revision-one',
    revisionNumber: 1,
    files: [FIRST, SECOND],
  };
  return {
    descriptor: {
      kind: 'hosted-browser',
      authority: 'dnaforge-manifest-revisions',
      identityFidelity: 'stable-resource-id',
      capabilities: {
        createWorkspace: true,
        multiFile: true,
        write: true,
        rename: false,
        move: false,
        delete: false,
        watch: false,
        history: true,
        restore: true,
      },
    },
    listWorkspaces: vi.fn(async () => ({
      principal: { id: 'account-one', label: 'Scientist' },
      workspaces: [
        {
          workspaceId: 'workspace-one',
          displayName: 'One',
          latestRevisionId: 'revision-one',
          latestRevisionNumber: 1,
        },
        {
          workspaceId: 'workspace-two',
          displayName: 'Two',
          latestRevisionId: null,
          latestRevisionNumber: 0,
        },
      ],
    })),
    createWorkspace: vi.fn(async (displayName) => ({
      workspaceId: 'workspace-two',
      displayName,
      latestRevisionId: null,
      latestRevisionNumber: 0,
    })),
    loadWorkspace: vi.fn(async (workspace) =>
      workspace.workspaceId === 'workspace-one'
        ? snapshot
        : { workspaceId: workspace.workspaceId, revisionId: null, revisionNumber: 0, files: [] }
    ),
    readFile: vi.fn(async ({ file }) =>
      file.path === FIRST.path ? new Uint8Array([1, 1, 1]) : new Uint8Array([2, 2, 2])
    ),
    commit: vi.fn(async ({ snapshot: base }) => ({
      ...base,
      revisionId: 'revision-two',
      revisionNumber: 2,
      files: [
        {
          ...FIRST,
          contentRevision: `sha256:${'3'.repeat(64)}`,
          contentSha256: '3'.repeat(64),
          sizeBytes: 4,
        },
        SECOND,
      ],
    })),
    listHistory: vi.fn(async () => [
      {
        revisionId: 'revision-two',
        revisionNumber: 2,
        createdAt: '2026-09-18T10:00:00.000Z',
        fileCount: 2,
        sizeBytes: 7,
      },
      {
        revisionId: 'revision-one',
        revisionNumber: 1,
        createdAt: '2026-09-18T09:00:00.000Z',
        fileCount: 2,
        sizeBytes: 6,
      },
    ]),
    restoreRevision: vi.fn(async ({ snapshot: base }) => ({
      ...base,
      revisionId: 'revision-three',
      revisionNumber: 3,
      files: [FIRST],
    })),
  };
}
