import { createPublicationQueue } from '../../../shared/publication-queue';

const queueHistoryAccess = createPublicationQueue();

export function withAlignmentHistoryAccess<T>(
  sourcePath: string,
  action: () => Promise<T>
): Promise<T> {
  if (!sourcePath.startsWith('/hosted/')) return action();
  return queueHistoryAccess(sourcePath, action);
}
