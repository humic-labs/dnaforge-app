import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, relative, sep } from 'node:path';
import fc from 'fast-check';
import { describe, expect, it, vi } from 'vitest';
import { isSafeRelativePath } from '@waypoint/share-bundle';

vi.mock('electron', () => ({
  app: {
    getVersion: () => '0.4.0',
    getPath: () => tmpdir(),
  },
}));
vi.mock('./auth/session-store', () => ({ getActiveStoredSession: vi.fn() }));
vi.mock('./auth/auth-config', () => ({ getWebBaseUrl: () => 'https://dnaforge.test' }));
vi.mock('./ipc/database', () => ({ getDb: vi.fn() }));
vi.mock('./ipc/path-allowlist', () => ({ assertSafePath: vi.fn() }));
vi.mock('./ipc/workspace-git', () => ({ managedRootDir: vi.fn() }));
vi.mock('./workspace-git/import', () => ({ importIntoManagedWorkspaceRepo: vi.fn() }));

import { buildShareBundle } from './cloud-sync';

type PackageTopologyKind =
  | 'escaping-product-symlink'
  | 'escaping-marker-symlink'
  | 'traversal-product-field'
  | 'broken-product-symlink'
  | 'intra-workspace-symlink'
  | 'regular-package';

interface GeneratedPackageSpec {
  kind: PackageTopologyKind;
  nested: boolean;
  relativeLink: boolean;
}

const escapingKindArb = fc.constantFrom<PackageTopologyKind>(
  'escaping-product-symlink',
  'escaping-marker-symlink',
  'traversal-product-field'
);

const anyKindArb = fc.constantFrom<PackageTopologyKind>(
  'escaping-product-symlink',
  'escaping-marker-symlink',
  'traversal-product-field',
  'broken-product-symlink',
  'intra-workspace-symlink',
  'regular-package'
);

const packageSpecArb = (kindArb: fc.Arbitrary<PackageTopologyKind>): fc.Arbitrary<GeneratedPackageSpec> =>
  fc.record({
    kind: kindArb,
    nested: fc.boolean(),
    relativeLink: fc.boolean(),
  });

