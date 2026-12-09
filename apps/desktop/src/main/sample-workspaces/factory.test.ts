import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  existsSync,
  mkdtempSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import {
  __resetSampleWorkspaceInflightForTests,
  createSampleWorkspaceInstanceWithLock,
  resolveAppCreatedSampleWorkspaceSource,
  resolveSampleWorkspaceResourceRoot,
} from './factory';
import { SEQUENCE_PACKAGE_FORMAT_VERSION } from '../../db/sequence-package-contract';

import { copyFile, rename, rm, writeFile } from 'fs/promises';
import { sep } from 'node:path';
import { assertWorkspaceShape } from '../../db/scan-workspace-shape';

vi.mock('fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs/promises')>();
  return {
    ...actual,
    copyFile: vi.fn(actual.copyFile),
    rename: vi.fn(actual.rename),
    rm: vi.fn(actual.rm),
    writeFile: vi.fn(actual.writeFile),
  };
});

const tempRoots: string[] = [];

afterEach(() => {
  vi.mocked(copyFile).mockReset();
  vi.clearAllMocks();
  __resetSampleWorkspaceInflightForTests();
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

describe('sample workspace factory', () => {
  it('issues import authority only for native-created sample roots', async () => {
    const { resourcesRoot, userData } = createTemplate();
    const rawRoot = join(userData, 'Sample Workspaces', 'raw', 'workspace');
    mkdirSync(rawRoot, { recursive: true });
    expect(await resolveAppCreatedSampleWorkspaceSource(rawRoot)).toBeNull();
    const instance = await createSampleWorkspaceInstanceWithLock(
      { templateId: 'standard-samples' },
      { userDataPath: userData, resourcesRootPath: resourcesRoot }
    );
    expect(await resolveAppCreatedSampleWorkspaceSource(instance.rootPath)).toEqual({
      rootPath: realpathSync(instance.rootPath),
      displayName: instance.displayName,
    });
    expect(await resolveAppCreatedSampleWorkspaceSource(join(instance.rootPath, '..'))).toBeNull();
    expect(await resolveAppCreatedSampleWorkspaceSource(resourcesRoot)).toBeNull();
    __resetSampleWorkspaceInflightForTests();
    expect(await resolveAppCreatedSampleWorkspaceSource(instance.rootPath)).toBeNull();
    const reopened = await createSampleWorkspaceInstanceWithLock(
      { templateId: 'standard-samples' },
      { userDataPath: userData, resourcesRootPath: resourcesRoot }
    );
    expect(reopened.rootPath).toBe(instance.rootPath);
    expect(await resolveAppCreatedSampleWorkspaceSource(reopened.rootPath)).toMatchObject({
      displayName: 'DNAForge Samples',
    });
  });

  it('materializes standard samples into user data and reuses the existing copy', async () => {
    const { resourcesRoot, userData } = createTemplate();

    const first = await createSampleWorkspaceInstanceWithLock(
      { templateId: 'standard-samples' },
      { userDataPath: userData, resourcesRootPath: resourcesRoot }
    );
    const second = await createSampleWorkspaceInstanceWithLock(
      { templateId: 'standard-samples' },
      { userDataPath: userData, resourcesRootPath: resourcesRoot }
    );

    expect(first.rootPath).toBe(join(userData, 'Sample Workspaces/standard-samples/v1/workspace'));
    expect(first.rootPath.startsWith(userData)).toBe(true);
    expect(
      readFileSync(join(first.rootPath, 'sequences/plasmids/pUC19/pUC19.gb'), 'utf8')
    ).toContain('LOCUS');
    expect(existsSync(first.markerPath)).toBe(true);
    expect(second.rootPath).toBe(first.rootPath);
    expect(second.createdAt).toBe(first.createdAt);
  });

  it('keeps canonical template files unchanged when the materialized copy is edited', async () => {
    const { resourcesRoot, userData, workspacePath } = createTemplate();
    const canonicalFilePath = join(workspacePath, 'sequences/plasmids/pUC19/pUC19.gb');
    const canonicalBefore = readFileSync(canonicalFilePath, 'utf8');

    const instance = await createSampleWorkspaceInstanceWithLock(
      { templateId: 'standard-samples' },
      { userDataPath: userData, resourcesRootPath: resourcesRoot }
    );
    writeFileSync(
      join(instance.rootPath, 'sequences/plasmids/pUC19/pUC19.gb'),
      `${canonicalBefore}\nFEATURES             Location/Qualifiers\n`
    );

    expect(readFileSync(canonicalFilePath, 'utf8')).toBe(canonicalBefore);
    expect(
      readFileSync(join(instance.rootPath, 'sequences/plasmids/pUC19/pUC19.gb'), 'utf8')
    ).not.toBe(canonicalBefore);
  });

  it('deduplicates concurrent reuse requests', async () => {
    const { resourcesRoot, userData } = createTemplate();

    const [first, second] = await Promise.all([
      createSampleWorkspaceInstanceWithLock(
        { templateId: 'standard-samples' },
        { userDataPath: userData, resourcesRootPath: resourcesRoot }
      ),
      createSampleWorkspaceInstanceWithLock(
        { templateId: 'standard-samples' },
        { userDataPath: userData, resourcesRootPath: resourcesRoot }
      ),
    ]);

    expect(first.rootPath).toBe(second.rootPath);
    expect(first.createdAt).toBe(second.createdAt);
  });

  it('rejects unknown or traversal template ids', async () => {
    const { resourcesRoot, userData } = createTemplate();

    await expect(
      createSampleWorkspaceInstanceWithLock(
        { templateId: '../standard-samples' },
        { userDataPath: userData, resourcesRootPath: resourcesRoot }
      )
    ).rejects.toThrow(/Unknown sample workspace template/);
  });

  it('rejects unsafe asset paths in the canonical manifest', async () => {
    const { resourcesRoot, userData, manifestPath } = createTemplate();
    writeManifest(manifestPath, [{ id: 'bad', label: 'Bad', path: '../bad.gb' }]);

    await expect(
      createSampleWorkspaceInstanceWithLock(
        { templateId: 'standard-samples' },
        { userDataPath: userData, resourcesRootPath: resourcesRoot }
      )
    ).rejects.toThrow(/traverse/);
  });

  it('rejects symlinks inside the canonical template payload', async () => {
    const { resourcesRoot, userData, workspacePath } = createTemplate();
    symlinkSync('/etc/passwd', join(workspacePath, 'sequences/plasmids/passwd-link'));

    await expect(
      createSampleWorkspaceInstanceWithLock(
        { templateId: 'standard-samples' },
        { userDataPath: userData, resourcesRootPath: resourcesRoot }
      )
    ).rejects.toThrow(/symlinks/);
  });

  it('resolves dev and packaged sample resource roots', () => {
    const root = makeTempRoot();
    const desktopAppPath = join(root, 'apps/desktop');
    mkdirSync(join(desktopAppPath, 'resources/sample-workspaces'), { recursive: true });

    expect(
      resolveSampleWorkspaceResourceRoot({
        isPackaged: false,
        resourcesPath: '/ignored',
        appPath: desktopAppPath,
      })
    ).toBe(join(desktopAppPath, 'resources/sample-workspaces'));

    expect(
      resolveSampleWorkspaceResourceRoot({
        isPackaged: true,
        resourcesPath: '/Applications/DNAForge.app/Contents/Resources',
        appPath: desktopAppPath,
      })
    ).toBe(join('/Applications/DNAForge.app/Contents/Resources', 'sample-workspaces'));
  });
});

function createTemplate(): {
  resourcesRoot: string;
  userData: string;
  manifestPath: string;
  workspacePath: string;
} {
  const root = makeTempRoot();
  const resourcesRoot = join(root, 'resources/sample-workspaces');
  const templateRoot = join(resourcesRoot, 'standard-samples');
  const workspacePath = join(templateRoot, 'workspace');
  const packageDir = join(workspacePath, 'sequences/plasmids/pUC19');
  const userData = join(root, 'user-data');
  mkdirSync(join(packageDir, '.forge'), { recursive: true });
  mkdirSync(userData, { recursive: true });
  writeFileSync(join(packageDir, 'pUC19.gb'), 'LOCUS       pUC19 1 bp DNA circular SYN\n//');
  writeFileSync(
    join(packageDir, '.forge/plasmid.json'),
    JSON.stringify({
      schema: 'waypoint.sequence.v1',
      kind: 'sequence',
      formatVersion: SEQUENCE_PACKAGE_FORMAT_VERSION,
      id: 'fixture-puc19',
      name: 'pUC19',
      product: { file: 'pUC19.gb' },
    })
  );
  const manifestPath = join(templateRoot, 'manifest.json');
  writeManifest(manifestPath, [
    { id: 'puc19', label: 'pUC19 plasmid', path: 'sequences/plasmids/pUC19' },
  ]);
  return { resourcesRoot, userData, manifestPath, workspacePath };
}

function writeManifest(
  manifestPath: string,
  assets: Array<{ id: string; label: string; path: string }>
): void {
  writeFileSync(
    manifestPath,
    JSON.stringify(
      {
        templateId: 'standard-samples',
        version: 'v1',
        displayName: 'DNAForge Samples',
        assets,
      },
      null,
      2
    )
  );
}

function makeTempRoot(): string {
  const root = mkdtempSync(join(tmpdir(), 'dnaforge-sample-workspace-'));
  tempRoots.push(root);
  return root;
}

async function startFactoryCopy(
  template: ReturnType<typeof createTwoPackageCopyTemplate>,
  hold: (index: number) => Promise<void>
) {
  const actual = await vi.importActual<typeof import('fs/promises')>('fs/promises');
  const copies = { paths: [] as string[], active: 0, peak: 0, finished: vi.fn(), settled: false };
  vi.mocked(copyFile).mockImplementation(async (...args) => {
    const index = copies.paths.push(String(args[0])) - 1;
    copies.active += 1;
    copies.peak = Math.max(copies.peak, copies.active);
    try {
      await hold(index);
      await actual.copyFile(...args);
    } finally {
      copies.active -= 1;
      copies.finished();
    }
  });
  const result = createSampleWorkspaceInstanceWithLock(
    { templateId: 'standard-samples' },
    { userDataPath: template.userData, resourcesRootPath: template.resourcesRoot }
  ).finally(() => {
    copies.settled = true;
  });
  void result.catch(() => undefined);
  return { copies, result };
}

function createTwoPackageCopyTemplate() {
  const template = createTemplate();
  const first = join(template.workspacePath, 'sequences/plasmids/pUC19');
  const second = join(template.workspacePath, 'sequences/plasmids/pBR322');
  mkdirSync(join(second, '.forge'), { recursive: true });
  writeFileSync(join(first, 'notes.txt'), 'owned first package notes\n');
  writeFileSync(join(second, 'notes.txt'), 'owned second package notes\n');
  writeFileSync(join(second, 'pBR322.gb'), 'LOCUS       pBR322 1 bp DNA circular SYN\n//');
  writeFileSync(
    join(second, '.forge/plasmid.json'),
    JSON.stringify({
      schema: 'waypoint.sequence.v1',
      kind: 'sequence',
      formatVersion: SEQUENCE_PACKAGE_FORMAT_VERSION,
      id: 'fixture-pbr322',
      name: 'pBR322',
      product: { file: 'pBR322.gb' },
    })
  );
  writeManifest(template.manifestPath, [
    { id: 'puc19', label: 'pUC19 plasmid', path: 'sequences/plasmids/pUC19' },
    { id: 'pbr322', label: 'pBR322 plasmid', path: 'sequences/plasmids/pBR322' },
  ]);
  assertWorkspaceShape(template.workspacePath, 'Owned two-package copy fixture');
  const relativeFiles = [
    'sequences/plasmids/pUC19/.forge/plasmid.json',
    'sequences/plasmids/pUC19/notes.txt',
    'sequences/plasmids/pUC19/pUC19.gb',
    'sequences/plasmids/pBR322/.forge/plasmid.json',
    'sequences/plasmids/pBR322/notes.txt',
    'sequences/plasmids/pBR322/pBR322.gb',
  ];
  return {
    ...template,
    packageRoots: [first, second],
    relativeFiles,
    destination: join(template.userData, 'Sample Workspaces/standard-samples/v1'),
  };
}

describe('sample workspace whole-template copy admission', () => {
  it('admits an independent package copy before the first held copy settles', async () => {
    const template = createTwoPackageCopyTemplate();
    const first = Promise.withResolvers<void>();
    const { copies, result } = await startFactoryCopy(template, async (index) => {
      if (index === 0) await first.promise;
    });
    try {
      await vi.waitFor(() => {
        const roots = template.packageRoots.filter((root) =>
          copies.paths.some((path) => path.startsWith(root + sep))
        );
        expect(roots).toHaveLength(2);
      });
      expect(copies.settled).toBe(false);
    } finally {
      first.resolve();
      await result;
    }
  });

  it('keeps at most four unsettled copies across the complete nested template', async () => {
    const template = createTwoPackageCopyTemplate();
    const hold = Promise.withResolvers<void>();
    const { copies, result } = await startFactoryCopy(template, () => hold.promise);
    try {
      await vi.waitFor(() => expect(copies.active).toBeGreaterThan(0));
      expect(copies.settled).toBe(false);
    } finally {
      hold.resolve();
      await result;
    }
    expect(copies.peak).toBeLessThanOrEqual(4);
  });

  it('publishes no sample marker or import authority until every copy succeeds', async () => {
    const template = createTwoPackageCopyTemplate();
    const hold = Promise.withResolvers<void>();
    const { copies, result } = await startFactoryCopy(template, () => hold.promise);
    try {
      await vi.waitFor(() => expect(copies.active).toBeGreaterThan(0));
      expect(copies.settled).toBe(false);
      expect(existsSync(template.destination)).toBe(false);
      expect(
        await resolveAppCreatedSampleWorkspaceSource(join(template.destination, 'workspace'))
      ).toBeNull();
      expect(writeFile).not.toHaveBeenCalled();
      expect(rename).not.toHaveBeenCalled();
    } finally {
      hold.resolve();
      await result;
    }
    const instance = await result;
    expect(copies.finished).toHaveBeenCalledTimes(template.relativeFiles.length);
    const lastCopy = copies.finished.mock.invocationCallOrder.at(-1)!;
    expect(vi.mocked(writeFile).mock.invocationCallOrder[0]).toBeGreaterThan(lastCopy);
    expect(vi.mocked(rename).mock.invocationCallOrder[0]).toBeGreaterThan(lastCopy);
    expect(existsSync(instance.markerPath)).toBe(true);
    expect(await resolveAppCreatedSampleWorkspaceSource(instance.rootPath)).toEqual({
      rootPath: realpathSync(instance.rootPath),
      displayName: instance.displayName,
    });
    for (const relativePath of template.relativeFiles) {
      expect(readFileSync(join(instance.rootPath, relativePath))).toEqual(
        readFileSync(join(template.workspacePath, relativePath))
      );
    }
  });

  it('drains admitted copies before failed temporary-workspace cleanup', async () => {
    const template = createTwoPackageCopyTemplate();
    const first = Promise.withResolvers<void>();
    const others = Promise.withResolvers<void>();
    const { copies, result } = await startFactoryCopy(template, (index) =>
      index === 0 ? first.promise : others.promise
    );
    const failure = new Error('OWNED_TEMPLATE_COPY_REJECTED');
    try {
      await vi.waitFor(() => expect(copies.active).toBeGreaterThan(1));
      const initialRemovals = vi.mocked(rm).mock.calls.length;
      first.reject(failure);
      await vi.waitFor(() => expect(copies.finished).toHaveBeenCalledTimes(1));
      expect(copies.settled).toBe(false);
      expect(rm).toHaveBeenCalledTimes(initialRemovals);
      expect(existsSync(template.destination)).toBe(false);
      expect(
        await resolveAppCreatedSampleWorkspaceSource(join(template.destination, 'workspace'))
      ).toBeNull();
    } finally {
      first.reject(failure);
      others.resolve();
      await expect(result).rejects.toBe(failure);
      await vi.waitFor(() => expect(copies.active).toBe(0));
    }
    const lastCopy = copies.finished.mock.invocationCallOrder.at(-1)!;
    expect(vi.mocked(rm).mock.invocationCallOrder.at(-1)).toBeGreaterThan(lastCopy);
    expect(writeFile).not.toHaveBeenCalled();
    expect(rename).not.toHaveBeenCalled();
    expect(existsSync(template.destination)).toBe(false);
    expect(existsSync(template.workspacePath)).toBe(true);
  });
});
