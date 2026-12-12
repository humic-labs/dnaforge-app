// @electron-lane linux
import { test as base } from './electron-fixtures';
import { expect } from '@playwright/test';
import { createTestWorkspace } from './fixtures/git-workspace';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

const INTENDED_ID = 'seq_E80ZiLEIVE';
const TWIN_ID = 'seq_5bMmfEOU0p';
const NOTEBOOK_B_ID = 'etr_NOTEBOOKBBB';
const NEVER_ARRIVES_ID = 'seq_NEVERARRIVE';
const EXTERNAL_URL = 'https://benchling.com/lzuniga/f/lib_people/prt_COLLEAGUE1/edit';
const NEVER_ARRIVES_URL =
  'https://benchling.com/dnaforge/f/lib_reference/seq_NEVERARRIVE-never-arrives/edit';
const INTENDED_URL =
  'https://benchling.com/dnaforge/f/lib_reference/seq_E80ZiLEIVE-duplicate-display-name/edit';
const SHARED_DISPLAY_NAME = 'E2E-2347 Corpus Sequence — duplicate display name';

const NOTEBOOK_DIR = 'notebooks/E2E-2347 Corpus A';
const NOTEBOOK_JSON = `${NOTEBOOK_DIR}/.forge/notebook.json`;
const MANIFEST = '.forge/catalog.json';

const INTENDED_REL = `sequences/${SHARED_DISPLAY_NAME} (${INTENDED_ID}).gb`;
const TWIN_REL = `sequences/${SHARED_DISPLAY_NAME} (${TWIN_ID}).gb`;

const GENBANK = [
  'LOCUS       E2E2347_CORPUS            60 bp    DNA     circular',
  `DEFINITION  ${SHARED_DISPLAY_NAME}.`,
  'ORIGIN',
  '        1 acgtgctagtcagtacgatcgatgctagctacgatcgtacgctagtacgatcgtacgatc',
  '//',
  '',
].join('\n');

