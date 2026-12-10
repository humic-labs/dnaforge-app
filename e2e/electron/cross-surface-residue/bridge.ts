import { expect } from '../electron-fixtures';
import type { Page } from '@playwright/test';
import type { DesktopTestWindow } from '../../helpers/desktop-test-window';
import { mountedFixtureSequencePath } from '../helpers/mounted-fixture-sequence';

export async function resetCrossSurfaceTestPage(page: Page): Promise<void> {
  const associationPrompt = page.getByRole('status').filter({
    hasText: 'Make DNAForge the default app for',
  });
  await page.addLocatorHandler(associationPrompt, async () => {
    await associationPrompt.getByRole('button', { name: 'Not now', exact: true }).click();
  });
  await page.waitForFunction(() => Boolean(window.__test), { timeout: 15_000 });
  await page.evaluate(() => {
    (window as unknown as DesktopTestWindow).__canvasDrawnRowDiagnostics = true;
  });
  await page.evaluate(() => window.__test!.clearStructureLinks());
  await page.evaluate(() => window.__test!.clearStructureHoverBridges());
  await page.evaluate(() => window.__test!.clearStructureSelectionBridges());
}

export async function openSequenceDocument(page: Page, sourcePath: string): Promise<string> {
  const projectPath = await mountedFixtureSequencePath(page, sourcePath);
  const opened = await page.evaluate(
    async (path) => window.__test!.openFileAndGetDocument(path),
    projectPath
  );
  expect(opened, `openFileAndGetDocument should open ${sourcePath}`).not.toBeNull();
  if (!opened) throw new Error(`Could not open sequence document: ${sourcePath}`);
  return opened.documentId;
}

export type StructureHoverResidue = {
  chain: string;
  position: number;
  compId?: string;
  baseChain?: string;
  labelAsymId?: string;
  authAsymId?: string;
  entityId?: string;
  operator?: string;
} | null;

export type HoveredResidueSnapshot = {
  structureId: string;
  chain: string;
  position: number;
  baseChain?: string;
  labelAsymId?: string;
  authAsymId?: string;
  entityId?: string;
} | null;

export type CameraSnapshot = {
  position?: number[];
  target?: number[];
  up?: number[];
  radius?: number;
};

export type CameraSnapshotResult =
  | { ok: true; snapshot: CameraSnapshot | null }
  | { ok: false; code?: string; message: string; details?: unknown };

export function sameStructureHover(a: StructureHoverResidue, b: StructureHoverResidue): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.chain === b.chain &&
    a.position === b.position &&
    a.compId === b.compId &&
    a.baseChain === b.baseChain &&
    a.labelAsymId === b.labelAsymId &&
    a.authAsymId === b.authAsymId &&
    a.entityId === b.entityId
  );
}

export function sameHoveredResidue(a: HoveredResidueSnapshot, b: HoveredResidueSnapshot): boolean {
  if (a === null || b === null) return a === b;
  return (
    a.structureId === b.structureId &&
    a.chain === b.chain &&
    a.position === b.position &&
    a.baseChain === b.baseChain &&
    a.labelAsymId === b.labelAsymId &&
    a.authAsymId === b.authAsymId &&
    a.entityId === b.entityId
  );
}

export async function waitForResidueStore(
  page: import('playwright').Page,
  entityId: string
): Promise<void> {
  await expect
    .poll(
      async () => {
        const result = await page.evaluate(
          (path) => window.__test!.setHoveredResidue(path, null),
          entityId
        );
        return result.ok;
      },
      { timeout: 10_000, intervals: [100, 250, 500] }
    )
    .toBe(true);
}

export async function registerHoverBridge(
  page: import('playwright').Page,
  entityId: string,
  structureId: string
): Promise<void> {
  await waitForResidueStore(page, entityId);
  const result = await page.evaluate(
    ({ path, id }) => window.__test!.registerStructureHoverBridge(path, id),
    { path: entityId, id: structureId }
  );
  expect(result).toMatchObject({ ok: true });
}

