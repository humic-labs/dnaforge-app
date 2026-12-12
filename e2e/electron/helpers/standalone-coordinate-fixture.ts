import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, posix } from 'node:path';
import { inferCatalogFileKind } from '../../../apps/desktop/src/shared/catalog-file-kind';
import { getStructureFileFormat } from '../../../apps/desktop/src/shared/scientific-file-types';
import {
  NATIVE_WORKSPACE_MANIFEST_PATH,
  NATIVE_WORKSPACE_MANIFEST_V2_SCHEMA,
  serializeNativeWorkspaceManifest,
} from '../../../apps/desktop/src/shared/native-workspace-manifest';
import type { TestWorkspace } from '../fixtures/git-workspace';

export function declareStandaloneCoordinateFiles(
  workspace: TestWorkspace,
  fileNames: readonly string[]
) {
  const manifest = serializeNativeWorkspaceManifest({
    schema: NATIVE_WORKSPACE_MANIFEST_V2_SCHEMA,
    entities: fileNames.map((relativePath) => {
      const name = posix.basename(relativePath);
      if (!getStructureFileFormat(name))
        throw new Error(`Unsupported standalone coordinate fixture: ${relativePath}`);
      return {
        id: randomUUID(),
        type: 'structure',
        name,
        placement: { kind: 'file', relativePath, fileKind: inferCatalogFileKind(name) },
      };
    }),
    links: [],
  });
  const path = join(workspace.dir, NATIVE_WORKSPACE_MANIFEST_PATH);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, manifest, { flag: 'wx' });
  workspace.git('add -- .forge/catalog.json');
  workspace.git('commit -m "Declare standalone coordinate file identities"');
}