function notebookDocument(): unknown {
  return {
    schema: 'waypoint.notebook.v1',
    kind: 'notebook',
    id: 'e2e2347-corpus-a',
    title: 'E2E-2347 Corpus A',
    updatedAt: '2026-08-20T00:00:00.000Z',
    storage: { type: 'database', table: 'pages', id: 'e2e2347-corpus-a' },
    content: {
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 1 },
          content: [{ type: 'text', text: 'E2E-2347 Corpus A' }],
        },
        {
          type: 'paragraph',
          content: [{ type: 'text', text: 'Imported from Benchling.' }],
        },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'External inline reference: ' },
            {
              type: 'text',
              text: 'Never arrives',
              marks: [
                {
                  type: 'link',
                  attrs: {
                    href: NEVER_ARRIVES_URL,
                    target: '_blank',
                    rel: 'noopener noreferrer',
                    providerStableId: NEVER_ARRIVES_ID,
                    providerObjectClass: 'sequence',
                  },
                },
              ],
            },
          ],
        },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Resolvable inline reference: ' },
            {
              type: 'text',
              text: SHARED_DISPLAY_NAME,
              marks: [
                {
                  type: 'link',
                  attrs: {
                    href: INTENDED_URL,
                    target: '_blank',
                    rel: 'noopener noreferrer',
                    providerStableId: INTENDED_ID,
                    providerObjectClass: 'sequence',
                  },
                },
              ],
            },
          ],
        },
        {
          type: 'embed',
          attrs: {
            type: 'benchling-reference',
            refId: 'benchling-reference-external',
            data: {
              refId: 'benchling-reference-external',
              sourceNotebookId: 'etr_inT6B3AC2V',
              relationshipId: 'rel_external',
              relationType: 'references',
              target: {
                provider: 'benchling',
                stableObjectId: 'prt_COLLEAGUE1',
                objectClass: 'other',
                canonicalUrl: null,
                providerAccountHint: null,
              },
              expectedObjectClass: 'other',
              label: 'A colleague',
              sourceUrl: EXTERNAL_URL,
              disposition: 'external',
            },
          },
        },
        {
          type: 'embed',
          attrs: {
            type: 'benchling-reference',
            refId: 'benchling-reference-unsupported',
            data: {
              refId: 'benchling-reference-unsupported',
              sourceNotebookId: 'etr_inT6B3AC2V',
              relationshipId: 'rel_unsupported',
              relationType: 'references',
              target: {
                provider: 'benchling',
                stableObjectId: 'xyz_UNSUPPORTED1',
                objectClass: 'workflow_task',
                canonicalUrl: null,
                providerAccountHint: null,
              },
              expectedObjectClass: 'workflow_task',
              label: 'A workflow task',
              sourceUrl: null,
              disposition: 'pending',
            },
          },
        },
        {
          type: 'embed',
          attrs: {
            type: 'benchling-reference',
            refId: 'benchling-reference-broken',
            data: {
              refId: 'benchling-reference-broken',
              sourceNotebookId: 'etr_inT6B3AC2V',
              relationshipId: 'rel_broken',
              relationType: 'references',
              target: {
                provider: 'benchling',
                stableObjectId: 'seq_DELETEDONE',
                objectClass: 'sequence',
                canonicalUrl: null,
                providerAccountHint: null,
              },
              expectedObjectClass: 'sequence',
              label: 'Deleted upstream',
              sourceUrl: null,
              disposition: 'source_broken',
            },
          },
        },
        {
          type: 'embed',
          attrs: {
            type: 'benchling-reference',
            refId: 'benchling-reference-never',
            data: {
              refId: 'benchling-reference-never',
              sourceNotebookId: 'etr_inT6B3AC2V',
              relationshipId: 'rel_never',
              relationType: 'references',
              target: {
                provider: 'benchling',
                stableObjectId: NEVER_ARRIVES_ID,
                objectClass: 'sequence',
                canonicalUrl: null,
                providerAccountHint: null,
              },
              expectedObjectClass: 'sequence',
              label: 'Never arrives',
              sourceUrl: null,
              disposition: 'pending',
            },
          },
        },
        {
          type: 'embed',
          attrs: {
            type: 'benchling-reference',
            refId: 'benchling-reference-notebook-b',
            data: {
              refId: 'benchling-reference-notebook-b',
              sourceNotebookId: 'etr_inT6B3AC2V',
              relationshipId: 'rel_notebookb',
              relationType: 'references',
              target: {
                provider: 'benchling',
                stableObjectId: NOTEBOOK_B_ID,
                objectClass: 'notebook',
                canonicalUrl: null,
                providerAccountHint: null,
              },
              expectedObjectClass: 'notebook',
              label: 'E2E-2347 Corpus B',
              sourceUrl: null,
              disposition: 'pending',
            },
          },
        },
        {
          type: 'embed',
          attrs: {
            type: 'benchling-reference',
            refId: 'benchling-reference-e2e2347a',
            data: {
              refId: 'benchling-reference-e2e2347a',
              sourceNotebookId: 'etr_inT6B3AC2V',
              relationshipId: 'rel_e2e2347a',
              relationType: 'references',
              target: {
                provider: 'benchling',
                stableObjectId: INTENDED_ID,
                objectClass: 'sequence',
                canonicalUrl: null,
                providerAccountHint: null,
              },
              expectedObjectClass: 'sequence',
              label: SHARED_DISPLAY_NAME,
              sourceUrl: null,
              disposition: 'pending',
            },
          },
        },
      ],
    },
  };
}

function cardFor(
  page: import('@playwright/test').Page,
  refId: string
): import('@playwright/test').Locator {
  return page.locator(`[data-testid="benchling-reference-card"][data-reference-ref-id="${refId}"]`);
}

function cardStateFor(
  page: import('@playwright/test').Page,
  refId: string
): import('@playwright/test').Locator {
  return cardFor(page, refId).locator('[data-reference-state]');
}

const NOTEBOOK_B_DIR = 'notebooks/E2E-2347 Corpus B';

function writeNotebookB(root: string): void {
  const document = {
    schema: 'waypoint.notebook.v1',
    kind: 'notebook',
    id: 'e2e2347-corpus-b',
    title: 'E2E-2347 Corpus B',
    updatedAt: '2026-08-20T00:00:00.000Z',
    storage: { type: 'database', table: 'pages', id: 'e2e2347-corpus-b' },
    content: {
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 1 },
          content: [{ type: 'text', text: 'E2E-2347 Corpus B' }],
        },
      ],
    },
  };
  const target = join(root, `${NOTEBOOK_B_DIR}/.forge/notebook.json`);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, `${JSON.stringify(document, null, 2)}\n`);
  const markdown = join(root, `${NOTEBOOK_B_DIR}/E2E-2347 Corpus B.md`);
  mkdirSync(dirname(markdown), { recursive: true });
  writeFileSync(markdown, '# E2E-2347 Corpus B\n');
}

type ManifestEntity = {
  id: string;
  type: string;
  name: string;
  path: string;
  fileKind: string;
  sourceIdentities?: Array<{
    provider: string;
    stableObjectId: string;
    objectClass: string;
    bindingKind: string;
  }>;
};

