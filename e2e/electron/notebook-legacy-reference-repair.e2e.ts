// @electron-lane linux
import { test as base } from './electron-fixtures';
import { expect } from '@playwright/test';
import { createTestWorkspace } from './fixtures/git-workspace';
import { waitForPackagedSequence } from './helpers/workspace-file-tree-readiness';
import { cpSync, mkdirSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { notebookPayloadPathsFromMarkdown } from '../../apps/desktop/src/db/notebook-markdown-codec';

const FIXTURE = join(
  __dirname,
  '../../apps/desktop/resources/sample-workspaces/standard-samples/workspace',
  'sequences/kits/moclo-cidar/E1010m_CD/E1010m_CD.gb'
);

const ORIGINAL_REL = 'sequences/E1010m_CD.gb';
const DISPLAY_LABEL = 'E1010m (mRFP)';
const NOTEBOOK_TITLE = 'Legacy cloning log';

const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'legacy-reference-repair' });
    const dest = join(ws.dir, ORIGINAL_REL);
    mkdirSync(dirname(dest), { recursive: true });
    cpSync(FIXTURE, dest);
    ws.git('add .');
    ws.git('commit -m "a sequence referenced by an old notebook"');
    await use(ws);
    ws.cleanup();
  },
});

function mentionAttrsOf(content: unknown): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== 'object') return;
    const n = node as { type?: string; attrs?: Record<string, unknown>; content?: unknown[] };
    if (n.type === 'mention' && n.attrs) found.push(n.attrs);
    if (n.content) walk(n.content);
  };
  walk(content);
  return found;
}

function canonicalMentionAttrs(packageRoot: string): Record<string, unknown>[] {
  const markdownPath = join(packageRoot, `${NOTEBOOK_TITLE}.md`);
  const markdown = readFileSync(markdownPath, 'utf8');
  return notebookPayloadPathsFromMarkdown(markdown).flatMap((relativePath) => {
    const payload = JSON.parse(readFileSync(join(packageRoot, relativePath), 'utf8')) as {
      node?: unknown;
    };
    return mentionAttrsOf(payload.node);
  });
}

test('a pre-record reference is repaired on open and opens its file again', async ({
  page,
  workspace,
}) => {
  test.setTimeout(240_000);

  await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 30_000 });

  const pageId = await page.evaluate(
    async ({ label, legacyPath, title }) => {
      const bridge = (
        window as unknown as {
          __test: {
            seedNotebookReferencePage: (input: {
              title?: string;
              open?: boolean;
              refs: Array<{
                label: string;
                entityType?: string;
                entityId?: string | null;
                path?: string | null;
                contentHash?: string | null;
              }>;
            }) => Promise<string>;
          };
        }
      ).__test;
      return await bridge.seedNotebookReferencePage({
        title,
        open: false,
        refs: [
          { label, entityType: 'sequence', entityId: legacyPath, path: null, contentHash: null },
        ],
      });
    },
    { label: DISPLAY_LABEL, legacyPath: ORIGINAL_REL, title: NOTEBOOK_TITLE }
  );

  expect(pageId, 'the seeded notebook must exist').toBeTruthy();

  const notebookRoot = join(workspace.dir, NOTEBOOK_TITLE);
  const notebookJson = join(notebookRoot, '.forge', 'notebook.json');
  const notebookMarkdown = join(notebookRoot, `${NOTEBOOK_TITLE}.md`);
  await expect.poll(() => existsSync(notebookJson), { timeout: 30_000 }).toBe(true);
  await expect.poll(() => existsSync(notebookMarkdown), { timeout: 30_000 }).toBe(true);

  await expect
    .poll(() => canonicalMentionAttrs(notebookRoot).length, { timeout: 20_000 })
    .toBeGreaterThan(0);
  const [before] = canonicalMentionAttrs(notebookRoot);
  expect(before.objectUuid ?? null, 'seeded chip must start with NO durable id').toBeNull();
  expect(before.path ?? null, 'seeded chip must start with NO portable path').toBeNull();
  expect(before.entityId, 'the legacy shape stores the original PATH in entityId').toBe(
    ORIGINAL_REL
  );

  const from = join(workspace.dir, ORIGINAL_REL);
  const { packageRoot } = await waitForPackagedSequence(workspace.dir, from);
  expect(existsSync(from)).toBe(false);

  const currentCatalogPaths = () =>
    page.evaluate(async (path) => {
      const rows = await (
        window as unknown as {
          __test: {
            queryCatalogFiles: (
              pattern: string
            ) => Promise<Array<{ path: string; status: string }>>;
          };
        }
      ).__test.queryCatalogFiles(`${path}%`);
      return rows.filter((row) => row.status === 'current').map((row) => row.path);
    }, dirname(from));
  await expect.poll(currentCatalogPaths, { timeout: 30_000 }).toContain(packageRoot);
  expect(await currentCatalogPaths()).not.toContain(from);

  await page.reload();
  await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 30_000 });

  const item = page.locator('[data-testid="file-tree-item"]', { hasText: NOTEBOOK_TITLE }).first();
  await item.waitFor({ timeout: 30_000 });
  await item.dblclick();
  await page.waitForSelector('.ProseMirror', { timeout: 30_000 });

  await expect
    .poll(() => canonicalMentionAttrs(notebookRoot)[0]?.objectUuid ?? null, {
      timeout: 60_000,
      message:
        'the legacy reference was never repaired: it still has no durable id, so it can ' +
        'never resolve and the link stays dead',
    })
    .not.toBeNull();

  const [after] = canonicalMentionAttrs(notebookRoot);
  expect(after.path, 'the repair must write the CURRENT packaged path').toBe(
    relative(workspace.dir, packageRoot).split(sep).join('/')
  );
  expect(after.label).toBe(DISPLAY_LABEL);
  expect(String(after.contentHash ?? '')).not.toMatch(/^git:/);

  await expect(page.locator('[data-testid="sequence-viewer-container"]')).toHaveCount(0);
  await page.locator('[data-testid="mention-chip"]').first().click();
  await expect(
    page.locator('[data-testid="sequence-viewer-container"]'),
    'the repaired reference still does not open its file'
  ).toHaveCount(1, { timeout: 30_000 });
});
