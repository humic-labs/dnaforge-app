import type { TabType } from './types';

export type OpenStrategy =
  | { kind: 'focused' }
  | { kind: 'smart' }
  | { kind: 'panel'; panelId: string };

export type DocumentContentState = 'ready' | 'loading' | 'missing' | 'error';

export type PresentedDocument = {
  status: 'presented';
  tabId: string;
  panelId: string;
  tabType: TabType;
  disposition: 'created' | 'reused';
  content: DocumentContentState;
};

export type DocumentOpenResult =
  | PresentedDocument
  | { status: 'cancelled'; reason: string }
  | { status: 'blocked' | 'unsupported' | 'failed'; message: string };

export const cancelledDocumentOpen = (): DocumentOpenResult => ({
  status: 'cancelled',
  reason: 'The opening request was cancelled.',
});

export function presentedTabId(result: DocumentOpenResult): string | null {
  return result.status === 'presented' ? result.tabId : null;
}

export class PendingDocumentOpen<Options extends { signal?: AbortSignal }> {
  promise: Promise<DocumentOpenResult> = Promise.resolve(cancelledDocumentOpen());
  emptyController = new AbortController();
  abandoned = false;
  private readonly consumers = new Map<symbol, Options>();

  constructor(public started: boolean) {}

  firstConsumer(): Options | undefined {
    return this.consumers.values().next().value;
  }

  consume(options: Options): Promise<DocumentOpenResult> {
    const { signal } = options;
    if (signal?.aborted) return Promise.resolve(cancelledDocumentOpen());
    if (this.abandoned) {
      if (this.started) return this.promise.then(() => cancelledDocumentOpen());
      this.abandoned = false;
      this.emptyController = new AbortController();
    }
    const consumer = Symbol('document-open-consumer');
    this.consumers.set(consumer, options);
    return new Promise((resolve, reject) => {
      let settled = false;
      const finish = (callback: () => void): void => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', abort);
        this.consumers.delete(consumer);
        if (this.consumers.size === 0 && !this.abandoned) {
          this.abandoned = true;
          this.emptyController.abort();
        }
        callback();
      };
      const abort = (): void => finish(() => resolve(cancelledDocumentOpen()));
      signal?.addEventListener('abort', abort, { once: true });
      if (signal?.aborted) {
        abort();
        return;
      }
      this.promise.then(
        (value) => finish(() => resolve(value)),
        (error: unknown) => finish(() => reject(error))
      );
    });
  }
}
