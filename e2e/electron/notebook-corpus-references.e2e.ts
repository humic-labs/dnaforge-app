// @electron-lane linux
import { test as base } from './electron-fixtures';
import { expect, type Page } from '@playwright/test';
import { createTestWorkspace } from './fixtures/git-workspace';
import { sequenceFixtureCatalogPath } from './helpers/workspace-file-tree-readiness';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import {
  notebookPayloadPathsFromMarkdown,
  parseNotebookMarkdown,
} from '../../apps/desktop/src/db/notebook-markdown-codec';
import { notebookPackagePaths } from '../../apps/desktop/src/db/notebook-package';
import {
  parseSequencePackageDocument,
  sequencePackagePaths,
} from '../../apps/desktop/src/db/sequence-package';

const SAMPLES = join(
  __dirname,
  '../../apps/desktop/resources/sample-workspaces/standard-samples/workspace'
);
const CORPUS_DIR = join(SAMPLES, 'notebooks');

function corpusEntries(): string[] {
  return readdirSync(CORPUS_DIR)
    .filter((name) => /^\d\d — /.test(name))
    .sort();
}

interface MentionAttrs {
  entityType?: string;
  entityId?: string | null;
  label?: string;
  path?: string | null;
  objectUuid?: string | null;
}

function mentionsOfDoc(notebookJson: string): MentionAttrs[] {
  const out: MentionAttrs[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    const n = node as { type?: string; attrs?: MentionAttrs; content?: unknown[] };
    if (n.type === 'mention' && n.attrs) out.push(n.attrs);
    if (n.content) walk(n.content);
  };
  walk((JSON.parse(notebookJson) as { content?: unknown }).content);
  return out;
}

function mentionsOfCanonicalNotebook(packageRoot: string): MentionAttrs[] {
  const markdownPath = notebookPackagePaths(packageRoot).markdownPath;
  const markdown = readFileSync(markdownPath, 'utf8');
  const payloads = new Map(
    notebookPayloadPathsFromMarkdown(markdown).map((relativePath) => [
      relativePath,
      readFileSync(join(packageRoot, relativePath), 'utf8'),
    ])
  );
  return mentionsOfDoc(JSON.stringify(parseNotebookMarkdown({ markdown, payloads }).content));
}

function targetOf(attrs: MentionAttrs): string | null {
  if (attrs.entityType !== 'sequence') return null;
  if (typeof attrs.path === 'string' && attrs.path) return attrs.path;
  if (typeof attrs.entityId === 'string' && attrs.entityId.includes('/')) return attrs.entityId;
  return null;
}

function corpusTargets(): string[] {
  const targets = new Set<string>();
  for (const entry of corpusEntries()) {
    const json = readFileSync(join(CORPUS_DIR, entry, '.forge', 'notebook.json'), 'utf8');
    for (const attrs of mentionsOfDoc(json)) {
      const t = targetOf(attrs);
      if (t) targets.add(t);
    }
  }
  return [...targets].sort();
}

async function expectSequenceTabsClosed(page: Page, context: string): Promise<void> {
  await expect
    .poll(
      async () => ({
        sequenceTabs: await page.locator('[data-tab-type="sequence"]').count(),
        sequenceViewers: await page.locator('[data-testid="sequence-viewer-container"]').count(),
      }),
      { timeout: 5_000, message: context }
    )
    .toEqual({ sequenceTabs: 0, sequenceViewers: 0 });
}

function stageCorpus(root: string): void {
  for (const entry of corpusEntries()) {
    const from = join(CORPUS_DIR, entry);
    const to = join(root, 'notebooks', entry);
    mkdirSync(to, { recursive: true });
    cpSync(from, to, { recursive: true });
  }
  for (const rel of corpusTargets()) {
    const dest = join(root, rel);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(join(SAMPLES, rel), dest, { recursive: true });
  }
}

const test = base.extend<{ decoy: { dir: string } }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'corpus-owner' });
    stageCorpus(ws.dir);
    ws.git('add .');
    ws.git('commit -m "notebook corpus + referenced parts"');
    await use(ws);
    ws.cleanup();
  },
});

