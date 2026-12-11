import { expect } from '../electron-fixtures';
import type { Page } from '@playwright/test';
import type { DesktopTestWindow } from '../../helpers/desktop-test-window';
import { mountedFixtureSequencePath } from '../helpers/mounted-fixture-sequence';

export const PLATFORM_COMMAND_KEY = process.platform === 'darwin' ? 'Meta' : 'Control';

export async function withKeyDown(
  page: Page,
  key: string,
  action: () => Promise<void>
): Promise<void> {
  await page.keyboard.down(key);
  let actionFailed = false;
  try {
    await action();
  } catch (error) {
    actionFailed = true;
    throw error;
  } finally {
    if (!page.isClosed()) {
      if (actionFailed) await page.keyboard.up(key).catch(() => undefined);
      else await page.keyboard.up(key);
    }
  }
}

export async function withPlatformCommandKey(
  page: Page,
  action: () => Promise<void>
): Promise<void> {
  await withKeyDown(page, PLATFORM_COMMAND_KEY, action);
}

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
export type CodingDnaSelectionSnapshot = { start: number; end: number; strand: 1 | -1 };
export type ResidueSelectionSnapshot = {
  selectionId?: string;
  source?: { kind: string; id?: string; surface?: string; label?: string };
  target: {
    moleculeId?: string;
    moleculeKind: string;
    coordinateSystem: string;
    intervals: ReadonlyArray<{ start: number; end: number }>;
    label?: string;
  };
  mappings?: ReadonlyArray<
    | {
        kind: 'coding-dna';
        referenceId: string;
        featureId?: string;
        strand: 1 | -1;
        intervals: ReadonlyArray<{ start: number; end: number }>;
      }
    | {
        kind: 'structure';
        structureId: string;
        chain: string;
        position: number;
        residueStart: number;
        residueEnd: number;
        baseChain?: string;
        labelAsymId?: string;
        authAsymId?: string;
        entityId?: string;
        operator?: string;
      }
    | { kind: string }
  >;
};
export type PixelStats = {
  width: number;
  height: number;
  pixels: number;
  nonWhite: number;
  saturatedGreen: number;
  greenTint: number;
  canonicalMolstarSelectionGreen: number;
  hash: number;
};
export type PixelDiffStats = {
  pixels: number;
  changed: number;
  big: number;
  sum: number;
};
export type CameraSnapshot = {
  position?: number[];
  target?: number[];
  up?: number[];
  radius?: number;
};
export type CameraSnapshotResult =
  | { ok: true; snapshot: CameraSnapshot | null }
  | { ok: false; code?: string; message: string; details?: unknown };
export type MolstarSelectedResidueReadback =
  | {
      ok: true;
      residues: Array<{
        chain: string;
        position: number;
        labelSeqId: number | null;
        compId: string;
        selectedAtomCount: number;
        totalResidueAtomCount: number;
        baseChain?: string;
        labelAsymId?: string;
        authAsymId?: string;
        entityId?: string;
        operator?: string;
      }>;
      elementCount: number | null;
      statsLabel: string | null;
    }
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

export function vectorDelta(left: number[] | undefined, right: number[] | undefined): number {
  if (!left || !right || left.length !== right.length) return 0;
  return left.reduce((sum, value, index) => sum + Math.abs(value - right[index]), 0);
}

export function cameraDelta(left: CameraSnapshot | null, right: CameraSnapshot | null): number {
  if (!left || !right) return 0;
  return (
    vectorDelta(left.position, right.position) +
    vectorDelta(left.target, right.target) +
    vectorDelta(left.up, right.up) +
    Math.abs((left.radius ?? 0) - (right.radius ?? 0))
  );
}

export async function waitForCameraDeltaGreaterThan(
  page: import('playwright').Page,
  structureKey: string,
  baseline: CameraSnapshot,
  threshold: number
): Promise<CameraSnapshot> {
  let latest = await readActiveStructureCameraSnapshot(page, structureKey);
  await expect
    .poll(
      async () => {
        latest = await readActiveStructureCameraSnapshot(page, structureKey);
        return cameraDelta(baseline, latest);
      },
      { timeout: 5_000, intervals: [100, 250, 500] }
    )
    .toBeGreaterThan(threshold);
  return latest;
}

