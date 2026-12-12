export function enqueueWorkingCopyOperation<T>(
  copy: { tail: Promise<unknown> },
  operation: () => Promise<T>
): Promise<T> {
  const pending = copy.tail.then(operation);
  copy.tail = pending.then(
    () => undefined,
    () => undefined
  );
  return pending;
}

export class DocumentRequestReceipts<T extends object> extends Map<string, T & { bytes?: number }> {
  private retainedBytes = 0;

  constructor(
    private readonly maxBytes: number,
    private readonly maxEntries = Infinity
  ) {
    super();
  }

  track(id: string, entry: T): T & { bytes?: number } {
    this.set(id, entry);
    return entry;
  }

  settle(entry: T & { bytes?: number }, retained: unknown): void {
    entry.bytes = Buffer.byteLength(JSON.stringify(retained));
    this.retainedBytes += entry.bytes;
    for (const [id, candidate] of this) {
      if (this.retainedBytes <= this.maxBytes && this.size <= this.maxEntries) break;
      if (candidate.bytes === undefined) continue;
      this.delete(id);
      this.retainedBytes -= candidate.bytes;
    }
  }
}
