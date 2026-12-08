import { beforeEach, expect, it, vi } from 'vitest';
import { documentReadReason } from '../shared/document-read-failure';
import { openExternalPreview } from './open-external-preview';

const mocks = vi.hoisted(() => ({
  openPreview: vi.fn(),
  openDocument: vi.fn(),
  release: vi.fn(),
  toast: vi.fn(),
}));
vi.mock('../platform', () => ({
  platform: () => ({ fileAssociations: { openPreview: mocks.openPreview } }),
}));
vi.mock('../features/document-opening/open-document', () => ({
  openDocument: mocks.openDocument,
}));
vi.mock('./preview-tab-packages', () => ({ releasePresentedPreview: mocks.release }));
vi.mock('../stores/toast-store', () => ({
  useToastStore: { getState: () => ({ addToast: mocks.toast }) },
}));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.openPreview.mockResolvedValue({
    familyId: 'genbank',
    sourceFileName: 'unreadable-package.gb',
    sequence: { packageRoot: '/preview/unreadable-package' },
  });
  mocks.release.mockResolvedValue(undefined);
});

it('reports a Quick Look package that the open check refuses with its reason', async () => {
  const reason = documentReadReason('malformed');
  mocks.openDocument.mockResolvedValue({ status: 'blocked', message: reason });

  await expect(openExternalPreview('/outside/unreadable-package.gb')).resolves.toBeNull();

  expect(mocks.openDocument).toHaveBeenCalledWith(
    expect.objectContaining({
      target: { kind: 'sequence-package', path: '/preview/unreadable-package' },
    })
  );
  expect(mocks.toast).toHaveBeenCalledExactlyOnceWith(
    `Could not open “unreadable-package.gb”. ${reason}`,
    { definition: 'file-open-failed' }
  );
  expect(mocks.release).toHaveBeenCalledOnce();
});