export async function waitForStableStructureCamera(
  page: import('playwright').Page,
  structureKey: string
): Promise<CameraSnapshot> {
  let latest = await readActiveStructureCameraSnapshot(page, structureKey);
  await expect
    .poll(
      async () => {
        const first = await readActiveStructureCameraSnapshot(page, structureKey);
        await page.waitForTimeout(250);
        const second = await readActiveStructureCameraSnapshot(page, structureKey);
        latest = second;
        return cameraDelta(first, second);
      },
      { timeout: 6_000, intervals: [250, 500] }
    )
    .toBeLessThan(0.001);
  return latest;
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

declare global {
  interface Window {
    __test?: {
      openFile: (path: string) => Promise<string | null>;
      registerStructureLink: (entry: {
        structureId: string;
        ownerId?: string;
        sequenceDocumentId: string;
        cdsLabel: string;
        cdsFeatureId?: string;
        translation: string;
        cdsStart: number;
        cdsEnd: number;
        strand: 1 | -1;
        residueTarget?: {
          chain: string;
          baseChain?: string;
          labelAsymId?: string;
          authAsymId?: string;
          entityId?: string;
          operator?: string;
          residueMappingKind?: 'identity';
          residues?: Array<{ residueIndex: number; position: number }>;
        };
        residueTargets?: Array<{
          chain: string;
          baseChain?: string;
          labelAsymId?: string;
          authAsymId?: string;
          entityId?: string;
          operator?: string;
          residueMappingKind?: 'identity';
          residues?: Array<{ residueIndex: number; position: number }>;
        }>;
        residueMolecule?: {
          moleculeId: string;
          moleculeKind: string;
          label?: string;
        };
      }) => Promise<void>;
      getStructureLinksForTest: () => Promise<Record<string, unknown>>;
      clearStructureLinks: () => Promise<void>;
      setHoveredResidue: (
        entityId: string,
        key: HoveredResidueSnapshot
      ) => Promise<{ ok: boolean; reason?: string }>;
      getHoveredResidue: (entityId: string) => Promise<HoveredResidueSnapshot>;
      setSequenceCodonHover: (
        entityId: string,
        codon: { start: number; end: number; strand: 1 | -1 } | null
      ) => Promise<{ ok: boolean; reason?: string }>;
      getSequenceCodonHover: (entityId: string) => Promise<{
        start: number;
        end: number;
        strand: 1 | -1;
        source?: 'sequence' | 'structure';
      } | null>;
      getResidueLinkBpRange: (entityId: string) => Promise<{ start: number; end: number } | null>;
      getStructureInteractionState: (structureId: string) => Promise<{
        hovered: StructureHoverResidue;
        selected: Exclude<StructureHoverResidue, null>[];
        selectedCount: number;
      } | null>;
      getActiveStructureCameraSnapshotForTest: (
        structureKey: string
      ) => Promise<CameraSnapshotResult>;
      getActiveMolstarSelectedResiduesForTest: (
        structureKey: string
      ) => Promise<MolstarSelectedResidueReadback>;
      getStructureDrawerSelectedResidueDomForTest: (structureId?: string) => Array<{
        testId: string | null;
        chain: string | null;
        position: number;
        baseChain?: string;
        labelAsymId?: string;
        authAsymId?: string;
        entityId?: string;
        operator?: string;
        text: string | null;
      }>;
      setStructureHovered: (structureId: string, residue: StructureHoverResidue) => Promise<void>;
      registerStructureHoverBridge: (
        entityId: string,
        structureId: string
      ) => Promise<{ ok: boolean; reason?: string }>;
      clearStructureHoverBridges: () => void;
      setSequenceResidueSelections: (
        entityId: string,
        selections: ReadonlyArray<ResidueSelectionSnapshot>
      ) => Promise<{ ok: boolean; reason?: string }>;
      getSequenceResidueSelections: (
        entityId: string
      ) => Promise<ReadonlyArray<ResidueSelectionSnapshot>>;
      getSequenceSelectedCodons: (
        entityId: string
      ) => Promise<ReadonlyArray<CodingDnaSelectionSnapshot>>;
      selectStructureResidue: (
        structureId: string,
        residue: Exclude<StructureHoverResidue, null>,
        extend?: boolean
      ) => Promise<void>;
      registerStructureSelectionBridge: (
        entityId: string,
        structureId: string,
        ownerId?: string
      ) => Promise<{ ok: boolean; reason?: string }>;
      clearStructureSelectionBridges: () => void;
      getStructureAttrsForTest: (structureId: string) => Promise<Record<string, unknown> | null>;
      updateStructureAttrsForTest: (
        structureId: string,
        attrs: Record<string, unknown>
      ) => Promise<{ ok: boolean; reason?: string }>;
      setStructureDrawerResolverResultForTest: (result: unknown, delayMs?: number) => void;
      openStructureDrawerForCdsLabel: (
        filePath: string,
        labelToken: string
      ) => Promise<{ ok: boolean; reason?: string; request?: unknown }>;
      getStructureDrawerState: () => { status: string; request?: unknown };
    };
  }
}

export async function openInteractiveSequenceCanvas(
  page: Page,
  documentId: string,
  timeout: number
): Promise<void> {
  await page.evaluate(
    (path) => (window as unknown as DesktopTestWindow).__test!.setSequenceViewMode?.(path, '2d'),
    documentId
  );
  await waitForResidueSelectionStore(page, documentId);
  await expect
    .poll(
      async () =>
        page.evaluate(() => {
          const diagnostics = (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics;
          return (
            typeof diagnostics?.hitTargetAt === 'function' &&
            typeof diagnostics?.scrollToBiologicalPosition === 'function'
          );
        }),
      { timeout, intervals: [100, 250, 500] }
    )
    .toBe(true);
}
