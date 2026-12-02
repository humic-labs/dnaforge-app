import type { NotebookDocumentSnapshot } from '../../shared/notebook-document';

const projections = new Set<(snapshot: NotebookDocumentSnapshot) => void>();
const evictionListeners = new Set<(pageIds: readonly string[]) => void>();

export function subscribeNotebookDocumentProjection(
  projection: (snapshot: NotebookDocumentSnapshot) => void
): () => void {
  projections.add(projection);
  return () => {
    projections.delete(projection);
  };
}

export function projectNotebookDocumentSnapshot(snapshot: NotebookDocumentSnapshot): void {
  for (const projection of projections) projection(snapshot);
}

export function subscribeNotebookDocumentEviction(
  listener: (pageIds: readonly string[]) => void
): () => void {
  evictionListeners.add(listener);
  return () => {
    evictionListeners.delete(listener);
  };
}

export function notifyNotebookDocumentEviction(pageIds: readonly string[]): void {
  if (pageIds.length === 0) return;
  for (const listener of evictionListeners) listener(pageIds);
}
