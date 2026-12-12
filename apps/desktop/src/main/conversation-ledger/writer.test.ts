import { writeFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { temporaryDirectoryFixtureSync } from '../../test/fixtures/temporary-directories';
import { CONVERSATION_LEDGER_SHADOW } from './constants';
import { serializeLedgerPayload } from './serialize';
import { ConversationLedgerWriter } from './writer';

function tempRoot(): string {
  return makeTemporaryDirectory('conversation-ledger-');
}

const makeTemporaryDirectory = temporaryDirectoryFixtureSync();

describe('conversation ledger shadow contract', () => {
  it('keeps the temporary shadow banner and read-cutover exit criterion visible', () => {
    expect(CONVERSATION_LEDGER_SHADOW).toContain('TEMPORARY SHADOW PHASE');
    expect(CONVERSATION_LEDGER_SHADOW).toContain('FUTURE source of truth');
    expect(CONVERSATION_LEDGER_SHADOW).toContain('LEGACY');
    expect(CONVERSATION_LEDGER_SHADOW).toContain(
      'Read-cutover requires offline projection parity.'
    );
  });
});

describe('serializeLedgerPayload', () => {
  it('turns non-JSON SDK payload shapes into JSON-safe values', () => {
    const circular: Record<string, unknown> = { ok: true };
    circular.self = circular;
    const payload = serializeLedgerPayload({
      raw: circular,
      fn: function providerChunk() {},
      amount: 12n,
      bytes: new Uint8Array([1, 2, 3]),
      nan: Number.NaN,
    });

    expect(() => JSON.stringify(payload)).not.toThrow();
    expect(payload).toMatchObject({
      fn: { __conversation_ledger_type: 'function', name: 'providerChunk' },
      amount: { __conversation_ledger_type: 'bigint', value: '12' },
      bytes: { __conversation_ledger_type: 'typed_array', name: 'Uint8Array' },
      nan: { __conversation_ledger_type: 'non_finite_number', value: 'NaN' },
    });
  });
});

describe('ConversationLedgerWriter', () => {
  it('bounds recent conversations and resumes an evicted log from disk', async () => {
    const writer = new ConversationLedgerWriter({
      rootDir: tempRoot(),
      manifestFlushIntervalMs: 60_000,
    });
    const append = (id: string) =>
      writer.append({
        conversation_id: id,
        source: 'system',
        provider: null,
        model: null,
        stream_event_type: 'text-delta',
        payload: {},
      });
    for (let index = 0; index < 128; index++) await append(String(index));
    await append('0');
    await append('overflow');
    const recent = Reflect.get(writer, 'recent') as Map<string, unknown>;
    expect(recent.size).toBe(128);
    expect(recent.has('0')).toBe(true);
    expect(recent.has('1')).toBe(false);
    writeFileSync(writer.getConversationPath('1'), '{"partial":', { flag: 'a' });
    expect((await append('1')).event_seq).toBe(2);
    expect((await writer.readEvents('1')).map((event) => event.event_seq)).toEqual([1, 2]);
    await writer.flushManifest();
  });

  it('serializes appends per conversation and assigns monotonic event_seq', async () => {
    let now = 1_000;
    const writer = new ConversationLedgerWriter({
      rootDir: tempRoot(),
      now: () => now++,
      eventIdGenerator: (ms) => `event-${ms}`,
    });

    const events = await Promise.all([
      writer.append({
        conversation_id: 'conv-a',
        source: 'cli:codex',
        provider: 'codex-sdk',
        model: 'gpt-5-codex',
        stream_event_type: 'item.completed',
        payload: { sequence: 0, providerItemId: 'item-1' },
      }),
      writer.append({
        conversation_id: 'conv-a',
        source: 'cli:codex',
        provider: 'codex-sdk',
        model: 'gpt-5-codex',
        stream_event_type: 'item.completed',
        payload: { sequence: 0, providerItemId: 'item-2' },
      }),
    ]);

    expect(events.map((event) => event.event_seq)).toEqual([1, 2]);
    expect(events.map((event) => event.item_id)).toEqual(['item-1', 'item-2']);
    await expect(writer.readEvents('conv-a')).resolves.toHaveLength(2);
    await expect(writer.readManifest()).resolves.toMatchObject({
      conversations: [
        expect.objectContaining({
          conversation_id: 'conv-a',
          event_count: 2,
          last_event_seq: 2,
        }),
      ],
    });
  });

  it('serializes manifest updates across concurrent conversations', async () => {
    let now = 2_000;
    const writer = new ConversationLedgerWriter({
      rootDir: tempRoot(),
      now: () => now++,
      eventIdGenerator: (ms) => `event-${ms}`,
    });
    const conversationIds = Array.from({ length: 24 }, (_, index) => `conv-${index}`);

    await Promise.all(
      conversationIds.map((conversationId) =>
        writer.append({
          conversation_id: conversationId,
          source: 'provider:vercel',
          provider: 'anthropic',
          model: 'claude-sonnet',
          stream_event_type: 'text-delta',
          payload: { text: conversationId },
        })
      )
    );

    const manifest = await writer.readManifest();
    expect(manifest.conversations.map((entry) => entry.conversation_id)).toEqual(
      [...conversationIds].sort((a, b) => a.localeCompare(b))
    );
    expect(manifest.conversations.every((entry) => entry.event_count === 1)).toBe(true);
    await Promise.all(
      conversationIds.map((conversationId) =>
        expect(writer.readEvents(conversationId)).resolves.toHaveLength(1)
      )
    );
  });

  it('discards a torn trailing line on read and rebuilds the manifest by scanning files', async () => {
    const root = tempRoot();
    const writer = new ConversationLedgerWriter({
      rootDir: root,
      now: () => 10_000,
      eventIdGenerator: () => 'event-complete',
    });
    const complete = await writer.append({
      conversation_id: 'conv-torn',
      source: 'provider:vercel',
      provider: 'anthropic',
      model: 'claude-sonnet',
      stream_event_type: 'text-delta',
      payload: { text: 'hello' },
    });
    writeFileSync(writer.getConversationPath('conv-torn'), '{"partial":', { flag: 'a' });

    const manifestPath = join(root, 'manifest.json');
    const lastFlushedManifest = await readFile(manifestPath);
    const events = await writer.readEvents('conv-torn');
    expect(events).toEqual([complete]);

    const manifest = await writer.rebuildManifest();
    expect(manifest.conversations).toEqual([
      expect.objectContaining({
        conversation_id: 'conv-torn',
        event_count: 1,
        last_event_seq: 1,
      }),
    ]);

    writeFileSync(manifestPath, lastFlushedManifest);
    const restarted = new ConversationLedgerWriter({ rootDir: root });
    const next = await restarted.append({
      ...complete,
      payload: { text: 'survived restart' },
    });
    expect(next.event_seq).toBe(2);
    await expect(restarted.readEvents('conv-torn')).resolves.toEqual([complete, next]);
    expect((await restarted.readManifest()).conversations[0].event_count).toBe(2);
    await restarted.flushManifest();
  });

  it('unlinks a conversation ledger file and removes it from the manifest', async () => {
    const root = tempRoot();
    const writer = new ConversationLedgerWriter({
      rootDir: root,
      eventIdGenerator: () => 'event-delete',
    });
    await writer.append({
      conversation_id: 'conv-delete',
      source: 'system',
      provider: null,
      model: null,
      stream_event_type: 'test',
      payload: {},
    });

    await writer.unlinkConversation('conv-delete');

    await expect(writer.readEvents('conv-delete')).resolves.toEqual([]);
    const manifest = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8')) as {
      conversations: unknown[];
    };
    expect(manifest.conversations).toEqual([]);
  });

  it('batches manifest disk writes across streaming deltas and flushes on demand', async () => {
    const root = tempRoot();
    let now = 5_000;
    const writer = new ConversationLedgerWriter({
      rootDir: root,
      now: () => now++,
      eventIdGenerator: (ms) => `event-${ms}`,
      manifestFlushIntervalMs: 60_000,
    });

    for (let i = 0; i < 40; i++) {
      await writer.append({
        conversation_id: 'conv-stream',
        source: 'provider:vercel',
        provider: 'anthropic',
        model: 'claude-sonnet',
        stream_event_type: 'text-delta',
        payload: { text: `tok-${i}` },
      });
    }

    expect(Reflect.get(writer, 'manifestWriteCounter')).toBe(1);
    const inMemory = await writer.readManifest();
    expect(inMemory.conversations[0]).toMatchObject({
      conversation_id: 'conv-stream',
      event_count: 40,
      last_event_seq: 40,
    });

    await writer.flushManifest();
    expect(Reflect.get(writer, 'manifestWriteCounter')).toBe(2);
    const onDisk = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8')) as {
      conversations: Array<{
        conversation_id: string;
        event_count: number;
        last_event_seq: number;
      }>;
    };
    expect(onDisk.conversations[0]).toMatchObject({
      conversation_id: 'conv-stream',
      event_count: 40,
      last_event_seq: 40,
    });
  });

  it('skips corrupt JSONL lines on readEvents instead of failing', async () => {
    const writer = new ConversationLedgerWriter({
      rootDir: tempRoot(),
      now: () => 20_000,
      eventIdGenerator: (ms) => `event-${ms}`,
    });
    const first = await writer.append({
      conversation_id: 'conv-corrupt',
      source: 'provider:vercel',
      provider: 'anthropic',
      model: 'claude-sonnet',
      stream_event_type: 'text-delta',
      payload: { text: 'first' },
    });
    writeFileSync(writer.getConversationPath('conv-corrupt'), '{not-valid-json\n', { flag: 'a' });
    const second = await writer.append({
      conversation_id: 'conv-corrupt',
      source: 'provider:vercel',
      provider: 'anthropic',
      model: 'claude-sonnet',
      stream_event_type: 'text-delta',
      payload: { text: 'second' },
    });

    await expect(writer.readEvents('conv-corrupt')).resolves.toEqual([first, second]);
  });
});
