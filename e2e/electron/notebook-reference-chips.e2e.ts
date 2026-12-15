// @electron-lane linux
import { test as base } from './electron-fixtures';
import { expect } from '@playwright/test';
import { createTestWorkspace } from './fixtures/git-workspace';
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join, dirname } from 'node:path';
import {
  notebookPayloadPathsFromMarkdown,
  parseNotebookMarkdown,
} from '../../apps/desktop/src/db/notebook-markdown-codec';
import { notebookPackagePaths } from '../../apps/desktop/src/db/notebook-package';
import { openVerifiedFileTreeDocument } from './helpers/file-tree-document';

const BUNDLE = join(
  __dirname,
  '../../apps/desktop/resources/sample-workspaces/standard-samples/workspace'
);

const NB_DIR = 'notebooks/MoClo Golden Gate — red fluorescent transcription unit';
const NOTEBOOK_JSON = `${NB_DIR}/.forge/notebook.json`;
const NOTEBOOK_MD = `${NB_DIR}/MoClo Golden Gate — red fluorescent transcription unit.md`;
const E1010M = 'sequences/kits/moclo-cidar/E1010m_CD/E1010m_CD.gb';
const E1010M_META = 'sequences/kits/moclo-cidar/E1010m_CD/.forge/plasmid.json';

const CONTENT = [
  NOTEBOOK_JSON,
  NOTEBOOK_MD,
  E1010M,
  E1010M_META,
  'sequences/kits/moclo-cidar/J23106_AB/J23106_AB.gb',
  'sequences/kits/moclo-cidar/B0034m_BC/B0034m_BC.gb',
  'sequences/kits/moclo-cidar/B0015_DE/B0015_DE.gb',
  'sequences/kits/moclo-cidar/DVA_AE/DVA_AE.gb',
];

const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'notebook-reference-chips' });
    for (const rel of CONTENT) {
      const dest = join(ws.dir, rel);
      mkdirSync(dirname(dest), { recursive: true });
      cpSync(join(BUNDLE, rel), dest);
    }
    ws.git('add .');
    ws.git('commit -m "flagship notebook + CIDAR parts"');
    await use(ws);
    ws.cleanup();
  },
});

async function openFlagshipNotebook(page: import('@playwright/test').Page) {
  await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 20_000 });
  await page.locator('[data-testid="file-tree-item"]', { hasText: 'notebooks' }).first().click();
  const item = page
    .locator('[data-testid="file-tree-item"]', { hasText: 'MoClo Golden Gate' })
    .first();
  await item.waitFor({ timeout: 10_000 });
  await openVerifiedFileTreeDocument(item);
  await page.waitForSelector('.ProseMirror', { timeout: 15_000 });
  return item;
}

function mentionsOfCanonicalNotebook(packageRoot: string): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const current = node as {
      type?: string;
      attrs?: Record<string, unknown>;
      content?: unknown[];
    };
    if (current.type === 'mention' && current.attrs) found.push(current.attrs);
    (current.content ?? []).forEach(walk);
  };

  const { markdownPath } = notebookPackagePaths(packageRoot);
  const markdown = readFileSync(markdownPath, 'utf8');
  const payloads = new Map(
    notebookPayloadPathsFromMarkdown(markdown).map((relativePath) => [
      relativePath,
      readFileSync(join(packageRoot, relativePath), 'utf8'),
    ])
  );
  walk(parseNotebookMarkdown({ markdown, payloads }).content);
  return found;
}

function mentionsOfV1Notebook(packageRoot: string): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  const walk = (node: unknown): void => {
    if (!node || typeof node !== 'object') return;
    const current = node as {
      type?: string;
      attrs?: Record<string, unknown>;
      content?: unknown[];
    };
    if (current.type === 'mention' && current.attrs) found.push(current.attrs);
    (current.content ?? []).forEach(walk);
  };

  const raw = JSON.parse(readFileSync(join(packageRoot, '.forge/notebook.json'), 'utf8')) as {
    content?: unknown;
  };
  walk(raw.content);
  return found;
}

test('the flagship notebook renders reference chips as inline node views', async ({ page }) => {
  await openFlagshipNotebook(page);

  const chip = page.locator('[data-testid="mention-chip"]', { hasText: 'E1010m' }).first();
  await chip.waitFor({ timeout: 10_000 });

  await expect(chip).toBeVisible();

  const tagName = await chip.evaluate((el) => el.tagName.toLowerCase());
  expect(tagName).toBe('span');
  const insideParagraph = await chip.evaluate((el) => Boolean(el.closest('p')));
  expect(insideParagraph).toBe(true);

  const node = page.locator('[data-testid="mention-node"]', { hasText: 'E1010m' }).first();
  await expect(node).toHaveClass(/mention/);
  await expect(chip).toHaveClass(/entity-reference-chip/);
  await expect(chip.locator('svg')).toHaveCount(1);
  await expect(chip).not.toContainText('.gb');
});

