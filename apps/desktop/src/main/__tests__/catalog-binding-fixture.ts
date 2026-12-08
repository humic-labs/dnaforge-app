import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, vi } from 'vitest';

const state = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
}));
vi.mock('electron', () => ({
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      state.handlers.set(channel, handler),
  },
  app: { getPath: () => '/tmp', getVersion: () => 'test' },
  dialog: { showErrorBox: vi.fn() },
}));

import { createTestDb, insertWorkspaceRow } from './test-db';
import { ensureSchema } from '../schema';
import { registerDatabaseHandlers } from '../ipc/database';
import { registerCatalogEntityInDb } from '../catalog-entity-registration';
import { bindCatalogEntityFileInDb } from '../catalog-file-binding';
import {
  buildSequencePackageDocument,
  serializeSequencePackageDocument,
  SEQUENCE_PACKAGE_FILE_KIND,
} from '../../db/sequence-package';
import type { CatalogFileBindingRequest } from '../../shared/catalog-binding';

export function catalogBindingFixture() {
  const sender = Object.assign(new EventEmitter(), { id: 366170 });
  const cleanup: Array<() => void> = [];
  let current: ReturnType<typeof prepare>;
  beforeEach(() => {
    current = prepare();
  });
  afterEach(() => {
    sender.removeAllListeners();
    for (const dispose of cleanup.splice(0).reverse()) dispose();
  });
  function prepare() {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'native-legacy-package-')));
    cleanup.push(() => rmSync(root, { recursive: true, force: true }));
    const packageRoot = join(root, 'Package');
    mkdirSync(join(packageRoot, '.forge'), { recursive: true });
    const marker = join(packageRoot, '.forge', 'plasmid.json');
    const product = join(packageRoot, 'product.gb');
    writeFileSync(
      product,
      'LOCUS       PRODUCT  8 bp    DNA     circular SYN\nORIGIN\n        1 acgtacgt\n//\n'
    );
    const db = createTestDb();
    cleanup.push(() => db.close());
    ensureSchema(db, ':memory:');
    insertWorkspaceRow(db, 'Owner', root, 1, { id: 7 });
    state.handlers.clear();
    registerDatabaseHandlers(() => db);

    const targetId = 'canonical-package';
    const priorId = 'legacy-owner';
    const snapshot = () =>
      ['catalog_entity_files', 'catalog_entity_events', 'catalog_entity_links'].map((table) =>
        db.prepare(`SELECT * FROM ${table} ORDER BY id`).all()
      );
    const bytes = () => [readFileSync(marker), readFileSync(product)];
    const request = (): CatalogFileBindingRequest => ({
      entityId: targetId,
      path: packageRoot,
      workspaceRoot: root,
      fileKind: SEQUENCE_PACKAGE_FILE_KIND,
      status: 'current',
    });
    const invoke = async (method: string, input: unknown) => {
      const handler = state.handlers.get(`db:${method}`);
      if (!handler) throw new Error(`Missing native command ${method}`);
      return handler({ sender }, input);
    };
    const source = (options: { id?: string; designId?: string; versionId?: string } = {}) => {
      writeFileSync(
        marker,
        serializeSequencePackageDocument(
          buildSequencePackageDocument({
            id: options.id ?? targetId,
            name: 'Canonical package',
            product: { file: 'product.gb' },
            ...(options.designId
              ? {
                  assembly: {
                    accepted: {
                      designId: options.designId,
                      acceptedAssemblyVersionId: options.versionId ?? targetId,
                    },
                  },
                }
              : {}),
          })
        )
      );
    };
    const setup = (kind: 'file' | 'design' | 'sequence' = 'file') => {
      source(kind === 'design' ? { designId: priorId } : {});
      registerCatalogEntityInDb(db, {
        id: priorId,
        type: kind,
        name: 'Legacy owner',
        locator: `entity://${kind}/${priorId}`,
        storageType: kind === 'design' ? 'localStorage' : 'file',
        workspaceRoot: root,
      });
      registerCatalogEntityInDb(db, {
        id: targetId,
        type: 'sequence',
        name: 'Canonical package',
        locator: `entity://sequence/${targetId}`,
        storageType: 'file',
        workspaceRoot: root,
      });
      return bindCatalogEntityFileInDb(db, {
        entityId: priorId,
        path: packageRoot,
        workspaceRoot: root,
        fileKind: kind === 'file' ? 'file' : 'waypoint-plasmid',
      });
    };

    return {
      db,
      root,
      packageRoot,
      marker,
      product,
      targetId,
      priorId,
      snapshot,
      bytes,
      request,
      invoke,
      source,
      setup,
    };
  }
  return () => current;
}
