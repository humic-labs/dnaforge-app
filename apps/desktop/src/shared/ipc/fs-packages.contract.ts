import type {
  MigrateNotebookPackageAtPathInput,
  PrepareNotebookPackageRenameInput,
  PublishNotebookPackageResult,
  RecoverNotebookPackageRenameInput,
  SerializablePublishNotebookPackageInput,
} from '../notebook-package-ipc';
import type { PackageScratchLeaseSet } from '../package-scratch-capability';
import { defineGroup, invoke } from './contract';

export const fsPackagesContract = defineGroup('fs', {
  publishNotebookPackageV2InMain: invoke<
    [input: SerializablePublishNotebookPackageInput],
    PublishNotebookPackageResult
  >().channel('fs:publishNotebookPackageV2'),
  migrateNotebookPackageAtPathInMain: invoke<
    [input: MigrateNotebookPackageAtPathInput],
    PublishNotebookPackageResult | null
  >().channel('fs:migrateNotebookPackageAtPath'),
  prepareNotebookPackageRenameInMain: invoke<
    [input: Omit<PrepareNotebookPackageRenameInput, 'now'>],
    void
  >().channel('fs:prepareNotebookPackageRename'),
  recoverNotebookPackageRenameIfNeededInMain: invoke<
    [input: RecoverNotebookPackageRenameInput],
    PublishNotebookPackageResult | null
  >().channel('fs:recoverNotebookPackageRenameIfNeeded'),
  packageSequenceFile: invoke<
    [
      filePath: string,
      options?: { overwritePackageRoot?: string; requireConverted?: boolean },
    ],
    {
      productPath: string;
      packageRoots: string[];
      converted: boolean;
      skippedReason: string | null;
    }
  >(),
  createPackageScratch: invoke<
    [packageRoot: string, mutationToken?: string],
    PackageScratchLeaseSet
  >(),
  removePackageScratch: invoke<[cleanupToken: string], void>(),
  renamePackageScratchMember: invoke<
    [cleanupToken: string, oldPath: string, newPath: string],
    void
  >(),
});
