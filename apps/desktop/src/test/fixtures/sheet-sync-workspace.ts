import { beforeEach, vi } from 'vitest';
import { writeWorkspaceTextFileAtomicInMain } from '../../main/primer-artifact-files';
import { nativePackageTextFiles } from '../../main/native-package-files';
import { withTemporaryDirectory } from './temporary-directories';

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
