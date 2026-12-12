import { createPublicationQueue } from '../../shared/publication-queue';
import { createHash } from 'node:crypto';
import {
  appendFile,
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import {
  CONVERSATION_LEDGER_DIRNAME,
  CONVERSATION_LEDGER_EVENTS_DIRNAME,
  CONVERSATION_LEDGER_MANIFEST_FILENAME,
  CONVERSATION_LEDGER_SCHEMA_VERSION,
} from './constants';
import {
  createConversationLedgerEnvelope,
  createConversationLedgerEventId,
  type ConversationLedgerAppendInput,
  type ConversationLedgerEvent,
} from './envelope';

export interface ConversationLedgerManifestEntry {
  conversation_id: string;
  file_name: string;
  event_count: number;
  last_event_seq: number;
  last_event_at: string | null;
}

export interface ConversationLedgerManifest {
  schema_version: typeof CONVERSATION_LEDGER_SCHEMA_VERSION;
  generated_at: string;
  conversations: ConversationLedgerManifestEntry[];
}

export interface ConversationLedgerWriterOptions {
  rootDir: string;
  now?: () => number;
  eventIdGenerator?: (nowMs: number) => string;
  manifestFlushIntervalMs?: number;
}

const DEFAULT_MANIFEST_FLUSH_INTERVAL_MS = 500;

const STREAMING_DELTA_EVENT_TYPES = new Set([
  'text-delta',
  'reasoning-delta',
  'tool-input-delta',
  'session/update',
]);

function conversationFileName(conversationId: string): string {
  return `${createHash('sha256').update(conversationId).digest('hex')}.jsonl`;
}

async function readLedgerFile(
  path: string,
  repairTail = false
): Promise<ConversationLedgerEvent[]> {
  const file = await open(path, repairTail ? 'r+' : 'r').catch((error: NodeJS.ErrnoException) => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  if (!file) return [];
  try {
    const bytes = await file.readFile();
    const end = bytes.lastIndexOf('\n') + 1;
    if (repairTail && end < bytes.length) await file.truncate(end);
    const events: ConversationLedgerEvent[] = [];
    for (const line of bytes.toString('utf8', 0, end).split('\n')) {
      if (!line.trim()) continue;
      try {
        events.push(JSON.parse(line) as ConversationLedgerEvent);
      } catch {}
    }
    return events;
  } finally {
    await file.close();
  }
}

function summarizeFile(
  events: ConversationLedgerEvent[],
  fileName: string
): ConversationLedgerManifestEntry | undefined {
  if (!events.length) return;
  return {
    conversation_id: events[0].conversation_id,
    file_name: fileName,
    event_count: events.length,
    last_event_seq: events.reduce(
      (max, event) => (event.event_seq > max ? event.event_seq : max),
      0
    ),
    last_event_at: events[events.length - 1].created_at ?? null,
  };
}

function toIso(ms: number): string {
  return new Date(ms).toISOString();
}

const RECENT_CONVERSATION_LIMIT = 128;

export class ConversationLedgerWriter {
  private readonly eventsDir: string;
  private readonly manifestPath: string;
  private readonly now: () => number;
  private readonly eventIdGenerator: (nowMs: number) => string;
  private readonly manifestFlushIntervalMs: number;
  private readonly enqueue = createPublicationQueue();
  private readonly recent = new Map<string, ConversationLedgerManifestEntry>();
  private manifestWriteCounter = 0;
  private manifest: ConversationLedgerManifest | null = null;
  private manifestPersisted = false;
  private manifestDirty = false;
  private lastManifestWriteMs = -Infinity;
  private manifestFlushTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: ConversationLedgerWriterOptions) {
    this.eventsDir = join(options.rootDir, CONVERSATION_LEDGER_EVENTS_DIRNAME);
    this.manifestPath = join(options.rootDir, CONVERSATION_LEDGER_MANIFEST_FILENAME);
    this.now = options.now ?? Date.now;
    this.eventIdGenerator = options.eventIdGenerator ?? createConversationLedgerEventId;
    this.manifestFlushIntervalMs =
      options.manifestFlushIntervalMs ?? DEFAULT_MANIFEST_FLUSH_INTERVAL_MS;
  }

  static defaultRoot(userDataPath: string): string {
    return join(userDataPath, CONVERSATION_LEDGER_DIRNAME);
  }

  getConversationPath(conversationId: string): string {
    return join(this.eventsDir, conversationFileName(conversationId));
  }

  async append(input: ConversationLedgerAppendInput): Promise<ConversationLedgerEvent> {
    return this.enqueue(this.getConversationPath(input.conversation_id), () =>
      this.appendLocked(input)
    );
  }

  async readEvents(conversationId: string): Promise<ConversationLedgerEvent[]> {
    return readLedgerFile(this.getConversationPath(conversationId));
  }

  async rebuildManifest(): Promise<ConversationLedgerManifest> {
    return this.enqueue(this.manifestPath, () => this.rebuildManifestUnlocked());
  }

  async readManifest(): Promise<ConversationLedgerManifest> {
    if (this.manifest) return this.manifest;
    return this.enqueue(this.manifestPath, () => this.readManifestUnlocked());
  }

  async flushManifest(): Promise<void> {
    this.clearManifestFlushTimer();
    await this.enqueue(this.manifestPath, async () => {
      if (!this.manifestDirty || !this.manifest) return;
      await this.writeManifestUnlocked();
    });
  }

  async unlinkConversation(conversationId: string): Promise<void> {
    await this.enqueue(this.getConversationPath(conversationId), async () => {
      await this.ensureDirs();
      await rm(this.getConversationPath(conversationId), { force: true });
      await this.enqueue(this.manifestPath, async () => {
        const manifest = await this.readManifestUnlocked();
        manifest.conversations = manifest.conversations.filter(
          (entry) => entry.conversation_id !== conversationId
        );
        manifest.generated_at = toIso(this.now());
        this.recent.delete(conversationId);
        this.clearManifestFlushTimer();
        await this.writeManifestUnlocked();
      });
    });
  }

  private async rebuildManifestUnlocked(): Promise<ConversationLedgerManifest> {
    await this.ensureDirs();
    this.clearManifestFlushTimer();
    const entries = await readdir(this.eventsDir, { withFileTypes: true });
    const conversations: ConversationLedgerManifestEntry[] = [];
    this.recent.clear();

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.jsonl')) continue;
      const events = await readLedgerFile(join(this.eventsDir, entry.name)).catch(() => []);
      const summary = summarizeFile(events, entry.name);
      if (summary) conversations.push(summary);
    }

    this.manifest = {
      schema_version: CONVERSATION_LEDGER_SCHEMA_VERSION,
      generated_at: toIso(this.now()),
      conversations: conversations.sort((a, b) =>
        a.conversation_id.localeCompare(b.conversation_id)
      ),
    };
    await this.writeManifestUnlocked();
    return this.manifest;
  }

  private async readManifestUnlocked(): Promise<ConversationLedgerManifest> {
    if (this.manifest) return this.manifest;
    try {
      const parsed = JSON.parse(
        await readFile(this.manifestPath, 'utf8')
      ) as ConversationLedgerManifest;
      if (
        parsed?.schema_version === CONVERSATION_LEDGER_SCHEMA_VERSION &&
        Array.isArray(parsed.conversations)
      ) {
        this.manifest = parsed;
        this.manifestPersisted = true;
        return parsed;
      }
    } catch {}
    return this.rebuildManifestUnlocked();
  }

  private async appendLocked(
    input: ConversationLedgerAppendInput
  ): Promise<ConversationLedgerEvent> {
    await this.ensureDirs();
    await this.readManifest();
    const id = input.conversation_id;
    const fileName = conversationFileName(id);
    const path = join(this.eventsDir, fileName);
    const previous =
      this.recent.get(id) ?? summarizeFile(await readLedgerFile(path, true), fileName);
    const nowMs = this.now();
    const event = createConversationLedgerEnvelope(input, {
      event_id: this.eventIdGenerator(nowMs),
      event_seq: (previous?.last_event_seq ?? 0) + 1,
      created_at: toIso(nowMs),
    });
    this.recent.delete(id);
    await appendFile(path, `${JSON.stringify(event)}\n`, { mode: 0o600 });
    const next: ConversationLedgerManifestEntry = {
      conversation_id: id,
      file_name: fileName,
      event_count: (previous?.event_count ?? 0) + 1,
      last_event_seq: event.event_seq,
      last_event_at: event.created_at,
    };
    this.recent.set(id, next);
    if (this.recent.size > RECENT_CONVERSATION_LIMIT) {
      this.recent.delete(this.recent.keys().next().value!);
    }
    await this.enqueue(this.manifestPath, async () => {
      const manifest = await this.readManifestUnlocked();
      const index = manifest.conversations.findIndex((entry) => entry.conversation_id === id);
      if (index >= 0) {
        manifest.conversations[index] = next;
      } else {
        manifest.conversations.push(next);
        manifest.conversations.sort((a, b) => a.conversation_id.localeCompare(b.conversation_id));
      }
      const nowMs = this.now();
      manifest.generated_at = toIso(nowMs);
      this.manifestDirty = true;

      const isStreamingDelta = STREAMING_DELTA_EVENT_TYPES.has(event.stream_event_type);
      const shouldFlushImmediately =
        this.manifestFlushIntervalMs <= 0 ||
        !this.manifestPersisted ||
        (!isStreamingDelta &&
          (index < 0 || nowMs - this.lastManifestWriteMs >= this.manifestFlushIntervalMs));

      if (shouldFlushImmediately) {
        this.clearManifestFlushTimer();
        await this.writeManifestUnlocked();
      } else {
        this.scheduleManifestFlush();
      }
    });
    return event;
  }

  private scheduleManifestFlush(): void {
    if (this.manifestFlushTimer !== null) return;
    this.manifestFlushTimer = setTimeout(() => {
      void this.flushManifest().catch(() => undefined);
    }, this.manifestFlushIntervalMs);
    this.manifestFlushTimer.unref?.();
  }

  private clearManifestFlushTimer(): void {
    if (this.manifestFlushTimer === null) return;
    clearTimeout(this.manifestFlushTimer);
    this.manifestFlushTimer = null;
  }

  private async ensureDirs(): Promise<void> {
    await mkdir(this.eventsDir, { recursive: true, mode: 0o700 });
  }

  private async writeManifestUnlocked(): Promise<void> {
    if (!this.manifest) return;
    await this.ensureDirs();
    this.manifestWriteCounter += 1;
    const tempPath = `${this.manifestPath}.${process.pid}.${this.manifestWriteCounter}.tmp`;
    await writeFile(tempPath, `${JSON.stringify(this.manifest, null, 2)}\n`, {
      encoding: 'utf8',
      mode: 0o600,
    });
    await rename(tempPath, this.manifestPath);
    this.manifestPersisted = true;
    this.manifestDirty = false;
    this.lastManifestWriteMs = this.now();
  }
}

let defaultWriterPromise: Promise<ConversationLedgerWriter> | null = null;

export function getDefaultConversationLedgerWriter(): Promise<ConversationLedgerWriter> {
  if (!defaultWriterPromise) {
    defaultWriterPromise = (async () => {
      const { app } = await import('electron');
      return new ConversationLedgerWriter({
        rootDir: ConversationLedgerWriter.defaultRoot(app.getPath('userData')),
      });
    })().catch((error) => {
      defaultWriterPromise = null;
      throw error;
    });
  }
  return defaultWriterPromise;
}

export async function appendConversationLedgerShadowEvent(
  input: ConversationLedgerAppendInput
): Promise<ConversationLedgerEvent | null> {
  try {
    return await (await getDefaultConversationLedgerWriter()).append(input);
  } catch (error) {
    console.warn('[ConversationLedger] Shadow append failed:', error);
    return null;
  }
}

export async function unlinkConversationLedgerShadow(conversationId: string): Promise<void> {
  try {
    await (await getDefaultConversationLedgerWriter()).unlinkConversation(conversationId);
  } catch (error) {
    console.warn('[ConversationLedger] Shadow unlink failed:', error);
  }
}
