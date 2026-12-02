import { createHostedMemoryDb, type HostedMemoryDbSnapshot } from './memory-db';

const CHAT_TABLES = new Set([
  'conversations',
  'messages',
  'chat_turns',
  'chat_composer_drafts',
  'chat_message_queue',
  'agent_structured_outputs',
  'entity_references',
  'entity_reference_revisions',
  'message_references',
  'message_attachments',
]);

export function isHostedChatSql(sql: string): boolean {
  const table =
    /\b(?:FROM|INTO|UPDATE|TABLE(?:\s+IF\s+NOT\s+EXISTS)?)\s+(?:["`[]?[a-z_]+["`\]]?\s*\.\s*)?["`[]?([a-z_]+)/iu.exec(
      sql
    );
  return Boolean(table && CHAT_TABLES.has(table[1].toLowerCase()));
}

type MemoryDb = ReturnType<typeof createHostedMemoryDb>;
type ChatDb = Pick<
  MemoryDb,
  | 'execute'
  | 'select'
  | 'createChatTurnWithUserMessage'
  | 'commitChatTurnTerminalState'
  | 'createEntityReference'
  | 'updateEntityReference'
  | 'deleteEntityReference'
  | 'setEntityReferenceWorkspaceRootPathIfMissing'
  | 'recordEntityReferenceRevision'
> & {
  deleteConversation(id: string): Promise<void>;
  deleteMessage(id: string): Promise<void>;
  toggleConversationPinned(
    id: string
  ): Promise<{ status: 'updated' | 'missing' | 'not_applied' | 'not_attested'; pinned: boolean }>;
  addMessage(message: import('../shared/chat-turn-ipc').ChatMessageIpcRow): Promise<void>;
  setMessageReferences(messageId: string, referenceIds: string[]): Promise<void>;
};
interface StoredChat {
  version: 1;
  state: HostedMemoryDbSnapshot;
}

const factoryLocks = new WeakMap<IDBFactory, Map<string, Promise<void>>>();

function abortTransaction(transaction: IDBTransaction): void {
  try {
    transaction.abort();
  } catch {}
}

function withInProcessChatLock<T>(
  factory: IDBFactory,
  key: string,
  operation: () => Promise<T>
): Promise<T> {
  let queues = factoryLocks.get(factory);
  if (!queues) {
    queues = new Map();
    factoryLocks.set(factory, queues);
  }
  const previous = queues.get(key) ?? Promise.resolve();
  const result = previous.then(operation, operation);
  const nextTail = result.then(
    () => undefined,
    () => undefined
  );
  queues.set(key, nextTail);
  void nextTail.finally(() => {
    if (queues?.get(key) === nextTail) queues.delete(key);
  });
  return result;
}

function withChatAccountLock<T>(
  factory: IDBFactory,
  dbName: string,
  accountId: string,
  operation: () => Promise<T>
): Promise<T> {
  const key = JSON.stringify([dbName, accountId]);
  return withInProcessChatLock(factory, key, () => {
    if (globalThis.navigator?.locks?.request) {
      return globalThis.navigator.locks.request(`dnaforge-chat:${dbName}:${accountId}`, operation);
    }
    return operation();
  });
}

function readStoredChat(db: IDBDatabase, accountId: string): Promise<StoredChat | undefined> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('accounts', 'readonly');
    const request = transaction.objectStore('accounts').get(accountId);
    let result: StoredChat | undefined;
    request.onsuccess = () => {
      result = request.result as StoredChat | undefined;
    };
    request.onerror = () => reject(request.error);
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('Browser chat read was interrupted.'));
    transaction.onerror = () => reject(transaction.error);
  });
}

function writeStoredChat(
  db: IDBDatabase,
  accountId: string,
  value: StoredChat,
  assertAccount: () => void
): Promise<void> {
  return new Promise((resolve, reject) => {
    const transaction = db.transaction('accounts', 'readwrite', { durability: 'strict' });
    let failure: unknown;
    try {
      assertAccount();
      transaction.objectStore('accounts').put(value, accountId);
    } catch (error) {
      failure = error;
      abortTransaction(transaction);
    }
    transaction.oncomplete = () => {
      try {
        assertAccount();
        resolve();
      } catch (error) {
        reject(error);
      }
    };
    transaction.onabort = () =>
      reject(failure ?? transaction.error ?? new Error('Browser chat save was interrupted.'));
    transaction.onerror = () => reject(failure ?? transaction.error);
  });
}

