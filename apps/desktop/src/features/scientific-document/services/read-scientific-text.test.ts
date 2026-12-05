import { beforeEach, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({
  readTextFile: vi.fn(async () => 'LOCUS       source'),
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

it('reads a developer import source file directly without a project owner', async () => {
  setRememberedDeveloperImportSourceRootsForRenderer(['/developer/import-source']);
  await expect(
    readScientificText('/developer/import-source/Loose source.gb', '/developer/import-source')
  ).resolves.toEqual({ content: 'LOCUS       source', acceptedRevision: null });
  expect(mocks.readTextFile).toHaveBeenCalledWith('/developer/import-source/Loose source.gb');
  expect(mocks.readDesktopScientificDocument).not.toHaveBeenCalled();
});

it('reads a project file through the scientific document service', async () => {
  mocks.readDesktopScientificDocument.mockResolvedValueOnce({
    ok: true,
    document: { content: 'LOCUS       project', revision: { kind: 'working-file' } },
  });
  await expect(readScientificText('/project/a.gb', '/project')).resolves.toEqual({
    content: 'LOCUS       project',
    acceptedRevision: null,
  });
  expect(mocks.readTextFile).not.toHaveBeenCalled();
});