function manifest(entities: ManifestEntity[]): string {
  return `${JSON.stringify(
    { schema: 'dnaforge.native-workspace-manifest.v1', entities, links: [] },
    null,
    2
  )}\n`;
}

function sequenceEntity(id: string, path: string, stableObjectId: string): ManifestEntity {
  return {
    id,
    type: 'sequence',
    name: SHARED_DISPLAY_NAME,
    path,
    fileKind: 'genbank',
    sourceIdentities: [
      { provider: 'benchling', stableObjectId, objectClass: 'sequence', bindingKind: 'observed' },
    ],
  };
}

const NOTEBOOK_ENTITY: ManifestEntity = {
  id: 'e2e2347-corpus-a',
  type: 'notebook',
  name: 'E2E-2347 Corpus A',
  path: NOTEBOOK_DIR,
  fileKind: 'notebook',
  sourceIdentities: [
    {
      provider: 'benchling',
      stableObjectId: 'etr_inT6B3AC2V',
      objectClass: 'notebook',
      bindingKind: 'observed',
    },
  ],
};

const NOTEBOOK_B_ENTITY: ManifestEntity = {
  id: 'e2e2347-corpus-b',
  type: 'notebook',
  name: 'E2E-2347 Corpus B',
  path: NOTEBOOK_B_DIR,
  fileKind: 'notebook',
  sourceIdentities: [
    {
      provider: 'benchling',
      stableObjectId: NOTEBOOK_B_ID,
      objectClass: 'notebook',
      bindingKind: 'observed',
    },
  ],
};

const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'benchling-reference-resolution' });

    const write = (rel: string, body: string): void => {
      const dest = join(ws.dir, rel);
      mkdirSync(dirname(dest), { recursive: true });
      writeFileSync(dest, body);
    };

    write(NOTEBOOK_JSON, `${JSON.stringify(notebookDocument(), null, 2)}\n`);
    write(`${NOTEBOOK_DIR}/E2E-2347 Corpus A.md`, '# E2E-2347 Corpus A\n');
    write(TWIN_REL, GENBANK);
    write(
      MANIFEST,
      manifest([NOTEBOOK_ENTITY, sequenceEntity('sequence-twin', TWIN_REL, TWIN_ID)])
    );

    ws.git('add .');
    ws.git('commit -m "notebook with an unresolved Benchling reference, plus the twin"');
    await use(ws);
    ws.cleanup();
  },
});

async function openNotebook(page: import('@playwright/test').Page): Promise<void> {
  await page.waitForSelector('[data-testid="file-tree-item"]', { timeout: 30_000 });
  const card = page.locator('[data-testid="benchling-reference-card"]').first();
  const visible = async (locator: import('@playwright/test').Locator, timeout: number) =>
    locator.waitFor({ state: 'visible', timeout }).then(
      () => true,
      () => false
    );

  if (await visible(card, 10_000)) return;

  const item = page.locator('[data-testid="file-tree-item"][data-entry-name="E2E-2347 Corpus A"]');
  if (!(await visible(item, 2_000))) {
    await page.locator('[data-testid="file-tree-item"][data-entry-name="notebooks"]').click();
    await item.waitFor({ timeout: 15_000 });
  }
  await item.dispatchEvent('dblclick');
  await page.waitForSelector('.ProseMirror', { timeout: 20_000 });
  await card.waitFor({ timeout: 20_000 });
}

