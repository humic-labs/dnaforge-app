// @vitest-environment node
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestDb } from './__tests__/test-db';
import { ensureSchema } from './schema';
import { createNativeWorkspaceCommands } from './native-workspace-commands';
import { createMountedCatalogSearch } from '../shared/workspace-search-catalog';
import { searchWorkspaceOutputSchema } from '../features/ai/tools/native-workflow-output-schemas';

vi.mock('electron', () => ({
  app: { getPath: () => '/tmp', getVersion: () => 'test' },
  dialog: { showErrorBox: vi.fn() },
}));

type JsonSchema = Parameters<AjvJsonSchemaValidator['getValidator']>[0];

let db: Database.Database;
let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'native-workspace-search-')));
  db = createTestDb();
  ensureSchema(db, ':memory:');
  db.prepare("INSERT INTO workspaces(id,name,path,created_at) VALUES(1,'Admitted',?,1)").run(root);
  db.prepare(
    "INSERT INTO catalog_entities(id,type,name,locator,storage_type,workspace_id,created_at,updated_at) VALUES('sequence-one','sequence','Sample plasmid','entity://fixture/sequence-one','file',1,1,1)"
  ).run();
  db.prepare(
    "INSERT INTO catalog_entity_files(id,entity_id,workspace_id,path,relative_path,file_kind,status,created_at,updated_at) VALUES('file-sequence-one','sequence-one',1,?,'sample.gb','genbank','current',1,1)"
  ).run(join(root, 'sample.gb'));
});

afterEach(() => {
  db.close();
  rmSync(root, { recursive: true, force: true });
});

it('returns agent workspace search hits inside the advertised search_workspace output', async () => {
  const catalog = await createMountedCatalogSearch(
    async <T>(sql: string, params: unknown[]) => db.prepare(sql).all(...params) as T
  ).searchMountedCatalogEntityPage({ query: 'sample', workspaceRoots: [root], limit: 25 });
  expect(catalog.results[0]).toMatchObject({
    iconContext: expect.any(Object),
    namedType: expect.any(Object),
  });

  const commands = createNativeWorkspaceCommands({
    db: () => db,
    readableRoots: () => [root],
    writableRoots: () => [root],
    captureWorkspace: () => () => {},
    assertFileSaved: async () => {},
  });
  const result = await commands.search({ query: 'sample' });
  expect(result).toEqual({
    query: 'sample',
    projects: [{ name: 'Admitted', root }],
    results: [
      {
        entityId: 'sequence-one',
        entityType: 'sequence',
        name: 'Sample plasmid',
        workspaceRoot: root,
        workspaceName: 'Admitted',
      },
    ],
    nextCursor: null,
  });

  const output = { ...result, ok: true };
  expect(searchWorkspaceOutputSchema.safeParse(output).success).toBe(true);
  const manifest = JSON.parse(
    readFileSync(
      new URL('../../../../packages/core/agent-tools/renderer-tool-manifest.json', import.meta.url),
      'utf8'
    )
  ) as { tools: Array<{ name: string; outputSchema: JsonSchema }> };
  const advertised = manifest.tools.find((tool) => tool.name === 'search_workspace');
  const validate = new AjvJsonSchemaValidator().getValidator(advertised!.outputSchema);
  expect(validate({ ok: true, result: output })).toMatchObject({ valid: true });
});