function assertConversationOwners(snapshot: HostedMemoryDbSnapshot): void {
  const tables = new Map(snapshot.tables);
  const conversations = new Set<unknown>((tables.get('conversations') ?? []).map((row) => row.id));
  for (const table of ['messages', 'chat_turns']) {
    for (const row of tables.get(table) ?? []) {
      if (!conversations.has(row.conversation_id)) {
        throw new Error('The conversation does not belong to the current account.');
      }
    }
  }
}

export function createHostedDurableChatDb(options: {
  getAccountId: () => string | null;
  factory?: IDBFactory | null;
  name?: string;
}): ChatDb {
  const factory = options.factory === undefined ? globalThis.indexedDB : options.factory;
  const dbName = options.name ?? 'dnaforge-hosted-chat-v1';
  let opened: Promise<IDBDatabase> | null = null;

  function open(): Promise<IDBDatabase> {
    if (!factory) return Promise.reject(new Error('Durable browser chat storage is unavailable.'));
    if (opened) return opened;
    const opening = new Promise<IDBDatabase>((resolve, reject) => {
      let settled = false;
      const fail = (error: unknown) => {
        if (settled) return;
        settled = true;
        if (opened === opening) opened = null;
        reject(error);
      };
      const request = factory.open(dbName, 1);
      request.onupgradeneeded = () => {
        if (!request.result.objectStoreNames.contains('accounts')) {
          request.result.createObjectStore('accounts');
        }
      };
      request.onsuccess = () => {
        const db = request.result;
        if (settled) {
          db.close();
          return;
        }
        settled = true;
        db.onversionchange = () => {
          db.close();
          if (opened === opening) opened = null;
        };
        db.onclose = () => {
          if (opened === opening) opened = null;
        };
        resolve(db);
      };
      request.onerror = () => {
        fail(request.error ?? new Error('Browser chat storage could not be opened.'));
      };
      request.onblocked = () => {
        fail(new Error('Browser chat storage is blocked by another tab.'));
      };
    });
    opened = opening;
    return opening;
  }

  async function run<T>(write: boolean, work: (db: MemoryDb) => Promise<T>): Promise<T> {
    const accountId = options.getAccountId();
    if (!accountId) {
      if (write) throw new Error('Sign in before saving a browser conversation.');
      return work(createHostedMemoryDb());
    }
    const assertAccount = () => {
      if (options.getAccountId() !== accountId)
        throw new Error('The account changed while accessing browser chat storage.');
    };
    if (!factory) throw new Error('Durable browser chat storage is unavailable.');
    return withChatAccountLock(factory, dbName, accountId, async () => {
      const db = await open();
      assertAccount();
      const saved = await readStoredChat(db, accountId);
      assertAccount();
      if (
        saved &&
        (saved.version !== 1 ||
          !Array.isArray(saved.state?.tables) ||
          !Array.isArray(saved.state.autoincrement))
      ) {
        throw new Error('Saved browser chat storage has an unsupported format.');
      }
      const memory = createHostedMemoryDb(saved?.state);
      const result = await work(memory);
      assertAccount();
      if (write) {
        const snapshot = memory.snapshot();
        assertConversationOwners(snapshot);
        await writeStoredChat(db, accountId, { version: 1, state: snapshot }, assertAccount);
      }
      return result;
    });
  }

  return {
    createEntityReference: (row) => run(true, (db) => db.createEntityReference(row)),
    updateEntityReference: (id, updates) =>
      run(true, (db) => db.updateEntityReference(id, updates)),
    deleteEntityReference: (id) => run(true, (db) => db.deleteEntityReference(id)),
    setEntityReferenceWorkspaceRootPathIfMissing: (id, root) =>
      run(true, (db) => db.setEntityReferenceWorkspaceRootPathIfMissing(id, root)),
    recordEntityReferenceRevision: (input) =>
      run(true, (db) => db.recordEntityReferenceRevision(input)),
    execute: (sql, params) => run(true, (db) => db.execute(sql, params)),
    select: <T>(sql: string, params?: Parameters<MemoryDb['execute']>[1]) =>
      run(false, (db) => db.select<T>(sql, params)),
    createChatTurnWithUserMessage: (input) =>
      run(true, (db) => db.createChatTurnWithUserMessage(input)),
    commitChatTurnTerminalState: (input) =>
      run(true, (db) => db.commitChatTurnTerminalState(input)),
    deleteMessage: (id) =>
      run(true, async (db) => {
        if (!id.trim()) throw new Error('Message id is required.');
        await db.execute('DELETE FROM message_references WHERE message_id = ?', [id]);
        await db.execute('DELETE FROM message_attachments WHERE message_id = ?', [id]);
        await db.execute('DELETE FROM messages WHERE id = ?', [id]);
      }),
    deleteConversation: (id) =>
      run(true, async (db) => {
        if (!id.trim()) throw new Error('Conversation id is required.');
        const messages = await db.select<Array<{ id: string }>>(
          'SELECT id FROM messages WHERE conversation_id = ?',
          [id]
        );
        for (const message of messages) {
          await db.execute('DELETE FROM message_references WHERE message_id = ?', [message.id]);
          await db.execute('DELETE FROM message_attachments WHERE message_id = ?', [message.id]);
        }
        const turns = await db.select<Array<{ id: string }>>(
          'SELECT id FROM chat_turns WHERE conversation_id = ?',
          [id]
        );
        for (const turn of turns) {
          await db.execute('DELETE FROM agent_structured_outputs WHERE turn_id = ?', [turn.id]);
        }
        await db.execute('DELETE FROM chat_composer_drafts WHERE conversation_id = ?', [id]);
        await db.execute('DELETE FROM chat_message_queue WHERE conversation_id = ?', [id]);
        await db.execute('DELETE FROM messages WHERE conversation_id = ?', [id]);
        await db.execute('DELETE FROM chat_turns WHERE conversation_id = ?', [id]);
        await db.execute('DELETE FROM conversations WHERE id = ?', [id]);
      }),
    toggleConversationPinned: (id: string) =>
      run(true, async (db) => {
        if (!id.trim()) throw new Error('Conversation id is required.');
        const rows = await db.select<Array<{ pinned: number }>>(
          'SELECT pinned FROM conversations WHERE id = ?',
          [id]
        );
        if (rows.length === 0) return { status: 'missing' as const, pinned: false };
        const newPinned = rows[0].pinned === 1 ? 0 : 1;
        const result = await db.execute('UPDATE conversations SET pinned = ? WHERE id = ?', [
          newPinned,
          id,
        ]);
        return {
          status:
            result?.changes === 1
              ? ('updated' as const)
              : result?.changes === 0
                ? ('not_applied' as const)
                : ('not_attested' as const),
          pinned: newPinned === 1,
        };
      }),
    addMessage: (message: import('../shared/chat-turn-ipc').ChatMessageIpcRow) =>
      run(true, async (db) => {
        await db.execute(
          'INSERT INTO messages (id, conversation_id, turn_id, role, content, tool_name, tool_call_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [
            message.id,
            message.conversation_id,
            message.turn_id ?? null,
            message.role,
            message.content,
            message.tool_name,
            message.tool_call_id,
            message.created_at,
          ]
        );
        await db.execute('UPDATE conversations SET updated_at = ? WHERE id = ?', [
          Date.now(),
          message.conversation_id,
        ]);
      }),
    setMessageReferences: (messageId: string, referenceIds: string[]) =>
      run(true, async (db) => {
        if (!messageId.trim()) throw new Error('Message id is required.');
        await db.execute('DELETE FROM message_references WHERE message_id = ?', [messageId]);
        for (let i = 0; i < referenceIds.length; i++) {
          await db.execute(
            'INSERT INTO message_references (message_id, reference_id, position) VALUES (?, ?, ?)',
            [messageId, referenceIds[i], i]
          );
        }
      }),
  };
}
