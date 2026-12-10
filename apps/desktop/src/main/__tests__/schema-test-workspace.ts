import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach } from 'vitest';
import { createSchemaTestDb } from './schema-test-db';

export function withSchemaTestWorkspace(
  prefix: string,
  setup: (workspace: {
    db: ReturnType<typeof createSchemaTestDb>;
    root: string;
  }) => void | Promise<void>
) {
  let db: ReturnType<typeof createSchemaTestDb> | undefined;
  let root: string | undefined;
  beforeEach(() => {
    db = createSchemaTestDb();
    root = mkdtempSync(join(tmpdir(), prefix));
    return setup({ db, root });
  });
  afterEach(() => {
    try {
      db?.close();
    } finally {
      if (root) rmSync(root, { recursive: true, force: true });
      db = undefined;
      root = undefined;
    }
  });
}