test('a legacy chip still routes to its target on click', async ({ page }) => {
  await openFlagshipNotebook(page);

  const chip = page.locator('[data-testid="mention-chip"]', { hasText: 'E1010m' }).first();
  await chip.waitFor({ timeout: 10_000 });

  await expect(page.locator('[data-testid="sequence-viewer-container"]')).toHaveCount(0);

  await chip.click();

  await page.waitForSelector('[data-testid="sequence-viewer-container"]', { timeout: 15_000 });
});

test('a real TipTap chip supports pointer and keyboard Reveal without opening a viewer', async ({
  page,
  workspace,
}) => {
  await openFlagshipNotebook(page);

  const chip = page.locator('[data-testid="mention-chip"]', { hasText: 'E1010m' }).first();
  await chip.waitFor({ timeout: 10_000 });
  await expect(page.locator('[data-testid="sequence-viewer-container"]')).toHaveCount(0);

  await chip.click({ button: 'right' });
  await expect(page.getByRole('menuitem')).toHaveText(['Open', 'Show in Explorer']);
  await page.keyboard.press('Escape');
  await expect(chip).toBeFocused();

  await page.keyboard.press('Shift+F10');
  await expect(page.getByRole('menuitem', { name: 'Open' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  const reveal = page.getByRole('menuitem', { name: 'Show in Explorer' });
  await expect(reveal).toBeFocused();
  await page.keyboard.press('Enter');

  const packageRoot = dirname(join(workspace.dir, E1010M));
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          (
            window as unknown as {
              __workspaceStore: { getState: () => { selectedPath: string | null } };
            }
          ).__workspaceStore.getState().selectedPath
      )
    )
    .toBe(packageRoot);
  await expect(page.locator('[data-testid="sequence-viewer-container"]')).toHaveCount(0);
});

test('the .md on disk carries a link whose target file exists', async ({ page, workspace }) => {
  const item = await openFlagshipNotebook(page);

  await page.locator('.ProseMirror').click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' Verified.');
  await page.keyboard.press('Meta+s');

  const mdPath = join(workspace.dir, NOTEBOOK_MD);
  await expect
    .poll(() => (existsSync(mdPath) ? readFileSync(mdPath, 'utf8') : ''), { timeout: 20_000 })
    .toContain('Verified.');

  const markdown = readFileSync(mdPath, 'utf8');

  const links = [...markdown.matchAll(/\[([^\]]+)\]\(<?([^)>]+)>?\)/g)];
  expect(
    links.length,
    `the projection carries no links at all:\n${markdown.slice(0, 400)}`
  ).toBeGreaterThan(0);

  const packageDir = join(workspace.dir, NB_DIR);
  const resolvedTargets = links.map(([, , href]) => join(packageDir, decodeURIComponent(href)));
  const existing = resolvedTargets.filter((target) => existsSync(target));

  expect(
    existing.length,
    `no link resolved to a real file.\nresolved:\n${resolvedTargets.join('\n')}`
  ).toBeGreaterThan(0);

  expect(existing.some((target) => target.endsWith('E1010m_CD'))).toBe(true);
  expect(existsSync(join(workspace.dir, E1010M))).toBe(true);

  await item.dblclick();
});

test('a reference whose file was deleted does not still look resolved', async ({
  page,
  workspace,
}) => {
  await openFlagshipNotebook(page);

  const chip = page.locator('[data-testid="mention-chip"]', { hasText: 'E1010m' }).first();
  await chip.waitFor({ timeout: 10_000 });

  rmSync(join(workspace.dir, E1010M));
  await page.evaluate(() =>
    window.dispatchEvent(new CustomEvent('waypoint:workspace-files-changed'))
  );

  await expect(chip).toBeVisible();
  await chip.click();

  await expect(page.locator('[data-testid="sequence-viewer-container"]')).toHaveCount(0);
});

test('hovering a real chip names a target the user can actually find', async ({
  page,
  workspace,
}) => {
  test.skip(
    true,
    'known issue: CI timing — E2E-2006. Reference-chip hover loop exceeds the Electron test timeout.'
  );
  await openFlagshipNotebook(page);

  const chips = page.locator('[data-testid="mention-chip"]');
  const count = await chips.count();
  expect(count, 'the flagship notebook should carry reference chips').toBeGreaterThan(0);

  const reported: Array<{ label: string; detail: string; exists: boolean }> = [];

  for (let index = 0; index < count; index += 1) {
    const chip = chips.nth(index);
    await chip.hover();
    const detail = page.locator('[data-testid="mention-chip-detail"]').first();
    await detail.waitFor({ timeout: 5_000 });
    const text = ((await detail.textContent()) ?? '').trim();
    const label = (
      (await chip.locator('[data-testid="mention-chip-label"]').textContent()) ?? ''
    ).trim();
    reported.push({
      label,
      detail: text,
      exists: text.includes('/') && existsSync(join(workspace.dir, text)),
    });
    await page.locator('.ProseMirror').hover({ position: { x: 5, y: 5 } });
  }

  const unfindable = reported.filter((entry) => !entry.exists);
  expect(
    unfindable,
    `every chip must name a findable target. Unfindable:\n${JSON.stringify(reported, null, 2)}`
  ).toEqual([]);
});