describe('cloud-sync symlink confinement property invariants', () => {
  it('never exfiltrates outside targets across random symlink topologies while preserving valid intra-workspace packages', async () => {
    let runCounter = 0;

    await fc.assert(
      fc.asyncProperty(
        fc.boolean(),
        packageSpecArb(escapingKindArb),
        fc.array(packageSpecArb(anyKindArb), { minLength: 1, maxLength: 4 }),
        async (usePrefixAdjacentOutside, guaranteedEscape, extraSpecs) => {
          const runId = ++runCounter;
          const baseDir = await mkdtemp(join(tmpdir(), 'dnaforge-cloud-sync-pbt-'));
          const workspaceRoot = join(baseDir, 'proj');
          const outsideRoot = join(
            baseDir,
            usePrefixAdjacentOutside ? 'proj-outside' : 'outside'
          );
          const secretCanary = `OUTSIDE_SECRET_EXFIL_CANARY_${runId}`;
          const markerCanaryId = `OUTSIDE_MARKER_ID_CANARY_${runId}`;
          const specs = [guaranteedEscape, ...extraSpecs];

          try {
            await mkdir(workspaceRoot, { recursive: true });
            await mkdir(outsideRoot, { recursive: true });
            const backingDir = join(workspaceRoot, 'backing');
            await mkdir(backingDir, { recursive: true });

            const outsideSecretPath = join(outsideRoot, 'secret.txt');
            await writeFile(outsideSecretPath, secretCanary, 'utf8');
            const outsideMarkerPath = join(outsideRoot, 'outside-plasmid.json');
            await writeFile(
              outsideMarkerPath,
              JSON.stringify({
                schema: 'waypoint.plasmid.v1',
                kind: 'plasmid',
                id: markerCanaryId,
                name: 'Outside marker',
                product: { file: 'local.gb' },
              }),
              'utf8'
            );

            await writeFile(
              join(workspaceRoot, 'safe.gb'),
              `LOCUS       SAFE_${runId}\nORIGIN\n//\n`,
              'utf8'
            );

            const expectedIncluded = new Map<string, string | null>([
              ['Project/safe.gb', `LOCUS       SAFE_${runId}\nORIGIN\n//\n`],
            ]);
            const expectedForbiddenPaths = new Set<string>();

            for (let idx = 0; idx < specs.length; idx += 1) {
              const spec = specs[idx];
              const relPkgDir = spec.nested ? `sub-${idx}/pkg-${idx}` : `pkg-${idx}`;
              const packageRoot = join(workspaceRoot, ...relPkgDir.split('/'));
              const forgeDir = join(packageRoot, '.forge');
              await mkdir(forgeDir, { recursive: true });

              if (spec.kind === 'escaping-product-symlink') {
                const target = spec.relativeLink
                  ? relative(packageRoot, outsideSecretPath)
                  : outsideSecretPath;
                await symlink(target, join(packageRoot, 'escape.gb'));
                await writeFile(
                  join(forgeDir, 'plasmid.json'),
                  JSON.stringify({
                    schema: 'waypoint.plasmid.v1',
                    kind: 'plasmid',
                    id: `escape-prod-${idx}`,
                    name: `Escape ${idx}`,
                    product: { file: 'escape.gb' },
                  }),
                  'utf8'
                );
                expectedForbiddenPaths.add(`Project/${relPkgDir}/escape.gb`);
                expectedForbiddenPaths.add(`Project/${relPkgDir}/.forge/plasmid.json`);
              } else if (spec.kind === 'escaping-marker-symlink') {
                const target = spec.relativeLink
                  ? relative(forgeDir, outsideMarkerPath)
                  : outsideMarkerPath;
                await symlink(target, join(forgeDir, 'plasmid.json'));
                const localContent = `LOCUS       LOCAL_${idx}\nORIGIN\n//\n`;
                await writeFile(join(packageRoot, 'local.gb'), localContent, 'utf8');
                expectedForbiddenPaths.add(`Project/${relPkgDir}/.forge/plasmid.json`);
                expectedIncluded.set(`Project/${relPkgDir}/local.gb`, localContent);
              } else if (spec.kind === 'traversal-product-field') {
                const traversalRel = relative(packageRoot, outsideSecretPath)
                  .split(sep)
                  .join('/');
                await writeFile(
                  join(forgeDir, 'plasmid.json'),
                  JSON.stringify({
                    schema: 'waypoint.plasmid.v1',
                    kind: 'plasmid',
                    id: `traversal-${idx}`,
                    name: `Traversal ${idx}`,
                    product: { file: traversalRel },
                  }),
                  'utf8'
                );
                expectedForbiddenPaths.add(`Project/${relPkgDir}/.forge/plasmid.json`);
              } else if (spec.kind === 'broken-product-symlink') {
                await symlink(join(outsideRoot, `missing-${idx}.gb`), join(packageRoot, 'broken.gb'));
                await writeFile(
                  join(forgeDir, 'plasmid.json'),
                  JSON.stringify({
                    schema: 'waypoint.plasmid.v1',
                    kind: 'plasmid',
                    id: `broken-${idx}`,
                    name: `Broken ${idx}`,
                    product: { file: 'broken.gb' },
                  }),
                  'utf8'
                );
                expectedForbiddenPaths.add(`Project/${relPkgDir}/broken.gb`);
                expectedForbiddenPaths.add(`Project/${relPkgDir}/.forge/plasmid.json`);
              } else if (spec.kind === 'intra-workspace-symlink') {
                const backingFile = join(backingDir, `linked-${idx}.source`);
                const content = `LOCUS       LINKED_${runId}_${idx}\nORIGIN\n        1 acgt\n//\n`;
                await writeFile(backingFile, content, 'utf8');
                const target = spec.relativeLink
                  ? relative(packageRoot, backingFile)
                  : backingFile;
                await symlink(target, join(packageRoot, `linked-${idx}.gb`));
                await writeFile(
                  join(forgeDir, 'plasmid.json'),
                  JSON.stringify({
                    schema: 'waypoint.plasmid.v1',
                    kind: 'plasmid',
                    id: `intra-${idx}`,
                    name: `Intra ${idx}`,
                    product: { file: `linked-${idx}.gb` },
                  }),
                  'utf8'
                );
                expectedIncluded.set(`Project/${relPkgDir}/linked-${idx}.gb`, content);
                expectedIncluded.set(`Project/${relPkgDir}/.forge/plasmid.json`, null);
              } else {
                const content = `LOCUS       REG_${runId}_${idx}\nORIGIN\n        1 tgca\n//\n`;
                await writeFile(join(packageRoot, `reg-${idx}.gb`), content, 'utf8');
                await writeFile(
                  join(forgeDir, 'plasmid.json'),
                  JSON.stringify({
                    schema: 'waypoint.plasmid.v1',
                    kind: 'plasmid',
                    id: `reg-${idx}`,
                    name: `Reg ${idx}`,
                    product: { file: `reg-${idx}.gb` },
                  }),
                  'utf8'
                );
                expectedIncluded.set(`Project/${relPkgDir}/reg-${idx}.gb`, content);
                expectedIncluded.set(`Project/${relPkgDir}/.forge/plasmid.json`, null);
              }
            }

            const bundle = await buildShareBundle({
              workspaceName: 'Project',
              roots: [{ path: workspaceRoot, name: 'Project' }],
            });

            const serialized = JSON.stringify(bundle);
            expect(serialized).not.toContain(secretCanary);
            expect(serialized).not.toContain(markerCanaryId);
            expect(serialized).not.toContain(outsideRoot);

            const byPath = new Map(bundle.files.map((file) => [file.relativePath, file]));
            for (const file of bundle.files) {
              expect(isSafeRelativePath(file.relativePath)).toBe(true);
              expect(file.relativePath.startsWith('Project/')).toBe(true);
              expect(expectedForbiddenPaths.has(file.relativePath)).toBe(false);
            }

            for (const [expectedPath, expectedContent] of expectedIncluded) {
              const entry = byPath.get(expectedPath);
              expect(entry).toBeDefined();
              if (expectedContent !== null) {
                expect(entry?.content).toBe(expectedContent);
              }
            }
          } finally {
            await rm(baseDir, { recursive: true, force: true });
          }
        }
      ),
      { numRuns: 24 }
    );
  });
});
