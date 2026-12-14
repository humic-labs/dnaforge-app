import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import {
  NATIVE_WORKSPACE_MANIFEST_PATH,
  NATIVE_WORKSPACE_MANIFEST_V2_SCHEMA,
  serializeNativeWorkspaceManifest,
} from '../../../apps/desktop/src/shared/native-workspace-manifest';
import { test as base } from '../electron-fixtures';
import type { TestWorkspace } from './git-workspace';

export function declareStandaloneGenBank(workspace: TestWorkspace, relativePath: string) {
  const manifest = serializeNativeWorkspaceManifest({
    schema: NATIVE_WORKSPACE_MANIFEST_V2_SCHEMA,
    entities: [
      {
        id: randomUUID(),
        type: 'sequence',
        name: basename(relativePath),
        placement: { kind: 'file', relativePath, fileKind: 'genbank' },
      },
    ],
    links: [],
  });
  const catalogPath = join(workspace.dir, NATIVE_WORKSPACE_MANIFEST_PATH);
  mkdirSync(dirname(catalogPath), { recursive: true });
  writeFileSync(catalogPath, manifest, { flag: 'wx' });
}

export const standaloneGenBankTest = base.extend({
  workspace: async ({ workspace }, use) => {
    declareStandaloneGenBank(workspace, basename(workspace.gbFile));
    workspace.git('add -- .forge/catalog.json');
    workspace.git('commit -m "Declare standalone sequence file"');
    await use(workspace);
  },
});
