// @vitest-environment node

import { beforeEach, describe, expect, it } from 'vitest';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { temporaryDirectoryFixture } from '../test/fixtures/temporary-directories';
import { notebookFixtureFiles } from '../main/__tests__/notebook-file-fixture';
import { WorkspaceFilePreconditionError } from '../main/primer-artifact-files';

import { contentFingerprint } from './entity-substrate/adapter';
import { parseNotebookPackageDocument, parseNotebookPackageMetadata } from './notebook-package';
import {
  NOTEBOOK_PACKAGE_MIGRATORS,
  NotebookExternalConflictError,
  NotebookMigrationInterruptedError,
  migrateNotebookPackageAtPath,
  prepareNotebookPackageRename,
  publishNotebookPackageV2,
  readNotebookPackageV2,
  readCanonicalNotebookPackage,
} from './notebook-package-migration';

const makeTemporaryDirectory = temporaryDirectoryFixture();
let workspaceRoot: string;
let legacyRoot: string;
let renamedRoot: string;
let metadataPath: string;
let markdownPath: string;
let fs: typeof notebookFixtureFiles;

beforeEach(async () => {
  workspaceRoot = (await makeTemporaryDirectory('notebook-migration-')).replaceAll('\\', '/');
  legacyRoot = `${workspaceRoot}/Legacy`;
  renamedRoot = `${workspaceRoot}/Renamed`;
  metadataPath = `${legacyRoot}/.forge/notebook.json`;
  markdownPath = `${legacyRoot}/Legacy.md`;
  fs = { ...notebookFixtureFiles };
});

function seedFile(path: string, content: string) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, content);
}

function snapshotFiles() {
  const entries = readdirSync(workspaceRoot, { recursive: true, withFileTypes: true });
  return new Map(
    entries
      .filter((entry) => entry.isFile())
      .map((entry) => {
        const path = join(entry.parentPath, entry.name).replaceAll('\\', '/');
        return [path, readFileSync(path, 'utf8')] as const;
      })
  );
}

const V1 = `${JSON.stringify(
  {
    schema: 'waypoint.notebook.v1',
    kind: 'notebook',
    id: 'raw-id',
    title: 'Legacy',
    content: {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'legacy' }] }],
    },
    storage: { type: 'database', table: 'pages', id: 'raw-id' },
    updatedAt: '2026-08-20T12:00:00.000Z',
    unknownMetadata: { keep: true },
  },
  null,
  2
)}\n`;

const migrationInput = () => ({
  packageRoot: legacyRoot,
  workspaceRoot,
  id: 'raw-id',
  title: 'Legacy',
  content: {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text: 'legacy' }] }],
  },
  sourceShape: 'v1-package' as const,
  existingMetadataRaw: V1,
  formerAuthorityRaw: V1,
  updatedAt: '2026-08-20T12:00:00.000Z',
  now: () => new Date('2026-08-25T12:00:00.000Z'),
});

const TABLE_CONTENT = {
  type: 'doc',
  content: [
    {
      type: 'embed',
      attrs: {
        type: 'table',
        refId: 'table-1',
        data: { rows: 1, cols: 1, cells: { A1: { value: 'result' } } },
      },
    },
  ],
};

function notebookContent(text: string) {
  return {
    type: 'doc',
    content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
  };
}