test('an imported Benchling reference resolves to the exact target, never its twin', async ({
  electronApp,
  page,
  workspace,
}) => {
  const card = cardFor(page, 'benchling-reference-e2e2347a');

  await openNotebook(page);
  await card.waitFor({ timeout: 20_000 });
  await expect(card.locator('[data-reference-state="pending"]')).toBeVisible({ timeout: 20_000 });
  await expect(card).toContainText(/source not imported yet/i);

  await expect(card.locator('[data-reference-state="resolved"]')).toHaveCount(0);

  const neverArrivesMarker = page.locator(
    '.benchling-external-link-marker[aria-label^="Never arrives,"]'
  );
  const intendedMarker = page.locator(
    `.benchling-external-link-marker[aria-label^="${SHARED_DISPLAY_NAME},"]`
  );
  await expect(neverArrivesMarker).toBeVisible({ timeout: 20_000 });
  await expect(neverArrivesMarker).toHaveAttribute('data-benchling-link-marker', 'B↗');
  await expect(neverArrivesMarker).toHaveAttribute('title', 'Opens in Benchling');
  await expect(intendedMarker).toBeVisible({ timeout: 20_000 });

  const externalTarget = page.locator(
    `.ProseMirror a[data-provider-stable-id="${NEVER_ARRIVES_ID}"]`
  );
  await expect(externalTarget).toHaveCount(1);
  await electronApp.evaluate(({ shell }) => {
    const original = shell.openExternal;
    const requests: string[] = [];
    shell.openExternal = async (url: string) => {
      requests.push(url);
    };
    Reflect.set(globalThis, '__benchlingFallback', {
      requests,
      restore() {
        shell.openExternal = original;
      },
    });
  });
  try {
    await externalTarget.click();
    await expect
      .poll(() =>
        electronApp.evaluate(() => Reflect.get(globalThis, '__benchlingFallback').requests)
      )
      .toEqual([NEVER_ARRIVES_URL]);
    await expect(page.getByTestId('sequence-viewer-container')).toHaveCount(0);
  } finally {
    await electronApp.evaluate(() => {
      Reflect.get(globalThis, '__benchlingFallback').restore();
      Reflect.deleteProperty(globalThis, '__benchlingFallback');
    });
  }

  await expect(cardStateFor(page, 'benchling-reference-external')).toHaveAttribute(
    'data-reference-state',
    'external'
  );
  await expect(cardStateFor(page, 'benchling-reference-broken')).toHaveAttribute(
    'data-reference-state',
    'source_broken'
  );
  await expect(cardStateFor(page, 'benchling-reference-notebook-b')).toHaveAttribute(
    'data-reference-state',
    'pending'
  );
  await expect(cardStateFor(page, 'benchling-reference-unsupported')).toHaveAttribute(
    'data-reference-state',
    'unavailable'
  );

  const notebookPath = join(workspace.dir, NOTEBOOK_JSON);
  const notebookBefore = readFileSync(notebookPath, 'utf8');

  const intendedPath = join(workspace.dir, INTENDED_REL);
  mkdirSync(dirname(intendedPath), { recursive: true });
  writeFileSync(intendedPath, GENBANK);
  writeNotebookB(workspace.dir);
  writeFileSync(
    join(workspace.dir, MANIFEST),
    manifest([
      NOTEBOOK_ENTITY,
      NOTEBOOK_B_ENTITY,
      sequenceEntity('sequence-twin', TWIN_REL, TWIN_ID),
      sequenceEntity('sequence-intended', INTENDED_REL, INTENDED_ID),
    ])
  );
  workspace.git('add .');
  workspace.git('commit -m "add the intended target"');

  await page.reload();
  await openNotebook(page);
  await card.waitFor({ timeout: 20_000 });

  await expect(card.locator('[data-reference-state="resolved"]')).toBeVisible({ timeout: 25_000 });
  expect(readFileSync(notebookPath, 'utf8')).toBe(notebookBefore);
  await expect(intendedMarker).toHaveCount(0, { timeout: 25_000 });
  await expect(neverArrivesMarker).toBeVisible();

  await expect(cardStateFor(page, 'benchling-reference-notebook-b')).toHaveAttribute(
    'data-reference-state',
    'resolved',
    { timeout: 25_000 }
  );
  await expect(cardStateFor(page, 'benchling-reference-never')).toHaveAttribute(
    'data-reference-state',
    'pending'
  );

  await page.evaluate(() => {
    (window as unknown as { __openedEntities: unknown[] }).__openedEntities = [];
    window.addEventListener('waypoint:open-entity', (event) => {
      (window as unknown as { __openedEntities: unknown[] }).__openedEntities.push(
        (event as CustomEvent).detail
      );
    });
  });
  await card.locator('[data-testid="benchling-reference-open"]').click();
  await page.waitForSelector('[data-testid="sequence-viewer-container"]', { timeout: 25_000 });

  const opened = (await page.evaluate(
    () => (window as unknown as { __openedEntities: Array<{ entityId?: string }> }).__openedEntities
  )) as Array<{ entityId?: string }>;
  expect(opened).toHaveLength(1);
  expect(opened[0].entityId).toContain('sequence-intended');
  expect(opened[0].entityId).not.toContain('sequence-twin');

  await page.reload();
  await openNotebook(page);
  await card.waitFor({ timeout: 20_000 });
  await expect(card.locator('[data-reference-state="resolved"]')).toBeVisible({ timeout: 25_000 });
  expect(readFileSync(notebookPath, 'utf8')).toBe(notebookBefore);
});