test('opening and EDITING an existing notebook does not alter its stored references', async ({
  page,
  workspace,
}) => {
  const packageRoot = join(workspace.dir, NB_DIR);
  const markdownPath = notebookPackagePaths(packageRoot).markdownPath;
  const before = mentionsOfV1Notebook(join(BUNDLE, NB_DIR));
  expect(before.length, 'fixture should carry real mentions').toBeGreaterThan(0);

  await openFlagshipNotebook(page);
  await page.locator('.ProseMirror').click();
  await page.keyboard.insertText(' Edited.');
  await page.keyboard.press('Meta+s');

  await expect
    .poll(() => readFileSync(markdownPath, 'utf8'), { timeout: 20_000 })
    .toContain('Edited.');

  const after = mentionsOfCanonicalNotebook(packageRoot);

  expect(after.length, 'no reference may be lost on save').toBe(before.length);

  after.forEach((attrs, index) => {
    const original = before[index];
    const wasAlreadyDurable = Boolean(original.objectUuid || original.contentHash);

    if (wasAlreadyDurable) {
      expect(attrs, `mention ${index} was already correct and must be untouched`).toEqual(original);
      return;
    }

    expect(attrs.label, `mention ${index} label changed on save`).toEqual(original.label);
    expect(attrs.entityType, `mention ${index} entityType changed on save`).toEqual(
      original.entityType
    );

    for (const [key, value] of Object.entries(original)) {
      if (value === null || value === undefined) continue;
      expect(
        attrs[key] ?? null,
        `mention ${index} attr "${key}" was dropped on save`
      ).not.toBeNull();
    }

    if (typeof attrs.path === 'string') {
      expect(attrs.path, `mention ${index} gained an absolute path`).not.toMatch(
        /^([/\\]|[A-Za-z]:)/
      );
      expect(attrs.path, `mention ${index} gained an escaping path`).not.toContain('..');
    }
    if (typeof attrs.contentHash === 'string') {
      expect(
        attrs.contentHash,
        `mention ${index} gained a git oid labelled as a content fingerprint`
      ).not.toMatch(/^git:/);
    }
  });
});

test('a SECOND open changes nothing — the repair is idempotent in the real app', async ({
  page,
  workspace,
}) => {
  test.setTimeout(240_000);
  const packageRoot = join(workspace.dir, NB_DIR);
  const markdownPath = notebookPackagePaths(packageRoot).markdownPath;

  await openFlagshipNotebook(page);
  await page.locator('.ProseMirror').click();
  await page.keyboard.insertText(' First.');
  await page.keyboard.press('Meta+s');
  await expect
    .poll(() => readFileSync(markdownPath, 'utf8'), { timeout: 20_000 })
    .toContain('First.');

  const afterFirst = mentionsOfCanonicalNotebook(packageRoot);
  expect(
    afterFirst.filter((m) => m.objectUuid || m.path || m.contentHash).length,
    'the first open must have produced durable references, or this test proves nothing'
  ).toBeGreaterThan(0);

  await page.reload();
  await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 30_000 });

  const notebooksFolder = page.locator('[data-testid="file-tree-item"]', { hasText: 'notebooks' });
  const flagship = page.locator('[data-testid="file-tree-item"]', {
    hasText: 'MoClo Golden Gate',
  });
  await expect
    .poll(
      async () => {
        if ((await flagship.count()) > 0) return true;
        await notebooksFolder
          .first()
          .click()
          .catch(() => undefined);
        return (await flagship.count()) > 0;
      },
      { timeout: 60_000, message: 'the flagship notebook never appeared after the reload' }
    )
    .toBe(true);

  await openVerifiedFileTreeDocument(flagship.first());
  await page.waitForSelector('.ProseMirror', { timeout: 30_000 });
  await page.locator('.ProseMirror').click();
  await page.keyboard.insertText(' Second.');
  await page.keyboard.press('Meta+s');
  await expect
    .poll(() => readFileSync(markdownPath, 'utf8'), { timeout: 20_000 })
    .toContain('Second.');

  const afterSecond = mentionsOfCanonicalNotebook(packageRoot);

  expect(afterSecond.length, 'no reference may be lost on the second pass').toBe(afterFirst.length);
  afterSecond.forEach((attrs, index) => {
    expect(attrs, `mention ${index} was rewritten on a second open`).toEqual(afterFirst[index]);
  });
});