describe('restart-safe notebook package migration', () => {
  it.each([
    '/workspace/Legacy',
    String.raw`C:\workspaces\Legacy`,
    String.raw`C:\workspaces/Legacy`,
    String.raw`\\server\share\Legacy`,
    'C:\\workspaces\\Legacy\\',
  ])(
    'reads canonical notebook authority without changing source bytes at %s',
    async (packageRoot) => {
      seedFile(metadataPath, V1);
      await publishNotebookPackageV2(fs, migrationInput());
      const before = snapshotFiles();
      const normalizedRoot = packageRoot.replace(/\\/gu, '/').replace(/\/+$/u, '');
      const readTextFile = async (path: string) => {
        const normalized = path.replace(/\\/gu, '/');
        if (!normalized.startsWith(`${normalizedRoot}/`))
          throw new Error('Unexpected package root');
        return fs.readTextFile(`${legacyRoot}${normalized.slice(normalizedRoot.length)}`);
      };
      const result = await readCanonicalNotebookPackage(
        { exists: async () => true, readTextFile },
        packageRoot
      );
      expect(result.parsed.content).toEqual(migrationInput().content);
      expect(result.metadata.id).toBe(migrationInput().id);
      expect(snapshotFiles()).toEqual(before);
    }
  );

  it.each(['Other.md', 'sub/Legacy.md', '../Legacy.md', 'legacy.md', 'sub\\Legacy.md'])(
    'still refuses a noncanonical authority filename %s before reading content',
    async (path) => {
      seedFile(metadataPath, V1);
      await publishNotebookPackageV2(fs, migrationInput());
      const metadata = parseNotebookPackageMetadata(await fs.readTextFile(metadataPath));
      const invalid = JSON.stringify({ ...metadata, authority: { ...metadata.authority, path } });
      await expect(
        readCanonicalNotebookPackage(
          {
            exists: async () => true,
            readTextFile: async () => {
              throw new Error('Unexpected content read');
            },
          },
          String.raw`C:\workspaces\Legacy`,
          invalid
        )
      ).rejects.toThrow('Notebook canonical path does not match its package stem');
    }
  );

  it('drains a failed payload batch before returning without starting the next batch', async () => {
    seedFile(metadataPath, V1);
    await publishNotebookPackageV2(fs, {
      ...migrationInput(),
      content: {
        type: 'doc',
        content: Array.from({ length: 40 }, (_, index) => ({
          type: 'paragraph',
          content: [{ type: 'text', text: `payload ${index}` }],
        })),
      },
    });
    const before = snapshotFiles();
    const read = fs.readTextFile.bind(fs);
    let started = 0;
    let active = 0;
    fs.readTextFile = async (path) => {
      if (!path.includes('/.forge/blocks/')) return read(path);
      const index = started++;
      active++;
      try {
        if (index === 0) throw new Error('fixture read failed');
        await new Promise<void>((resolve) => setTimeout(resolve, 2));
        return read(path);
      } finally {
        active--;
      }
    };
    await expect(readNotebookPackageV2(fs, migrationInput().packageRoot)).rejects.toThrow(
      'fixture read failed'
    );
    expect(started).toBe(16);
    expect(active).toBe(0);
    expect(snapshotFiles()).toEqual(before);
  });

  it('registers an ordered one-step migration into the current format', () => {
    expect(NOTEBOOK_PACKAGE_MIGRATORS).toEqual([
      { from: 1, to: 2, name: 'json-authority-to-markdown-v2' },
    ]);
  });

  it('migrates the checked-in rich v1 package fixture without losing content or preamble', async () => {
    const metadataRaw = readFileSync(
      `${__dirname}/__fixtures__/notebook-packages/v1-rich-notebook/.forge/notebook.json`,
      'utf8'
    );
    const siblingMarkdown = readFileSync(
      `${__dirname}/__fixtures__/notebook-packages/v1-rich-notebook/v1-rich-notebook.md`,
      'utf8'
    );
    const legacy = parseNotebookPackageDocument(metadataRaw);
    seedFile(`${workspaceRoot}/v1-rich-notebook/.forge/notebook.json`, metadataRaw);
    seedFile(`${workspaceRoot}/v1-rich-notebook/v1-rich-notebook.md`, siblingMarkdown);

    await migrateNotebookPackageAtPath(fs, {
      packageRoot: `${workspaceRoot}/v1-rich-notebook`,
      workspaceRoot,
    });
    const migrated = await readNotebookPackageV2(fs, `${workspaceRoot}/v1-rich-notebook`);

    expect(migrated.parsed.content).toEqual(legacy.content);
    expect(migrated.parsed.preservedPreamble).toBe(
      '---\nfixture: rich-v1\nunknown-key: preserve-exactly\n---\n'
    );
    expect(migrated.metadata).toMatchObject({
      id: 'fixture-rich-v1',
      formatVersion: 2,
      fixtureMetadata: { preserve: true },
    });
  });

  it('archives v1, validates and publishes Markdown before v2 metadata', async () => {
    seedFile(metadataPath, V1);
    const result = await publishNotebookPackageV2(fs, migrationInput());

    const markdown = readFileSync(markdownPath, 'utf8');
    expect(markdown).toContain('legacy');
    const archive = [...snapshotFiles().entries()].find(([path]) =>
      path.startsWith(`${legacyRoot}/.forge/migrations/v1-notebook-`)
    );
    expect(archive?.[1]).toBe(V1);
    expect(archive?.[0]).toMatch(/\/v1-notebook-[a-f0-9]{64}\.json$/);
    const metadata = parseNotebookPackageMetadata(readFileSync(metadataPath, 'utf8'));
    expect(metadata).toMatchObject({
      formatVersion: 2,
      id: 'raw-id',
      unknownMetadata: { keep: true },
      authority: { type: 'markdown', path: 'Legacy.md' },
    });
    expect(metadata).not.toHaveProperty('content');
    expect(result.parsed.content).toEqual(migrationInput().content);
  });

  it('is byte-idempotent on a second v2 save with stable input and timestamp', async () => {
    seedFile(metadataPath, V1);
    await publishNotebookPackageV2(fs, migrationInput());
    const first = snapshotFiles();
    const v2Raw = readFileSync(metadataPath, 'utf8');
    const second = await publishNotebookPackageV2(fs, {
      ...migrationInput(),
      sourceShape: 'v2-package',
      existingMetadataRaw: v2Raw,
      formerAuthorityRaw: null,
    });
    expect(snapshotFiles()).toEqual(first);
    expect(second.changed).toBe(false);
  });

  it('leaves old authority intact when interrupted before canonical publish', async () => {
    seedFile(metadataPath, V1);
    await expect(
      publishNotebookPackageV2(fs, {
        ...migrationInput(),
        interruptAt: 'after-stage-before-publish',
      })
    ).rejects.toEqual(
      expect.objectContaining<Partial<NotebookMigrationInterruptedError>>({
        point: 'after-stage-before-publish',
      })
    );
    expect(readFileSync(metadataPath, 'utf8')).toBe(V1);
    expect(existsSync(markdownPath)).toBe(false);
    expect(
      [...snapshotFiles().entries()].find(([path]) =>
        path.startsWith(`${legacyRoot}/.forge/migrations/v1-notebook-`)
      )?.[1]
    ).toBe(V1);
  });

  it('recovers a published Markdown document before using stale v1 input', async () => {
    seedFile(metadataPath, V1);
    await expect(
      publishNotebookPackageV2(fs, {
        ...migrationInput(),
        interruptAt: 'after-publish-before-metadata',
      })
    ).rejects.toBeInstanceOf(NotebookMigrationInterruptedError);
    const canonical = readFileSync(markdownPath, 'utf8');
    expect(canonical).toContain('legacy');

    const recovered = await publishNotebookPackageV2(fs, {
      ...migrationInput(),
      content: {
        type: 'doc',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: 'STALE DB' }] }],
      },
    });
    expect(recovered.recovered).toBe(true);
    expect(readFileSync(markdownPath, 'utf8')).toBe(canonical);
    expect(JSON.stringify(recovered.parsed.content)).not.toContain('STALE DB');
    expect(parseNotebookPackageMetadata(readFileSync(metadataPath, 'utf8'))).toBeTruthy();
  });

  it('preserves an external Markdown edit after interrupted v1 publication', async () => {
    seedFile(metadataPath, V1);
    await expect(
      publishNotebookPackageV2(fs, {
        ...migrationInput(),
        interruptAt: 'after-publish-before-metadata',
      })
    ).rejects.toBeInstanceOf(NotebookMigrationInterruptedError);
    const external = readFileSync(markdownPath, 'utf8').replace(
      'legacy',
      'external published winner'
    );
    seedFile(markdownPath, external);

    const recovered = await publishNotebookPackageV2(fs, migrationInput());

    expect(recovered.recovered).toBe(true);
    expect(readFileSync(markdownPath, 'utf8')).toBe(external);
    expect(JSON.stringify(recovered.parsed.content)).toContain('external published winner');
  });

  it('refuses to overwrite a canonical file that changed after the editor read it', async () => {
    seedFile(metadataPath, V1);
    await publishNotebookPackageV2(fs, migrationInput());
    const original = readFileSync(markdownPath, 'utf8');
    seedFile(markdownPath, original.replace('legacy', 'external'));
    const v2Raw = readFileSync(metadataPath, 'utf8');

    await expect(
      publishNotebookPackageV2(fs, {
        ...migrationInput(),
        sourceShape: 'v2-package',
        existingMetadataRaw: v2Raw,
        formerAuthorityRaw: null,
        expectedCanonicalFingerprint: '0000000000000000',
      })
    ).rejects.toBeInstanceOf(NotebookExternalConflictError);
    expect(readFileSync(markdownPath, 'utf8')).toContain('external');
  });

  it('keeps the originally validated CAS hash when the file changes during publication', async () => {
    seedFile(metadataPath, V1);
    const initial = await publishNotebookPackageV2(fs, migrationInput());
    const v2Raw = readFileSync(metadataPath, 'utf8');
    const external = readFileSync(markdownPath, 'utf8').replace('legacy', 'external race winner');
    const originalWrite = fs.writeTextFile.bind(fs);
    let injectRace = true;
    fs.writeTextFile = async (path, content) => {
      await originalWrite(path, content);
      if (injectRace && content.includes('"state": "staged"')) {
        injectRace = false;
        seedFile(markdownPath, external);
      }
    };

    await expect(
      publishNotebookPackageV2(fs, {
        ...migrationInput(),
        sourceShape: 'v2-package',
        existingMetadataRaw: v2Raw,
        formerAuthorityRaw: null,
        content: notebookContent('local stale editor'),
        expectedCanonicalFingerprint: initial.canonicalFingerprint,
      })
    ).rejects.toBeInstanceOf(NotebookExternalConflictError);

    expect(readFileSync(markdownPath, 'utf8')).toBe(external);
    expect([...snapshotFiles().keys()].some((path) => path.includes('dnaforge-stage'))).toBe(false);
  });

  it('preserves a concurrent v1 authority update and retries from those newest bytes', async () => {
    const updatedV1 = V1.replace('legacy', 'external v1 winner');
    seedFile(metadataPath, V1);
    const originalWrite = fs.writeTextFile.bind(fs);
    let injectRace = true;
    fs.writeTextFile = async (path, content) => {
      await originalWrite(path, content);
      if (injectRace && content.includes('"state": "staged"')) {
        injectRace = false;
        seedFile(metadataPath, updatedV1);
      }
    };

    await expect(
      migrateNotebookPackageAtPath(fs, {
        packageRoot: legacyRoot,
        workspaceRoot,
      })
    ).rejects.toBeInstanceOf(NotebookExternalConflictError);
    expect(readFileSync(metadataPath, 'utf8')).toBe(updatedV1);

    const retried = await migrateNotebookPackageAtPath(fs, {
      packageRoot: legacyRoot,
      workspaceRoot,
    });
    expect(JSON.stringify(retried?.parsed.content)).toContain('external v1 winner');
    expect(
      [...snapshotFiles().entries()].find(([path]) =>
        path.includes('/.forge/migrations/v1-notebook-')
      )?.[1]
    ).toBe(updatedV1);
  });

  it('removes completed stage files but retains immutable payload revision history', async () => {
    seedFile(metadataPath, V1);
    await publishNotebookPackageV2(fs, { ...migrationInput(), content: TABLE_CONTENT });
    const oldPayloads = [...snapshotFiles().keys()].filter((path) =>
      path.includes('/.forge/blocks/')
    );
    expect(oldPayloads).toHaveLength(1);
    seedFile(`${legacyRoot}/.forge/notebook.md.dnaforge-stage-abandoned-1`, 'old bytes');

    await publishNotebookPackageV2(fs, {
      ...migrationInput(),
      sourceShape: 'v2-package',
      existingMetadataRaw: readFileSync(metadataPath, 'utf8'),
      formerAuthorityRaw: null,
      content: notebookContent('plain replacement'),
    });

    expect([...snapshotFiles().keys()].some((path) => path.includes('dnaforge-stage'))).toBe(false);
    const currentPayloads = [...snapshotFiles().keys()].filter((path) =>
      path.includes('/.forge/blocks/')
    );
    expect(currentPayloads).toEqual(expect.arrayContaining(oldPayloads));
  });

  it('keeps payloads referenced by an external revision restored immediately after publish', async () => {
    seedFile(metadataPath, V1);
    const initial = await publishNotebookPackageV2(fs, {
      ...migrationInput(),
      content: TABLE_CONTENT,
    });
    const externalRevision = readFileSync(markdownPath, 'utf8');
    const externalPayloads = [...snapshotFiles().keys()].filter((path) =>
      path.includes('/.forge/blocks/')
    );
    expect(externalPayloads).toHaveLength(1);
    const originalAtomicWrite = fs.writeWorkspaceTextFileAtomic.bind(fs);
    let restoreExternalRevision = true;
    fs.writeWorkspaceTextFileAtomic = async (input) => {
      const result = await originalAtomicWrite(input);
      if (restoreExternalRevision && input.path === markdownPath) {
        restoreExternalRevision = false;
        seedFile(markdownPath, externalRevision);
      }
      return result;
    };

    await expect(
      publishNotebookPackageV2(fs, {
        ...migrationInput(),
        sourceShape: 'v2-package',
        existingMetadataRaw: readFileSync(metadataPath, 'utf8'),
        formerAuthorityRaw: null,
        content: notebookContent('local replacement'),
        expectedCanonicalFingerprint: initial.canonicalFingerprint,
      })
    ).rejects.toBeInstanceOf(NotebookExternalConflictError);

    expect(readFileSync(markdownPath, 'utf8')).toBe(externalRevision);
    expect(externalPayloads.every((path) => existsSync(path))).toBe(true);
    await expect(readNotebookPackageV2(fs, legacyRoot)).resolves.toMatchObject({
      parsed: { content: TABLE_CONTENT },
    });
  });

  it.each(['folder/../../benign-canary', 'C:\\..\\benign-canary'])(
    'uses an opaque notebook id only as archive data, never as a path component (%s)',
    async (id) => {
      seedFile(metadataPath, V1);
      await publishNotebookPackageV2(fs, { ...migrationInput(), id });

      const archivePaths = [...snapshotFiles().keys()].filter((path) =>
        path.includes('/migrations/')
      );
      expect(archivePaths).toHaveLength(1);
      expect(
        archivePaths.every((path) => path.startsWith(`${legacyRoot}/.forge/migrations/`))
      ).toBe(true);
      expect(archivePaths.every((path) => !path.includes(id))).toBe(true);
      expect(archivePaths.some((path) => /v1-notebook-[a-f0-9]{64}\.json$/.test(path))).toBe(true);
    }
  );

  it('allows Keep my edits to replace the exact external revision it authorized', async () => {
    seedFile(metadataPath, V1);
    await publishNotebookPackageV2(fs, migrationInput());
    const original = readFileSync(markdownPath, 'utf8');
    const external = original.replace('legacy', 'external accepted revision');
    seedFile(markdownPath, external);
    const v2Raw = readFileSync(metadataPath, 'utf8');
    const local = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'local kept revision' }] }],
    };

    const result = await publishNotebookPackageV2(fs, {
      ...migrationInput(),
      sourceShape: 'v2-package',
      existingMetadataRaw: v2Raw,
      formerAuthorityRaw: null,
      content: local,
      expectedCanonicalFingerprint: contentFingerprint(external),
      expectedProjectionContent: migrationInput().content,
    });

    expect(result.parsed.content).toEqual(local);
    expect(result.canonicalFingerprint).toBe(
      contentFingerprint(readFileSync(markdownPath, 'utf8'))
    );
  });

  it('serializes concurrent publishers and rejects the stale second compare-and-swap', async () => {
    seedFile(metadataPath, V1);
    const initial = await publishNotebookPackageV2(fs, migrationInput());
    const v2Raw = readFileSync(metadataPath, 'utf8');
    const firstContent = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'first publisher' }] }],
    };
    const secondContent = {
      type: 'doc',
      content: [{ type: 'paragraph', content: [{ type: 'text', text: 'second publisher' }] }],
    };

    const [first, second] = await Promise.allSettled([
      publishNotebookPackageV2(fs, {
        ...migrationInput(),
        sourceShape: 'v2-package',
        existingMetadataRaw: v2Raw,
        formerAuthorityRaw: null,
        content: firstContent,
        expectedCanonicalFingerprint: initial.canonicalFingerprint,
      }),
      publishNotebookPackageV2(fs, {
        ...migrationInput(),
        sourceShape: 'v2-package',
        existingMetadataRaw: v2Raw,
        formerAuthorityRaw: null,
        content: secondContent,
        expectedCanonicalFingerprint: initial.canonicalFingerprint,
      }),
    ]);

    expect(first.status).toBe('fulfilled');
    expect(second).toMatchObject({
      status: 'rejected',
      reason: expect.any(NotebookExternalConflictError),
    });
    expect((await readNotebookPackageV2(fs, legacyRoot)).parsed.content).toEqual(firstContent);
    expect([...snapshotFiles().keys()].some((path) => path.includes('.dnaforge-tmp-'))).toBe(false);
  });

  it.each(['after-root-move', 'after-inner-markdown-move'] as const)(
    'recovers an interrupted package rename %s',
    async (interruption) => {
      seedFile(metadataPath, V1);
      await publishNotebookPackageV2(fs, migrationInput());
      await prepareNotebookPackageRename(fs, {
        packageRoot: legacyRoot,
        nextPackageRoot: renamedRoot,
        title: 'Renamed',
        workspaceRoot,
      });
      const preparedJournal = readFileSync(`${legacyRoot}/.forge/notebook-rename.json`, 'utf8');
      const staleMetadataRaw = readFileSync(metadataPath, 'utf8');
      expect(preparedJournal).toContain('"packageDepthFromWorkspaceRoot": 1');
      expect(preparedJournal).not.toContain('"workspaceRoot"');
      expect(preparedJournal).not.toContain(workspaceRoot);
      renameSync(legacyRoot, renamedRoot);
      if (interruption === 'after-inner-markdown-move') {
        await fs.rename(`${renamedRoot}/Legacy.md`, `${renamedRoot}/Renamed.md`);
      }

      const recovered = await readNotebookPackageV2(fs, renamedRoot, staleMetadataRaw);

      expect(recovered.metadata).toMatchObject({
        id: 'raw-id',
        title: 'Renamed',
        authority: { path: 'Renamed.md' },
      });
      expect(recovered.parsed.content).toEqual(migrationInput().content);
      expect(existsSync(`${renamedRoot}/Renamed.md`)).toBe(true);
      expect(existsSync(`${renamedRoot}/Legacy.md`)).toBe(false);
      expect(readFileSync(`${renamedRoot}/.forge/notebook-rename.json`, 'utf8')).toContain(
        '"state": "complete"'
      );
    }
  );

  it.each(['after-root-move', 'after-inner-markdown-move'] as const)(
    'recovers a markerless external rewrite after an interrupted rename %s',
    async (interruption) => {
      seedFile(metadataPath, V1);
      await publishNotebookPackageV2(fs, migrationInput());
      seedFile(markdownPath, '# Legacy\n\nExternal **revision**.\n');
      await prepareNotebookPackageRename(fs, {
        packageRoot: legacyRoot,
        nextPackageRoot: renamedRoot,
        title: 'Renamed',
        workspaceRoot,
      });
      renameSync(legacyRoot, renamedRoot);
      if (interruption === 'after-inner-markdown-move')
        await fs.rename(`${renamedRoot}/Legacy.md`, `${renamedRoot}/Renamed.md`);
      const recovered = await readNotebookPackageV2(fs, renamedRoot);
      expect(recovered.metadata).toMatchObject({
        id: 'raw-id',
        title: 'Renamed',
        authority: { path: 'Renamed.md' },
      });
      expect(JSON.stringify(recovered.parsed.content)).toContain('revision');
      expect(recovered.markdown).toContain('External **revision**.');
    }
  );

  it('fails closed when marked v2 Markdown is malformed instead of restoring stale input', async () => {
    seedFile(metadataPath, V1);
    await publishNotebookPackageV2(fs, migrationInput());
    const malformed = '<!-- dnaforge:notebook {"codecVersion":999} -->\nexternal bytes\n';
    seedFile(markdownPath, malformed);

    await expect(publishNotebookPackageV2(fs, migrationInput())).rejects.toThrow();
    expect(readFileSync(markdownPath, 'utf8')).toBe(malformed);
  });
});

