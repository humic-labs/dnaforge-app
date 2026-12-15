// @electron-lane linux
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from './electron-fixtures';
import { trackViewFixture } from '../../apps/desktop/src/shared/track-view-fixture';
import { molecularDocumentFixture } from '../../apps/desktop/src/test/fixtures/molecular-documents';
import {
  exerciseSequenceMetadataEditing,
  exerciseRegistryMetadataEditing,
  exerciseOligoMetadataEditing,
  exerciseRegistryMetadataPrimitives,
} from './helpers/entity-metadata-editing';

type MolecularDocumentFixture = Awaited<ReturnType<typeof molecularDocumentFixture>>;

const MOLECULAR_SCENE = JSON.stringify({
  kind: 'single',
  metadata: { version: '1', timestamp: '2026-01-01T00:00:00Z' },
  root: {
    kind: 'root',
    children: [
      {
        kind: 'download',
        params: { url: 'structure.pdb' },
        children: [
          {
            kind: 'parse',
            params: { format: 'pdb' },
            children: [
              {
                kind: 'structure',
                params: { type: 'model' },
                children: [
                  {
                    kind: 'component',
                    params: { selector: 'all' },
                    children: [
                      {
                        kind: 'representation',
                        params: { type: 'ball_and_stick' },
                        children: [{ kind: 'color', params: { color: '#ef8336' } }],
                      },
                    ],
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
  },
});
const MOLECULAR_COORDINATES = [
  'HEADER    SYNTHETIC TEST COORDINATES',
  'ATOM      1  N   ALA A   1       0.000   1.450   0.000  1.00 20.00           N  ',
  'ATOM      2  CA  ALA A   1       0.000   0.000   0.000  1.00 20.00           C  ',
  'ATOM      3  C   ALA A   1       1.500   0.000   0.000  1.00 20.00           C  ',
  'ATOM      4  O   ALA A   1       2.000  -1.100   0.000  1.00 20.00           O  ',
  'END',
  '',
].join('\n');

function storedMolecularDocument(document: MolecularDocumentFixture) {
  const sha256 = createHash('sha256').update(MOLECULAR_COORDINATES).digest('hex');
  const history = document.history.map(({ referenceId, snapshot }) => ({
    referenceId,
    snapshot: {
      ...snapshot,
      scene: MOLECULAR_SCENE,
      coordinates: { format: snapshot.coordinates.format, sha256 },
    },
  }));
  return { ...document, coordinateAssets: { [sha256]: MOLECULAR_COORDINATES }, history };
}

test('metadata field switching, outside clicks, Escape and portaled selectors share one lifecycle', async ({
  page,
}) => {
  await exerciseSequenceMetadataEditing(page);
});

test('all scalar metadata primitives save directly in Registry Details through a custom schema', async ({
  page,
  workspace,
}) => {
  await exerciseRegistryMetadataPrimitives(page, workspace.dir);
});

for (const kind of ['DNA oligos', 'RNA oligos'] as const) {
  test(`shared Registry metadata writes the authoritative ${kind} file`, async ({
    page,
    workspace,
  }) => {
    await exerciseOligoMetadataEditing(page, workspace.dir, kind);
  });
}

test('shared Registry metadata saves a real strain artifact and preserves canceled field drafts', async ({
  page,
  workspace,
}) => {
  await exerciseRegistryMetadataEditing(page, workspace.dir);
});

for (const kind of ['track-view', 'molecular-document'] as const) {
  test(`shared metadata renames a native ${kind} without changing its scientific document`, async ({
    page,
    workspace,
  }) => {
    const name = `Metadata ${kind} ${crypto.randomUUID().slice(0, 8)}`;
    const document =
      kind === 'track-view'
        ? { ...trackViewFixture(`track-view-${crypto.randomUUID()}`), name }
        : storedMolecularDocument({
            ...(await molecularDocumentFixture()),
            id: crypto.randomUUID(),
            name,
          });
    const suffix = kind === 'track-view' ? '.dnaforge-track-view.json' : '.dnaforge-molecular.json';
    const path = join(workspace.dir, name + suffix);
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.evaluate(
      async ({ kind, document, path, root }) => {
        const request = {
          document,
          destination: { path, workspaceRoot: root },
          expectedRevision: null,
        };
        if (kind === 'track-view') await window.electronAPI.trackViews.save(request);
        else await window.electronAPI.molecularDocuments.save(request);
      },
      { kind, document, path, root: workspace.dir }
    );
    const before = JSON.parse(readFileSync(path, 'utf8'));
    workspace.git('add -A');
    workspace.git('commit -m "Add native metadata fixture"');
    await page.evaluate(async (root) => {
      const bridge = window.__test as typeof window.__test & {
        reconcileWorkspaceRootForTest: (root: string) => Promise<void>;
      };
      await bridge.reconcileWorkspaceRootForTest(root);
    }, workspace.dir);
    if (kind === 'track-view') {
      await page.getByRole('button', { name: 'Reference genomes', exact: true }).click();
      await expect(page.getByTestId('saved-track-views')).toContainText(name);
    } else {
      await page.evaluate(() => window.__workspaceStore.getState().bumpFileTreeRefresh());
      await page.locator(`[data-entry-path=${JSON.stringify(path)}]`).dblclick();
    }
    await expect
      .poll(async () =>
        page.evaluate(
          async ({ kind, name }) =>
            (await window.electronAPI.lims.queryEntities({ kind, nameLike: name }))[0]?.id,
          { kind, name }
        )
      )
      .toBeTruthy();
    const entityId = await page.evaluate(
      async ({ kind, name }) =>
        (await window.electronAPI.lims.queryEntities({ kind, nameLike: name }))[0].id,
      { kind, name }
    );
    await page.getByTestId('lims-button').click();
    await page.getByTestId('lims-registry-expand').click();
    await page.getByTestId('lims-registry-search').fill(name);
    await page.getByTestId(`lims-registry-row-${entityId}`).click();
    const panel = page.getByTestId('lims-registry-preview').getByTestId('entity-details-panel');
    await panel.getByRole('button', { name: 'Edit Name', exact: true }).click();
    await panel.getByRole('textbox', { name: 'Name', exact: true }).fill(name + ' renamed');
    await panel.getByRole('button', { name: 'Update entity', exact: true }).click();
    await expect.poll(() => JSON.parse(readFileSync(path, 'utf8')).name).toBe(name + ' renamed');
    await expect(panel).toHaveAttribute('data-editing', 'false');
    const saved = JSON.parse(readFileSync(path, 'utf8'));
    expect({
      ...saved,
      name: before.name,
      ...(kind === 'track-view' ? { updatedAt: before.updatedAt } : {}),
    }).toEqual(before);
    expect(saved.name).toBe(name + ' renamed');
    await expect(panel.getByTestId('lims-registry-history')).toContainText(name + ' renamed');
    expect(errors).toEqual([]);
  });
}
