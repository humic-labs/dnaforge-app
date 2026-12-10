import { open } from 'node:fs/promises';
import type {
  AssemblyAnnotationSearchCacheIndexHit,
  AssemblyAnnotationSearchPayloadFileStatV2,
} from './assembly-annotation-search-cache';

type SearchIndexHit = Pick<
  AssemblyAnnotationSearchCacheIndexHit,
  'payloadPath' | 'payloadSha256' | 'byteCount' | 'fingerprint' | 'payloadIdentity'
>;

export interface SearchIndexFile {
  stat(): Promise<AssemblyAnnotationSearchPayloadFileStatV2>;
  read(
    buffer: Uint8Array,
    byteOffset: number,
    byteLength: number,
    position: number
  ): Promise<{ bytesRead: number }>;
  close(): Promise<void>;
}

export async function openSearchIndexFile(path: string): Promise<SearchIndexFile> {
  const file = await open(path, 'r');
  return {
    stat: () => file.stat({ bigint: true }),
    read: (buffer, byteOffset, byteLength, position) =>
      file.read(buffer, byteOffset, byteLength, position),
    close: () => file.close(),
  };
}

export async function readSearchIndexRange(
  file: SearchIndexFile,
  byteOffset: number,
  byteLength: number,
  kind: string
): Promise<Uint8Array> {
  const bytes = new Uint8Array(byteLength);
  let offset = 0;
  while (offset < byteLength) {
    const result = await file.read(bytes, offset, byteLength - offset, byteOffset + offset);
    if (!Number.isInteger(result.bytesRead) || result.bytesRead <= 0) {
      throw new Error(`${kind} search payload range read was incomplete`);
    }
    offset += result.bytesRead;
  }
  return bytes;
}

function sessionKey(hit: SearchIndexHit): string {
  const identity = hit.payloadIdentity;
  return JSON.stringify([
    hit.payloadPath,
    hit.payloadSha256,
    hit.byteCount,
    hit.fingerprint,
    identity.size,
    identity.mtimeNs,
    identity.ctimeNs,
    identity.ino,
    identity.dev,
  ]);
}

interface Entry<T> {
  key: string;
  session: Promise<T>;
  readers: number;
  retired: boolean;
  idleWaiters: Set<() => void>;
  closing?: Promise<void>;
}

export class SearchIndexSessions<T extends { file: SearchIndexFile }> {
  private readonly resident = new Map<string, Entry<T>>();
  private readonly entries = new Set<Entry<T>>();

  async read<R>(
    hit: SearchIndexHit,
    openSession: () => Promise<T>,
    signal: AbortSignal | undefined,
    query: (session: T) => Promise<R>
  ): Promise<R> {
    const key = sessionKey(hit);
    let entry = this.resident.get(key);
    if (entry) {
      this.resident.delete(key);
    } else {
      entry = { key, session: openSession(), readers: 0, retired: false, idleWaiters: new Set() };
      this.entries.add(entry);
    }
    this.resident.set(key, entry);
    if (this.resident.size > 2) {
      const oldest = this.resident.values().next().value;
      if (oldest) this.retire(oldest);
    }
    entry.readers++;
    try {
      return await query(await entry.session);
    } catch (error) {
      if (!signal?.aborted) this.retire(entry);
      throw error;
    } finally {
      if (--entry.readers === 0 && entry.retired) {
        for (const resolve of entry.idleWaiters) resolve();
        entry.idleWaiters.clear();
        void this.close(entry);
      }
    }
  }

  async dispose(): Promise<void> {
    await Promise.all(
      [...this.entries].map(async (entry) => {
        this.retire(entry);
        if (entry.readers) await new Promise<void>((resolve) => entry.idleWaiters.add(resolve));
        await this.close(entry);
      })
    );
  }

  private retire(entry: Entry<T>): void {
    if (this.resident.get(entry.key) === entry) this.resident.delete(entry.key);
    entry.retired = true;
    if (!entry.readers) void this.close(entry);
  }

  private close(entry: Entry<T>): Promise<void> {
    entry.closing ??= entry.session
      .then(({ file }) => file.close())
      .catch(() => undefined)
      .finally(() => this.entries.delete(entry));
    return entry.closing;
  }
}