describe('notebook write failure causes', () => {
  async function failureFixture(boundary: 'canonical Markdown' | 'v1 metadata') {
    seedFile(metadataPath, V1);
    if (boundary === 'canonical Markdown') {
      const initial = await publishNotebookPackageV2(fs, migrationInput());
      return {
        targetPath: markdownPath,
        input: {
          ...migrationInput(),
          sourceShape: 'v2-package' as const,
          existingMetadataRaw: readFileSync(metadataPath, 'utf8'),
          formerAuthorityRaw: null,
          content: notebookContent('Retained local draft'),
          expectedCanonicalFingerprint: initial.canonicalFingerprint,
        },
      };
    }
    return {
      targetPath: metadataPath,
      input: { ...migrationInput(), content: notebookContent('Retained local draft') },
    };
  }

  describe.each(['canonical Markdown', 'v1 metadata'] as const)('%s', (boundary) => {
    it.each(['EACCES', 'EPERM'] as const)(
      'retains the original %s error and cause',
      async (code) => {
        const { targetPath, input } = await failureFixture(boundary);
        const before = readFileSync(targetPath, 'utf8');
        const cause = new Error('The operating system refused publication.');
        const originalError = Object.assign(new Error(`${code}: publication refused`, { cause }), {
          code,
          syscall: 'rename',
          path: targetPath,
        });
        const write = fs.writeWorkspaceTextFileAtomic.bind(fs);
        let attempted = false;
        fs.writeWorkspaceTextFileAtomic = async (request) => {
          if (request.path === targetPath) {
            attempted = true;
            throw originalError;
          }
          return write(request);
        };

        const failure: unknown = await publishNotebookPackageV2(fs, input).then(
          () => undefined,
          (error) => error
        );

        expect(attempted).toBe(true);
        expect(readFileSync(targetPath, 'utf8')).toBe(before);
        expect(
          [...snapshotFiles().keys()].filter((path) => path.includes('dnaforge-stage'))
        ).toEqual([]);
        expect(failure).toBe(originalError);
        expect(failure).toHaveProperty('code', code);
        expect((failure as Error).cause).toBe(cause);
      }
    );

    it('retains the typed precondition failure as the conflict cause', async () => {
      const { targetPath, input } = await failureFixture(boundary);
      const before = readFileSync(targetPath, 'utf8');
      const originalError = new WorkspaceFilePreconditionError(
        'Notebook artifact changed since it was opened; reload it before saving.'
      );
      const write = fs.writeWorkspaceTextFileAtomic.bind(fs);
      let attempted = false;
      fs.writeWorkspaceTextFileAtomic = async (request) => {
        if (request.path === targetPath) {
          attempted = true;
          throw originalError;
        }
        return write(request);
      };

      const failure: unknown = await publishNotebookPackageV2(fs, input).then(
        () => undefined,
        (error) => error
      );

      expect(attempted).toBe(true);
      expect(readFileSync(targetPath, 'utf8')).toBe(before);
      expect([...snapshotFiles().keys()].filter((path) => path.includes('dnaforge-stage'))).toEqual(
        []
      );
      expect(failure).toBeInstanceOf(NotebookExternalConflictError);
      expect((failure as Error).cause).toBe(originalError);
    });
  });
});
