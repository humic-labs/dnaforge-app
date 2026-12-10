import { createPublicationQueue } from '../../shared/publication-queue';

export function createKeyedMutex() {
  return createPublicationQueue();
}
