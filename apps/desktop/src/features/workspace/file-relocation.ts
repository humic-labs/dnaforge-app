import { platform } from '../../platform';
import { beginWorkflowAction } from '../../lib/workflow-telemetry';
import { withRendererWorkspaceMutation } from '../../services/workspace-mutation-transaction';
import { recordWorkspaceArtifactFileRenameInProjectMemory } from '../../db/workspace-artifacts';
import { notifyGitStatusChanged } from '../../hooks/useGitStatus';
import { refreshElectronWorkspaceSessionForPath } from '../workspace-session/public/electron-session';
import { relocateRegistryFile } from './relocate-registry-file';
import { createFileRelocationOwner } from './file-relocation-recovery';

export const fileRelocationOwner = createFileRelocationOwner({
  begin: beginWorkflowAction,
  mutate: withRendererWorkspaceMutation,
  relocate: relocateRegistryFile,
  retryNative: (input) => platform().workspace.retryRelocationDelivery(input),
  memory: recordWorkspaceArtifactFileRenameInProjectMemory,
  refresh: async (input, callback) => {
    await callback?.(input.workspaceRoot, input.newPath);
    await refreshElectronWorkspaceSessionForPath(input.newPath, input.workspaceRoot);
    if (input.workspaceRoot) notifyGitStatusChanged(input.workspaceRoot);
  },
});