test.describe('shipped notebook corpus', () => {
  test('every corpus entry references only files that EXIST in the samples', async () => {
    const entries = corpusEntries();
    expect(entries.length, 'the corpus must actually ship').toBeGreaterThanOrEqual(15);

    const missing: string[] = [];
    for (const entry of entries) {
      const json = readFileSync(join(CORPUS_DIR, entry, '.forge', 'notebook.json'), 'utf8');
      for (const attrs of mentionsOfDoc(json)) {
        const target = targetOf(attrs);
        if (target && !existsSync(join(SAMPLES, target))) missing.push(`${entry} -> ${target}`);
      }
    }
    expect(missing, `corpus references files that do not ship:\n${missing.join('\n')}`).toEqual([]);
  });

  test('the corpus is genuinely INTERLINKED, not 18 isolated notes', async () => {
    const ids = new Set<string>();
    const pageRefs: string[] = [];
    for (const entry of corpusEntries()) {
      const raw = readFileSync(join(CORPUS_DIR, entry, '.forge', 'notebook.json'), 'utf8');
      ids.add((JSON.parse(raw) as { id: string }).id);
      for (const attrs of mentionsOfDoc(raw)) {
        if (attrs.entityType === 'page' && attrs.entityId) pageRefs.push(attrs.entityId);
      }
    }
    expect(pageRefs.length, 'entries must cite each other').toBeGreaterThanOrEqual(30);
    const dangling = pageRefs.filter((id) => !ids.has(id));
    expect(dangling, `cross-entry links point at ids that do not exist: ${dangling}`).toEqual([]);
  });

  test('a page link is back-filled with a portable path, labelled honestly, and opens', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(240_000);
    const sourceEntry = '02 — Part inventory and incoming QC';
    const targetLabel = '01 — Programme charter';
    const sourcePackageRoot = join(workspace.dir, 'notebooks', sourceEntry);

    await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 60_000 });
    await page.locator('[data-testid="file-tree-item"]', { hasText: 'notebooks' }).first().click();
    const sourceItem = page
      .locator('[data-testid="file-tree-item"]', { hasText: sourceEntry })
      .first();
    await sourceItem.waitFor({ timeout: 20_000 });
    await sourceItem.dblclick();
    await page.waitForSelector('.ProseMirror', { timeout: 20_000 });

    const repairedPath = await expect
      .poll(
        () =>
          mentionsOfCanonicalNotebook(sourcePackageRoot).find(
            (attrs) => attrs.entityType === 'page' && attrs.label === targetLabel
          )?.path ?? null,
        { timeout: 60_000, message: 'page reference never gained a portable path' }
      )
      .not.toBeNull()
      .then(
        () =>
          mentionsOfCanonicalNotebook(sourcePackageRoot).find(
            (attrs) => attrs.entityType === 'page' && attrs.label === targetLabel
          )?.path
      );

    expect(repairedPath).toEqual(expect.any(String));
    expect(repairedPath).not.toMatch(/^([/\\]|[A-Za-z]:)/);
    expect(repairedPath).not.toContain('..');
    expect(existsSync(join(workspace.dir, repairedPath!))).toBe(true);

    const mention = page.locator('[data-testid="mention-node"]', { hasText: targetLabel }).first();
    await expect(mention).toBeVisible();
    await expect(mention).toHaveAttribute('data-path', repairedPath!);

    const chip = mention.locator('[data-testid="mention-chip"]');
    await expect(chip).not.toHaveAttribute('data-local-only', 'true');
    await expect(chip).not.toHaveAttribute('aria-label', /this workspace only/i);

    await chip.click();
    const activeTargetTab = page
      .locator('[role="tab"][aria-selected="true"][data-tab-type="page"]')
      .filter({ hasText: 'Programme charter — burden-aware three-input logic in E. coli' });
    await expect(activeTargetTab).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('Page not found')).toHaveCount(0);
  });

  test('a LEGACY-shaped corpus reference still has something to repair', async ({
    page,
    workspace,
  }) => {
    test.setTimeout(240_000);
    const sourceEntry = '02 — Part inventory and incoming QC';
    const title = 'Legacy corpus reference';
    const shipped = mentionsOfDoc(
      readFileSync(join(CORPUS_DIR, sourceEntry, '.forge', 'notebook.json'), 'utf8')
    ).find((attrs) => attrs.entityType === 'sequence' && attrs.label === 'E1010m (mRFP)');
    expect(shipped?.path, 'the corpus entry must cite its E1010m package').toEqual(
      expect.any(String)
    );
    const packagePath = String(shipped?.path);
    const label = String(shipped?.label);
    const document = parseSequencePackageDocument(
      readFileSync(sequencePackagePaths(join(workspace.dir, packagePath)).metaPath, 'utf8')
    );

    await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 60_000 });
    await page.evaluate(
      ({ label, packagePath, title }) =>
        (
          window as unknown as {
            __test: {
              seedNotebookReferencePage: (input: {
                title: string;
                open: boolean;
                refs: Array<{
                  label: string;
                  entityType: string;
                  entityId: string;
                  path: null;
                  contentHash: null;
                }>;
              }) => Promise<string>;
            };
          }
        ).__test.seedNotebookReferencePage({
          title,
          open: false,
          refs: [
            { label, entityType: 'sequence', entityId: packagePath, path: null, contentHash: null },
          ],
        }),
      { label, packagePath, title }
    );

    const notebookRoot = join(workspace.dir, title);
    await expect
      .poll(
        () =>
          existsSync(notebookPackagePaths(notebookRoot).markdownPath)
            ? mentionsOfCanonicalNotebook(notebookRoot).length
            : 0,
        { timeout: 30_000, message: 'the seeded corpus reference was never saved' }
      )
      .toBeGreaterThan(0);
    let legacyCount = 0;
    for (const attrs of mentionsOfCanonicalNotebook(notebookRoot)) {
      if (attrs.entityType !== 'sequence') continue;
      if (!attrs.path && !attrs.objectUuid && attrs.entityId?.includes('/')) legacyCount += 1;
    }
    expect(
      legacyCount,
      'the seeded corpus reference must start in the legacy shape'
    ).toBeGreaterThan(0);

    await page.reload();
    await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 60_000 });
    const notebookItem = page.locator('[data-testid="file-tree-item"]', { hasText: title }).first();
    await notebookItem.waitFor({ timeout: 30_000 });
    await notebookItem.dblclick();
    await page.waitForSelector('.ProseMirror', { timeout: 30_000 });

    await expect
      .poll(() => mentionsOfCanonicalNotebook(notebookRoot)[0]?.path ?? null, {
        timeout: 60_000,
        message: 'the legacy corpus reference was never repaired to its package identity',
      })
      .not.toBeNull();
    const [repaired] = mentionsOfCanonicalNotebook(notebookRoot);
    expect(repaired).toMatchObject({ entityId: document.id, path: packagePath });
    expect(repaired.path).not.toMatch(/^([/\\]|[A-Za-z]:)/);
    expect(existsSync(join(workspace.dir, String(repaired.path)))).toBe(true);

    await page
      .locator('[data-testid="mention-node"]', { hasText: label })
      .first()
      .locator('[data-testid="mention-chip"]')
      .click();
    await expect(page.getByTestId('sequence-loaded').filter({ visible: true })).toHaveAttribute(
      'data-document-id',
      document.id,
      { timeout: 30_000 }
    );
  });

  test('EVERY distinct corpus reference opens its file', async ({ page, workspace }) => {
    test.setTimeout(900_000);
    await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 60_000 });

    const targets = corpusTargets();
    expect(targets.length, 'the corpus must reference many files').toBeGreaterThanOrEqual(25);
    const references = targets.map((target) => ({
      target,
      documentId: parseSequencePackageDocument(
        readFileSync(sequencePackagePaths(join(workspace.dir, target)).metaPath, 'utf8')
      ).id,
    }));
    expect(new Set(references.map(({ documentId }) => documentId)).size).toBe(targets.length);

    const failures: string[] = [];
    for (const { target, documentId } of references) {
      await page.evaluate(() => window.__test?.closeAllTabs?.());
      await expectSequenceTabsClosed(page, `sequence tabs did not close before opening ${target}`);
      await page.evaluate(
        ({ rel, root }) =>
          window.dispatchEvent(
            new CustomEvent('waypoint:open-entity', {
              detail: {
                entityType: 'sequence',
                entityId: rel,
                label: rel.split('/').pop(),
                path: rel,
                owningRoot: root,
              },
            })
          ),
        { rel: target, root: workspace.dir }
      );
      try {
        await expect(page.getByTestId('sequence-loaded').filter({ visible: true })).toHaveAttribute(
          'data-document-id',
          documentId,
          { timeout: 20_000 }
        );
      } catch (error) {
        failures.push(`${target}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }

    expect(
      failures,
      `${failures.length} of ${references.length} corpus references failed to load the expected document:\n${failures.join('\n')}`
    ).toEqual([]);
  });
});

test('a reference resolves in its OWN workspace, not a same-named decoy', async ({
  page,
  workspace: owner,
}) => {
  test.setTimeout(240_000);

  const REL = 'sequences/kits/moclo-cidar/E1010m_CD/E1010m_CD.gb';
  const ownerAbs = join(owner.dir, REL);
  expect(existsSync(ownerAbs), 'the owning workspace must have the real part').toBe(true);
  const ownerDocumentId = parseSequencePackageDocument(
    readFileSync(sequencePackagePaths(dirname(ownerAbs)).metaPath, 'utf8')
  ).id;

  const decoy = createTestWorkspace({ name: 'decoy-other' });
  try {
    const decoyAbs = join(decoy.dir, REL);
    mkdirSync(dirname(decoyAbs), { recursive: true });
    const decoyGb = [
      'LOCUS       DECOY                     60 bp    DNA     circular SYN',
      'DEFINITION  DECOY — must never be what a corpus reference opens.',
      'ORIGIN',
      '        1 aaaaaaaaaa aaaaaaaaaa aaaaaaaaaa aaaaaaaaaa aaaaaaaaaa aaaaaaaaaa',
      '//',
      '',
    ].join('\n');
    writeFileSync(decoyAbs, decoyGb);
    decoy.git('add .');
    decoy.git('commit -m "decoy workspace"');

    await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 60_000 });

    const roots = [realpathSync(owner.dir), realpathSync(decoy.dir)];
    await page.evaluate((paths) => window.__test!.setWorkspaceFoldersForTest(paths), roots);
    await expect
      .poll(
        () =>
          page.evaluate(async () => {
            const mounted: Array<{ path: string; pinned?: boolean }> =
              await window.__test!.getWorkspaceFoldersForTest();
            return mounted
              .filter((folder) => !folder.pinned)
              .map((folder) => folder.path)
              .sort();
          }),
        { timeout: 20_000, message: 'the owning and decoy workspaces must both be mounted' }
      )
      .toEqual([...roots].sort());

    let decoyDocumentId: string | null = null;
    const decoyRoot = realpathSync(decoy.dir);
    await expect
      .poll(
        async () => {
          decoyDocumentId = await page.evaluate(
            (decoyPath) => window.__test!.resolveSequenceDocumentIdForSource(decoyPath),
            sequenceFixtureCatalogPath(decoyRoot, join(decoyRoot, REL))
          );
          return decoyDocumentId;
        },
        { timeout: 20_000, message: 'same-named decoy file was not cataloged' }
      )
      .toEqual(expect.any(String));
    expect(decoyDocumentId, 'the decoy must have a different document identity').not.toBe(
      ownerDocumentId
    );

    await page.evaluate(() => window.__test?.closeAllTabs?.());
    await expectSequenceTabsClosed(page, 'sequence tabs did not close before the owner-root probe');
    await page.evaluate(
      ({ rel, root }) =>
        window.dispatchEvent(
          new CustomEvent('waypoint:open-entity', {
            detail: {
              entityType: 'sequence',
              entityId: rel,
              label: 'E1010m',
              path: rel,
              owningRoot: root,
            },
          })
        ),
      { rel: REL, root: owner.dir }
    );

    await expect(
      page.getByTestId('sequence-loaded'),
      'the reference must present the document identified by the owning package'
    ).toHaveAttribute('data-document-id', ownerDocumentId, { timeout: 30_000 });
  } finally {
    decoy.cleanup();
  }
});
