import { randomUUID } from 'node:crypto';

type SaveReceipt<T> =
  | { state: 'pending'; pending: Promise<T> }
  | { state: 'saved'; snapshot: T }
  | { state: 'failed'; failure: unknown };

export class CapturedDocumentSaves<T> extends Map<string, SaveReceipt<T>> {
  capture(
    start: () => Promise<T>,
    retain: (snapshot: T) => T,
    limitError: (message: string) => Error
  ) {
    if (this.size >= 256) {
      const settled = [...this].find(([, receipt]) => receipt.state !== 'pending');
      if (!settled) throw limitError('Wait for the captured saves before starting another.');
      this.delete(settled[0]);
    }
    const id = randomUUID();
    const pending = start();
    this.set(id, { state: 'pending', pending });
    void pending.then(
      (snapshot) => this.set(id, { state: 'saved', snapshot: retain(snapshot) }),
      (failure) => this.set(id, { state: 'failed', failure })
    );
    return id;
  }
}
