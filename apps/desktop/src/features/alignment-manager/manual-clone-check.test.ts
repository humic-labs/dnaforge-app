import { beforeEach, expect, it, vi } from 'vitest';
import { manualCloneCheckKind } from './clone-check-file-types';
import { selectAndCheckSangerFiles } from './public/manual-clone-check';

const f = vi.hoisted(() => ({ select: vi.fn(), check: vi.fn(), product: vi.fn() }));
vi.mock('./utils/select-alignment-query-files', () => ({ selectAlignmentQueryFiles: f.select }));
vi.mock('./check-clone-result', () => ({ executeCloneCheck: f.check }));
vi.mock('../sequence/public/sequence-package-product', () => ({
  resolveSequencePackageProductPath: f.product,
}));
const folders = [{ name: 'Lab', path: '/lab', addedAt: 0 }];
beforeEach(() => {
  vi.resetAllMocks();
  f.check.mockResolvedValue({ view: {} });
});
it('pairs an AB1 with the selected reference file', async () => {
  const entry = { path: '/lab/read.AB1', isDirectory: false };
  expect(manualCloneCheckKind(entry)).toBe('read');
  f.select.mockResolvedValue('/lab/ref.dna');
  await selectAndCheckSangerFiles(entry, 'read', folders);
  expect(f.select).toHaveBeenCalledWith(entry.path, expect.objectContaining({ multiple: false }));
  expect(f.check).toHaveBeenCalledWith({
    folders,
    referencePath: '/lab/ref.dna',
    reads: [{ path: entry.path }],
  });
});
it('resolves the actual product inside a sequence package and checks every selected read', async () => {
  const entry = { path: '/lab/Reference', isDirectory: true, packageKind: 'sequence' };
  expect(manualCloneCheckKind(entry)).toBe('reference');
  f.product.mockResolvedValue('/lab/Reference/project.gb');
  f.select.mockResolvedValue(['/lab/a.ab1', '/lab/b.abi']);
  await selectAndCheckSangerFiles(entry, 'reference', folders);
  expect(f.select).toHaveBeenCalledWith(
    '/lab/Reference/project.gb',
    expect.objectContaining({ multiple: true })
  );
  expect(f.check).toHaveBeenCalledWith({
    folders,
    referencePath: '/lab/Reference/project.gb',
    reads: [{ path: '/lab/a.ab1' }, { path: '/lab/b.abi' }],
  });
});
it('keeps other files out of the menu and lets the user cancel selection', async () => {
  expect(manualCloneCheckKind({ path: '/lab/ref.gb', isDirectory: false })).toBe('reference');
  expect(manualCloneCheckKind({ path: '/lab/run.ab1', isDirectory: true })).toBeNull();
  expect(manualCloneCheckKind({ path: '/lab/out.json', isDirectory: false })).toBeNull();
  f.select.mockResolvedValue(null);
  await selectAndCheckSangerFiles({ path: '/lab/ref.fa' }, 'reference', folders);
  expect(f.check).not.toHaveBeenCalled();
});
