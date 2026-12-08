import {
  applyWorkspaceMutation,
  defineBlob,
  defineResourceState,
  parseRefName,
  type ApplyMutationResult,
  type OperationId,
  type ResourceId,
  type ResourceState,
  type Result,
  type RevisionGraph,
  type WorkspaceMutation,
  type WorkspacePath,
} from './index';

export function must<Value, ErrorValue>(result: Result<Value, ErrorValue>): Value {
  if (!result.ok) throw new Error(`Expected success, received ${JSON.stringify(result.error)}`);
  return result.value;
}

export const MAIN_REF = must(parseRefName('main'));

export function fileState(contents: string): ResourceState {
  return must(
    defineResourceState({
      layout: 'file',
      resourceKind: 'text.note',
      mediaType: 'text/plain',
      blob: defineBlob(new TextEncoder().encode(contents)),
    })
  );
}

export function createResource(resourceId: ResourceId, path: WorkspacePath, state: ResourceState) {
  return { kind: 'create-resource', resourceId, path, state, origin: { kind: 'created' } } as const;
}

export function mutateFromEmptyHead(
  graph: RevisionGraph,
  operationId: OperationId,
  mutation: WorkspaceMutation
) {
  return applyWorkspaceMutation({
    graph,
    refName: MAIN_REF,
    expectedHead: null,
    operationId,
    mutation,
  });
}

export function mutateAtHead(
  previous: Extract<ApplyMutationResult, { kind: 'changed' }>,
  operationId: OperationId,
  mutation: WorkspaceMutation
) {
  return applyWorkspaceMutation({
    graph: previous.graph,
    refName: MAIN_REF,
    expectedHead: previous.version.id,
    operationId,
    mutation,
  });
}