export async function waitForResidueSelectionStore(
  page: import('playwright').Page,
  entityId: string
): Promise<void> {
  await expect
    .poll(
      async () => {
        return page.evaluate(async (path) => {
          const result = await window.__test!.setSequenceResidueSelections(path, []);
          const state = window.__test!.getCanvasState();
          const mountedSequenceEntityIds = Object.values(state.panels).flatMap((panel) =>
            panel.tabs.filter((tab) => tab.type === 'sequence').map((tab) => tab.entityId)
          );
          return result.ok
            ? 'ready'
            : JSON.stringify({ reason: result.reason, mountedSequenceEntityIds });
        }, entityId);
      },
      { timeout: 10_000, intervals: [100, 250, 500] }
    )
    .toBe('ready');
}

export async function readActiveStructureCameraSnapshot(
  page: import('playwright').Page,
  structureKey: string
): Promise<CameraSnapshot> {
  const result = await page.evaluate(
    (key) => window.__test!.getActiveStructureCameraSnapshotForTest(key),
    structureKey
  );
  expect(result, `active MolStar camera snapshot unavailable for ${structureKey}`).toMatchObject({
    ok: true,
  });
  const snapshot = (result as Extract<CameraSnapshotResult, { ok: true }>).snapshot;
  expect(snapshot, `active MolStar camera snapshot was null for ${structureKey}`).not.toBeNull();
  return snapshot as CameraSnapshot;
}

export async function registerSelectionBridge(
  page: import('playwright').Page,
  entityId: string,
  structureId: string,
  ownerId?: string
): Promise<void> {
  await waitForResidueSelectionStore(page, entityId);
  const result = await page.evaluate(
    ({ path, id, owner }) => window.__test!.registerStructureSelectionBridge(path, id, owner),
    { path: entityId, id: structureId, owner: ownerId }
  );
  expect(result).toMatchObject({ ok: true });
}

export async function setStructureHoveredUntilMirrored(
  page: import('playwright').Page,
  args: {
    structureId: string;
    entityId: string;
    residue: StructureHoverResidue;
    expected: HoveredResidueSnapshot;
  }
): Promise<void> {
  await expect
    .poll(
      async () => {
        const current = await page.evaluate(
          (path) => window.__test!.getHoveredResidue(path),
          args.entityId
        );
        if (sameHoveredResidue(current, args.expected)) return current;

        const local = await page.evaluate(
          (id) => window.__test!.getStructureInteractionState(id),
          args.structureId
        );
        if (args.residue && sameStructureHover(local?.hovered ?? null, args.residue)) {
          await page.evaluate(
            (id) => window.__test!.setStructureHovered(id, null),
            args.structureId
          );
          await page.waitForTimeout(100);
        }
        await page.evaluate(({ id, residue }) => window.__test!.setStructureHovered(id, residue), {
          id: args.structureId,
          residue: args.residue,
        });

        await page.waitForTimeout(100);
        return page.evaluate((path) => window.__test!.getHoveredResidue(path), args.entityId);
      },
      { timeout: 15_000, intervals: [100, 250, 500] }
    )
    .toEqual(args.expected);
}

export async function expectSequenceResidueBpRange(
  page: import('playwright').Page,
  args: {
    entityId: string;
    structureId: string;
    position: number;
    expected: { start: number; end: number };
  }
): Promise<void> {
  await expect
    .poll(
      async () => {
        const result = await page.evaluate(
          ({ path, structureId, position }) =>
            window.__test!.setHoveredResidue(path, {
              structureId,
              chain: 'A',
              position,
            }),
          {
            path: args.entityId,
            structureId: args.structureId,
            position: args.position,
          }
        );
        if (!result.ok) return null;
        return page.evaluate((path) => window.__test!.getResidueLinkBpRange(path), args.entityId);
      },
      { timeout: 10_000, intervals: [100, 250, 500] }
    )
    .toEqual(args.expected);
}
