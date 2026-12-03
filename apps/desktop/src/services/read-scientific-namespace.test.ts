import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  catalog: vi.fn(),
  resolveWorkspaceScope: vi.fn(async () => 'workspace:1'),
}));
vi.mock('../platform', () => ({
  platform: () => ({ scientificObjects: { catalog: mocks.catalog } }),
}));
vi.mock('../utils/environment', () => ({
  isBrowserOnly: () => false,
  isHostedBrowserRuntime: () => false,
}));
vi.mock('../db/workspace-catalog', () => ({ resolveWorkspaceScope: mocks.resolveWorkspaceScope }));
import { readScientificNamespace } from './read-scientific-namespace';
import { setRememberedDeveloperImportSourceRootsForRenderer } from '../shared/developer-import-sources';
beforeEach(() => {
  vi.clearAllMocks();
  setRememberedDeveloperImportSourceRootsForRenderer([]);
});

it('treats an explicit empty head as unenrolled, while retaining captured metadata for an enrolled project', async () => {
  mocks.catalog.mockResolvedValueOnce({ workspace: 'workspace:1', head: null, entries: [] });
  expect(await readScientificNamespace('/w')).toBeNull();
  const accepted = {
    workspace: 'workspace:1',
    head: `wv_${'a'.repeat(64)}`,
    entries: [
      {
        resourceId: 'p',
        revisionId: `rr_${'b'.repeat(64)}`,
        path: 'p.primer.json',
        lastPath: 'p.primer.json',
        tombstone: false,
      },
    ],
  };
  mocks.catalog.mockResolvedValueOnce(accepted);
  expect(await readScientificNamespace('/w')).toEqual(accepted);
});

it('keeps a failed accepted-state read distinct from an unenrolled project', async () => {
  mocks.catalog.mockRejectedValueOnce(new Error('accepted database unavailable'));
  await expect(readScientificNamespace('/w')).rejects.toThrow('accepted database unavailable');
});

it('reads a developer import source as unenrolled without resolving or creating its project owner', async () => {
  setRememberedDeveloperImportSourceRootsForRenderer(['/developer/import-source']);
  expect(await readScientificNamespace('/developer/import-source')).toBeNull();
  expect(mocks.resolveWorkspaceScope).not.toHaveBeenCalled();
  expect(mocks.catalog).not.toHaveBeenCalled();
  mocks.catalog.mockResolvedValueOnce({ workspace: 'workspace:1', head: null, entries: [] });
  expect(await readScientificNamespace('/developer/import-source-copy')).toBeNull();
  expect(mocks.resolveWorkspaceScope).toHaveBeenCalledWith('/developer/import-source-copy');
});
