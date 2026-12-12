import { beforeEach, vi } from 'vitest';
import { writeWorkspaceTextFileAtomicInMain } from '../primer-artifact-files';
import { nativePackageTextFiles } from '../native-package-files';
import { withTemporaryDirectory } from '../../test/fixtures/temporary-directories';

export function sheetSyncWorkspace() {
  let root: string;
  const fs = {
    ...nativePackageTextFiles,
    writeWorkspaceTextFileAtomic: vi.fn(writeWorkspaceTextFileAtomicInMain),
  };
  withTemporaryDirectory('sheet-sync-', (path) => {
    root = path;
  });
  beforeEach(() => {
    fs.writeWorkspaceTextFileAtomic.mockClear();
  });
  return {
    get root() {
      return root;
    },
    fs,
  };
}
