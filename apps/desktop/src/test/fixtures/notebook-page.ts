import type { Page } from '../../features/page/types';
import type { NotebookPageRow } from '../../shared/notebook-projection';

export function cachedNotebookPage(
  id: string,
  title: string,
  createdAt: number,
  {
    content = { type: 'doc', content: [] },
    updatedAt = createdAt,
  }: {
    content?: Page['content'];
    updatedAt?: number;
  } = {}
): Page {
  return {
    id,
    title,
    content,
    date: null,
    createdAt: new Date(createdAt),
    updatedAt: new Date(updatedAt),
  };
}

export function storedNotebookPage(
  id: string,
  title: string,
  createdAt: number,
  {
    content = JSON.stringify({ type: 'doc', content: [] }),
    updatedAt = createdAt,
  }: {
    content?: string;
    updatedAt?: number;
  } = {}
) {
  return {
    id,
    title,
    content,
    date: null,
    created_at: createdAt,
    updated_at: updatedAt,
  } satisfies NotebookPageRow;
}
