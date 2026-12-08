import { vi } from 'vitest';
import { getFullChatViewHarness, platform, useWorkspaceStore } from './FullChatView.test-harness';
import {
  projectResourceReferenceFromHref,
  projectResourceReferenceHref,
  type ProjectResourceReference,
  type ResolvedProjectResourceReference,
} from '../shared/project-resource-reference';
import { validateTrackViewDocument } from '../shared/track-view';
import { trackViewFixture } from '../shared/track-view-fixture';

export const root = '/projects/original-owner';
export const projectId = 'ws7';
export const conversationId = 'resource-source-conversation';
export const document = validateTrackViewDocument(trackViewFixture());
export const saved = {
  document,
  path: `${root}/Measured.dnaforge-track-view.json`,
  workspaceRoot: root,
  revision: 'a'.repeat(64),
};
export const labels = {
  view: 'Measured saved view',
  file: 'Original selection file',
  directory: 'Original analyses',
};
const owner = { id: 7, path: root, repo_uuid: null, archived_at: null, trashed_at: null };

type ResourceKind = keyof typeof labels;

export function createChatResourceFixture(
  resources: Record<ResourceKind, ProjectResourceReference>,
  paths: Record<ResourceKind, string>
) {
  const resolve = vi.fn();
  const validate = vi.fn();
  const viewChange = vi.fn();
  const select = vi.fn();

  function resolveResource(
    input: string | ProjectResourceReference
  ): ResolvedProjectResourceReference {
    const reference = typeof input === 'string' ? projectResourceReferenceFromHref(input) : input;
    const key = (Object.keys(resources) as Array<keyof typeof resources>).find(
      (key) => JSON.stringify(resources[key]) === JSON.stringify(reference)
    );
    if (!key) throw new Error('The native query received a different resource or owner.');
    return {
      reference: resources[key],
      workspaceRoot: root,
      path: paths[key],
      entityType: key === 'directory' ? 'directory' : 'file',
      label: labels[key],
    };
  }

  function resetResourceFixture() {
    const { mockChatState } = getFullChatViewHarness();
    resolve.mockReset().mockImplementation(async (reference) => resolveResource(reference));
    validate
      .mockReset()
      .mockImplementation(
        async (input) => input.workspaceRoot === root && Object.values(paths).includes(input.path)
      );
    viewChange.mockReset();
    select.mockReset().mockImplementation(async (query: string, parameters: unknown[] = []) => {
      if (query.includes('workspace_sync_restore_locks')) return [];
      if (query.includes('FROM workspaces')) {
        if (query.includes('path = ?') && parameters[0] !== root) return [];
        return [owner];
      }
      if (query.includes('FROM catalog_entities') && parameters[0] === document.id)
        return [
          { id: document.id, workspace_id: 7, type: 'file', name: labels.view, status: 'active' },
        ];
      if (query.includes('FROM catalog_entity_files') && parameters[0] === document.id)
        return [
          {
            id: 'exact-view-binding',
            entity_id: document.id,
            workspace_id: 7,
            path: saved.path,
            relative_path: 'Measured.dnaforge-track-view.json',
            file_kind: 'track-view',
            status: 'current',
            updated_at: 1,
          },
        ];
      throw new Error(`Unexpected native catalog query: ${query}`);
    });
    const current = platform();
    vi.mocked(platform).mockReturnValue({
      ...current,
      db: { ...current.db, select },
      fs: {
        ...current.fs,
        resolveProjectResourceReference: resolve,
        validateWorkspacePath: validate,
        stat: async (path: string) => ({
          canonicalPath: path,
          isDirectory: false,
          isFile: true,
          size: 10,
          mtime: 0,
          ctime: 0,
          mtimeNs: '0',
          ctimeNs: '0',
        }),
      },
    });
    useWorkspaceStore.setState({
      folders: [{ path: root, name: 'Original owner', addedAt: 1 }],
      selectedPath: null,
    });
    mockChatState.currentConversationId = conversationId;
    mockChatState.messages = [
      {
        id: 'assistant-resources',
        role: 'assistant',
        createdAt: 1,
        content: `The source assistant stays visible. ${Object.entries(resources)
          .map(
            ([key, reference]) =>
              `[${labels[key as keyof typeof labels]}](${projectResourceReferenceHref(reference)})`
          )
          .join(' ')}`,
      },
    ];
  }

  return { resetResourceFixture, resolve, validate, viewChange };
}
