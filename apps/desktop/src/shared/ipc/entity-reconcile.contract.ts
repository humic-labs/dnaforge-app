import { defineGroup, invoke } from './contract';

export type WorkspaceEntityConflictReason =
  | 'unknown-base'
  | 'projection-only'
  | 'both-changed'
  | 'projection-write-diverged';

export interface WorkspaceEntityReconcileRequest {
  workspaceRoot: string;
  candidatePaths?: readonly string[];
  mutationToken?: string;
  acceptedPaths?: readonly string[];
}

export interface WorkspaceEntityReconcileResponse {
  scanned: number;
  reconciled: number;
  conflicts: number;
  conflictDetails?: Array<{
    id: string;
    path: string;
    reason: WorkspaceEntityConflictReason;
  }>;
  errors: Array<{ path: string; message: string }>;
  updatedNotebooks?: string[];
}

export const entityReconcileContract = defineGroup('entityReconcile', {
  reconcileWorkspace: invoke<
    [request: WorkspaceEntityReconcileRequest],
    WorkspaceEntityReconcileResponse
  >(),
});
