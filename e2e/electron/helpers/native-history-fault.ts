import type { ElectronApplication } from '@playwright/test';

type HistoryFault = 'rename-abort' | 'pin-abort' | 'pin-ignore' | 'delete-abort';

export async function setNativeHistoryFault(
  application: ElectronApplication,
  conversationId: string,
  fault: HistoryFault,
  enabled: boolean
): Promise<void> {
  if (!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(conversationId))
    throw new Error('The history fault requires the isolated conversation UUID.');
  await application.evaluate(
    async ({ app }, input) => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      const runtime = process as typeof process & { getBuiltinModule(id: string): unknown };
      const { createRequire } = runtime.getBuiltinModule('module') as typeof import('node:module');
      const { join } = runtime.getBuiltinModule('path') as typeof import('node:path');
      const Database = createRequire(join(app.getAppPath(), 'package.json'))(
        'better-sqlite3'
      ) as typeof import('better-sqlite3');
      const database = new Database(join(app.getPath('userData'), 'dnaforge.db'), {
        fileMustExist: true,
      });
      const operations = {
        'rename-abort': ['UPDATE OF title', "RAISE(ABORT, 'Synthetic H1 rename rejected')"],
        'pin-abort': ['UPDATE OF pinned', "RAISE(ABORT, 'Synthetic H1 pin rejected')"],
        'pin-ignore': ['UPDATE OF pinned', 'RAISE(IGNORE)'],
        'delete-abort': ['DELETE', "RAISE(ABORT, 'Synthetic H1 delete rejected')"],
      } as const;
      const [operation, refusal] = operations[input.fault];
      const name = `e2e4268_${input.fault.replaceAll('-', '_')}_${input.conversationId.replaceAll('-', '')}`;
      try {
        if (input.enabled) {
          if (
            !database.prepare('SELECT id FROM conversations WHERE id = ?').get(input.conversationId)
          )
            throw new Error('The history fault conversation is absent from the native profile.');
          database.exec(`CREATE TRIGGER ${name} BEFORE ${operation} ON conversations
          WHEN OLD.id = '${input.conversationId}' BEGIN SELECT ${refusal}; END`);
        } else {
          database.exec(`DROP TRIGGER ${name}`);
        }
        const present = database
          .prepare('SELECT name FROM sqlite_master WHERE type = ? AND name = ?')
          .get('trigger', name);
        if (Boolean(present) !== input.enabled)
          throw new Error('The native history fault did not reach its requested state.');
      } finally {
        database.close();
      }
    },
    { conversationId, fault, enabled }
  );
}
