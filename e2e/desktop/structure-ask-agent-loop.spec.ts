import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { expect, test } from './evidence-fixtures';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const PDB_3OAA = readFileSync(
  join(__dirname, '../../test-fixtures/structure-complexes/rcsb/3OAA.pdb'),
  'utf8'
);
const PDB_3OAA_CHAIN_A = [
  'HEADER    3OAA CHAIN A — E2E-1415 L2 PUBLIC FIXTURE SLICE',
  ...PDB_3OAA.split(/\r?\n/).filter(
    (line) => (line.startsWith('ATOM  ') || line.startsWith('HETATM')) && line[21] === 'A'
  ),
  'TER',
  'END',
  '',
].join('\n');

test('@evidence structure right-click seeds exact native agent context', async ({
  desktopPage,
}) => {
  test.setTimeout(120_000);

  const opened = await desktopPage.evaluate(
    async ({ data }) => {
      return (window as unknown as DesktopTestWindow).__test.openStructureDataForTest(
        data,
        'RCSB 3OAA chain A'
      );
    },
    { data: PDB_3OAA_CHAIN_A }
  );
  expect(opened).toMatchObject({ ok: true, viewerId: expect.stringMatching(/^data:/) });
  const viewerId = (opened as { viewerId: string }).viewerId;

  const viewer = desktopPage.locator(`.molstar-viewer-container[data-structure-key="${viewerId}"]`);
  await expect(viewer).toBeVisible({ timeout: 30_000 });

  const selectResidue = async (position: number, additive: boolean) => {
    const labelCompId = position === 195 ? 'TYR' : 'GLY';
    await desktopPage.evaluate(
      ({ id, position, labelCompId, additive }) =>
        (window as unknown as DesktopTestWindow).__test.selectStructureResidue(
          id,
          {
            chain: 'A',
            baseChain: 'A',
            labelAsymId: 'A',
            authAsymId: 'A',
            position,
            labelCompId,
          },
          additive
        ),
      { id: viewerId, position, labelCompId, additive }
    );
  };

  await selectResidue(57, false);
  await selectResidue(102, true);
  await expect
    .poll(() =>
      desktopPage.evaluate(
        (id) => (window as unknown as DesktopTestWindow).__test.getStructureInteractionState(id),
        viewerId
      )
    )
    .toMatchObject({ selectedCount: 2 });

  await selectResidue(195, false);
  await expect
    .poll(() =>
      desktopPage.evaluate(
        (id) => (window as unknown as DesktopTestWindow).__test.getStructureInteractionState(id),
        viewerId
      )
    )
    .toMatchObject({ selectedCount: 1, selected: [{ position: 195 }] });

  await desktopPage.evaluate(
    (id) => (window as unknown as DesktopTestWindow).__test.clearStructureSelectionForTest(id),
    viewerId
  );
  for (const [index, position] of [57, 102, 195].entries()) {
    await selectResidue(position, index > 0);
  }
  await expect
    .poll(() =>
      desktopPage.evaluate(
        (id) => (window as unknown as DesktopTestWindow).__test.getStructureInteractionState(id),
        viewerId
      )
    )
    .toMatchObject({ selectedCount: 3 });

  await desktopPage.getByTestId('structure-3d-panel-header').click({ button: 'right' });
  const menu = desktopPage.getByTestId('structure-context-menu');
  await expect(menu).toBeVisible();
  await expect(
    menu.getByRole('menuitem', { name: 'Ask AI about 3 selected residues' })
  ).toBeEnabled();
  const askButton = menu.getByRole('menuitem', { name: 'Ask AI about 3 selected residues' });
  await expect(askButton).toBeEnabled();
  await askButton.click();

  await expect(desktopPage.getByTestId('ask-ai-picker')).toBeVisible();
  await desktopPage.keyboard.press('Enter');

  const inline = desktopPage.getByTestId('ask-ai-inline-chat');
  await expect(inline).toBeVisible();
  const chip = inline.locator('[data-testid^="ref-chip-"]').first();
  await expect(chip).toBeVisible();
  await expect(desktopPage.getByTestId('user-message')).toHaveCount(0);
  await expect(desktopPage.getByTestId('assistant-message')).toHaveCount(0);

  const refId = ((await chip.getAttribute('data-testid')) ?? '').replace(/^ref-chip-/, '');
  const reference = await desktopPage.evaluate(
    (id) => (window as unknown as DesktopTestWindow).__test.getEntityReferenceForTest(id),
    refId
  );
  const descriptor = JSON.parse((reference as { data: string }).data);
  expect(descriptor).toMatchObject({
    kind: 'structure',
    coordinateSystem: 'auth_seq_id-1-indexed-inclusive',
    measured: {
      structureRef: viewerId,
      residueCount: 3,
      disjoint: true,
      selections: [
        {
          chain: 'A',
          regions: [
            { start: 57, end: 57 },
            { start: 102, end: 102 },
            { start: 195, end: 195 },
          ],
        },
      ],
      residueIdentities: [
        { chain: 'A', authSeqId: 57, labelCompId: 'GLY', oneLetterCode: 'G' },
        { chain: 'A', authSeqId: 102, labelCompId: 'GLY', oneLetterCode: 'G' },
        { chain: 'A', authSeqId: 195, labelCompId: 'TYR', oneLetterCode: 'Y' },
      ],
      residueIdentityKnownCount: 3,
      residueIdentityUnknownCount: 0,
    },
  });
  expect(descriptor.measured.selections[0].regions).not.toContainEqual({ start: 57, end: 195 });
});

