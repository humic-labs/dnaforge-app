import { serveSingleWorkerRequest, type SingleWorkerReply } from './single-request-worker';
import { parseAndValidateDesktopSyncLatestResponse } from './workspace-sync-latest-worker-job';

function parseLatest(bytes: Uint8Array) {
  return { latest: parseAndValidateDesktopSyncLatestResponse(bytes) };
}

export type WorkspaceSyncLatestWorkerResponse = SingleWorkerReply<ReturnType<typeof parseLatest>>;

serveSingleWorkerRequest('Workspace sync latest', parseLatest);
