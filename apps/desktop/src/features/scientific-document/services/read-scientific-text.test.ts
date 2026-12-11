import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  readTextFile: vi.fn(async (path: string) => `text of ${path}`),
  readDesktopScientificDocument: vi.fn(),
}));
vi.mock('../../../platform', () => ({
  platform: () => ({ fs: { readTextFile: mocks.readTextFile } }),
}));
vi.mock('../../../utils/environment', () => ({
  isBrowserOnly: () => false,
  isHostedBrowserRuntime: () => false,
}));
vi.mock('./desktop-scientific-documents', () => ({
  readDesktopScientificDocument: mocks.readDesktopScientificDocument,
}));
import { readScientificText } from './read-scientific-text';
import { setRememberedDeveloperImportSourceRootsForRenderer } from '../../../shared/developer-import-sources';

beforeEach(() => {
  vi.clearAllMocks();
  setRememberedDeveloperImportSourceRootsForRenderer([]);
});

it('reads a file in a developer import source directly, without resolving a project for the source', async () => {
  setRememberedDeveloperImportSourceRootsForRenderer(['/developer/import-source']);
  expect(
    await readScientificText('/developer/import-source/Loose source.gb', '/developer/import-source')
  ).toEqual({
    content: 'text of /developer/import-source/Loose source.gb',
    acceptedRevision: null,
  });
  expect(mocks.readDesktopScientificDocument).not.toHaveBeenCalled();
});

it('reads a project file through the project-scoped document reader', async () => {
  setRememberedDeveloperImportSourceRootsForRenderer(['/developer/import-source']);
  mocks.readDesktopScientificDocument.mockResolvedValueOnce({
    ok: true,
    document: { content: 'project text', revision: { kind: 'working-copy' } },
  });
  expect(
    await readScientificText('/developer/import-source-copy/a.gb', '/developer/import-source-copy')
  ).toEqual({ content: 'project text', acceptedRevision: null });
  expect(mocks.readDesktopScientificDocument).toHaveBeenCalledWith({
    filePath: '/developer/import-source-copy/a.gb',
    workspaceRoot: '/developer/import-source-copy',
    acceptedHead: undefined,
  });
  expect(mocks.readTextFile).not.toHaveBeenCalled();
});