test('@evidence durable selection refs hydrate, restore active selection, and fail visibly', async ({
  desktopPage,
}) => {
  test.setTimeout(120_000);
  const workspaceRoot = '/mock/test/workspace';

  const opened = await desktopPage.evaluate(
    async ({ data }) =>
      (window as unknown as DesktopTestWindow).__test.openStructureDataForTest(
        data,
        'RCSB 3OAA durable selection'
      ),
    { data: PDB_3OAA_CHAIN_A }
  );
  expect(opened).toMatchObject({ ok: true, viewerId: expect.stringMatching(/^data:/) });
  const viewerId = (opened as { viewerId: string }).viewerId;
  const selectionId = 'browser-durable-selection-1';
  const revisionId = 'browser-durable-revision-1';
  const structureRevisionId = 'browser-structure-revision-1';
  const coordinateDigest = 'a'.repeat(64);
  const polymerDigest = 'b'.repeat(64);
  const artifactPath = `Selections/Browser durable pocket.${selectionId}.wpselection.json`;
  const artifact = {
    schema: 'waypoint.residue-selection.v1',
    kind: 'residue-selection',
    id: selectionId,
    name: 'Browser durable pocket',
    color: '#dc2626',
    currentRevisionId: revisionId,
    revisions: [
      {
        id: revisionId,
        createdAt: '2026-07-14T12:00:00.000Z',
        actor: { kind: 'user' },
        members: [
          {
            id: 'browser-member-1',
            selection: {
              selectionId: 'browser-runtime-selection',
              source: { kind: 'structure', id: viewerId, surface: 'molstar' },
              target: {
                moleculeId: `protein:sha256:${polymerDigest}`,
                moleculeKind: 'protein',
                coordinateSystem: 'residue',
                intervals: [{ start: 0, end: 0 }],
                label: '3OAA chain A',
              },
              mappings: [
                {
                  kind: 'structure',
                  structureId: viewerId,
                  chain: 'A',
                  labelAsymId: 'A',
                  authAsymId: 'A',
                  position: 1,
                  residueStart: 1,
                  residueEnd: 1,
                },
              ],
            },
            scope: {
              kind: 'structure-chain-instance',
              structureRevisionId,
              chain: { chain: 'A', labelAsymId: 'A', authAsymId: 'A' },
            },
            polymerRevision: {
              moleculeId: `protein:sha256:${polymerDigest}`,
              moleculeKind: 'protein',
              sequenceDigestSha256: polymerDigest,
            },
            residueIdentities: [
              {
                polymerIndex: 0,
                authSeqId: 1,
                labelCompId: 'ALA',
                oneLetterCode: 'A',
              },
            ],
          },
        ],
        structureRevisions: [
          {
            id: structureRevisionId,
            structureId: viewerId,
            coordinateDigestSha256: coordinateDigest,
          },
        ],
      },
    ],
  };

  const seeded = await desktopPage.evaluate(
    async ({
      root,
      viewerId,
      artifactPath,
      artifact,
      selectionId,
      revisionId,
      coordinateDigest,
    }) => {
      window.__mockUtils?.setMockFileContent(`${root}/${artifactPath}`, JSON.stringify(artifact));
      const current = await (
        window as unknown as DesktopTestWindow
      ).__test.getStructureAttrsForTest(viewerId);
      return (window as unknown as DesktopTestWindow).__test.updateStructureAttrsForTest(viewerId, {
        ...current,
        structureArtifactRef: {
          entityId: 'browser-structure-asset-1',
          revisionId: 'browser-structure-revision-1',
          structureId: viewerId,
          coordinateDigestSha256: coordinateDigest,
          artifactPath: 'Structures/browser-structure-asset-1.pdb',
          format: 'pdb',
        },
        savedSelectionRefs: [{ selectionId, revisionId, artifactPath, visible: true }],
      });
    },
    {
      root: workspaceRoot,
      viewerId,
      artifactPath,
      artifact,
      selectionId,
      revisionId,
      coordinateDigest,
    }
  );
  expect(seeded).toEqual({ ok: true });

  const panel = desktopPage.getByTestId('structure-3d-panel');
  const activeStructureId = await panel.getAttribute('data-structure-id');
  expect(activeStructureId).toBe(viewerId);
  await panel.getByRole('button', { name: 'Selections (1)', exact: true }).click();
  const row = panel.locator(`[data-testid="highlight-group-${selectionId}"]`);
  await expect(row).toBeVisible();
  await expect(row).toHaveAttribute('data-action', 'restore-selection');
  await expect(row).toContainText('Browser durable pocket');
  await expect(row).toContainText('A:1');

  await row.click();
  await expect
    .poll(() =>
      desktopPage.evaluate(
        (id) => (window as unknown as DesktopTestWindow).__test.getStructureInteractionState(id),
        activeStructureId!
      )
    )
    .toMatchObject({ selectedCount: 1, selected: [{ chain: 'A', position: 1 }] });
  await expect
    .poll(() =>
      desktopPage.evaluate(async (id) => {
        const attrs = await (
          window as unknown as DesktopTestWindow
        ).__test.getStructureAttrsForTest(id);
        return attrs?.savedSelectionRefs?.[0]?.visible;
      }, viewerId)
    )
    .toBe(true);

  const missing = await desktopPage.evaluate(async (id) => {
    const current = await (window as unknown as DesktopTestWindow).__test.getStructureAttrsForTest(
      id
    );
    return (window as unknown as DesktopTestWindow).__test.updateStructureAttrsForTest(id, {
      ...current,
      savedSelectionRefs: [
        {
          ...current.savedSelectionRefs[0],
          artifactPath: 'Selections/missing.wpselection.json',
          visible: true,
        },
      ],
    });
  }, viewerId);
  expect(missing).toEqual({ ok: true });
  await expect(panel.getByTestId('saved-selection-load-errors')).toBeVisible();
  await expect(panel.getByTestId('saved-selection-load-errors')).toContainText(
    'missing.wpselection.json'
  );
});
