// @electron-lane linux
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ElectronApplication, Page, TestInfo } from '@playwright/test';
import { z } from 'zod';
import {
  parseGenBankFull,
  serializeGenBank,
  type AnnotatedSequence,
} from '@waypoint/sequence-utils';
import {
  parseSequencePackageDocument,
  sequencePackagePaths,
} from '../../apps/desktop/src/db/sequence-package';
import { expect, openSequenceDocument, test } from './electron-fixtures';
import { openEditableSequenceFixture } from './fixtures/editable-sequence';
import { preserveDigestClipboard } from './helpers/digest-clipboard-custody';
import { createVisualCapture, type VisualCapture } from './helpers/visual-capture';
import { scrollWrapToPosition, wrapNucleotidePoints } from '../helpers/wrap-viewer';

const originalBases = 'ACGTTGCAAA';
const retainedBases = 'GTTGCA';
const replacedBases = 'GTTGCAGG';
const copiedBases = 'AAAC';
const rangeSchema = z.object({ start: z.number(), end: z.number() });
const bindingSchema = rangeSchema.extend({
  primerId: z.string(),
  strand: z.union([z.literal(1), z.literal(-1)]),
});
const annotationSchema = rangeSchema.extend({
  name: z.string(),
  segments: z.array(rangeSchema).optional(),
});
const snapshotSchema = z.object({
  documentId: z.string(),
  sequence: z.string(),
  circular: z.boolean(),
  annotations: z.array(annotationSchema),
  cursor: z.number(),
  selection: rangeSchema.extend({ wraps: z.boolean().optional() }).nullable(),
  deletedRanges: z.array(rangeSchema),
  insertedRanges: z.array(rangeSchema),
  substitutedRanges: z.array(rangeSchema.extend({ original: z.string() })),
  historyIndex: z.number().int().nonnegative(),
  rawSequence: z.string(),
  rawAnnotations: z.array(annotationSchema),
  pendingPrimerBindings: z.array(bindingSchema),
  projectedPrimerBindings: z.array(bindingSchema),
});
type Snapshot = z.infer<typeof snapshotSchema>;
type Change = 'circular-deletion' | 'circular-cut' | 'circular-replacement' | 'circular-undo-redo';
const defaultFixture = {
  sequence: originalBases,
  annotations: [
    { name: 'selected-head', start: 1, end: 2 },
    { name: 'survivor', start: 3, end: 6 },
    { name: 'selected-tail', start: 9, end: 10 },
  ],
};

async function snapshot(page: Page): Promise<Snapshot> {
  const value: unknown = await page.evaluate(() => {
    function record(value: unknown): value is Record<string, unknown> {
      return typeof value === 'object' && value !== null && !Array.isArray(value);
    }
    const bridge: unknown = Reflect.get(window, '__test');
    if (
      !record(bridge) ||
      typeof bridge.getSequenceStore !== 'function' ||
      typeof bridge.getLoadedSequences !== 'function'
    )
      throw new Error('Sequence inspection bridge is unavailable');
    const loaded: unknown = bridge.getLoadedSequences();
    const store: unknown = bridge.getSequenceStore();
    if (
      !record(loaded) ||
      typeof loaded.activeDocumentId !== 'string' ||
      !record(store) ||
      !record(store.sequences) ||
      !record(store.drafts)
    )
      throw new Error('Active sequence document is unavailable');
    const documentId = loaded.activeDocumentId;
    const document = store.sequences[documentId];
    const draft = store.drafts[documentId];
    if (!record(document) || !record(draft))
      throw new Error('Active sequence draft is unavailable');
    if (typeof store.captureForSave !== 'function')
      throw new Error('Sequence projection is unavailable');
    const projection: unknown = store.captureForSave(documentId);
    if (!record(projection)) throw new Error('Active sequence projection is unavailable');
    return {
      documentId,
      sequence: document.sequence,
      circular: document.circular,
      annotations: document.annotations,
      cursor: draft.cursor,
      selection: draft.selection,
      deletedRanges: draft.deletedRanges,
      insertedRanges: draft.insertedRanges,
      substitutedRanges: draft.substitutedRanges,
      historyIndex: draft.historyIndex,
      rawSequence: draft.sequence,
      rawAnnotations: draft.annotations,
      pendingPrimerBindings: draft.pendingPrimerBindings,
      projectedPrimerBindings: projection.pendingPrimerBindings,
    };
  });
  return snapshotSchema.parse(value);
}

async function openFixture(
  page: Page,
  info: TestInfo,
  fixture = defaultFixture
): Promise<Snapshot> {
  await page.setViewportSize({ width: 1024, height: 768 });
  const lightMode = page.getByRole('button', { name: 'Switch to light mode', exact: true });
  if (await lightMode.isVisible()) await lightMode.click();
  await expect(
    page.getByRole('button', { name: 'Switch to dark mode', exact: true })
  ).toBeVisible();
  await page.evaluate(() => Reflect.set(window, '__canvasDrawnRowDiagnostics', true));
  mkdirSync(info.outputDir, { recursive: true });
  const sourcePath = info.outputPath('circular-selection.gb');
  writeFileSync(
    sourcePath,
    [
      `LOCUS       CIRCULAR_SELECTION        ${fixture.sequence.length} bp    DNA     circular SYN 01-JAN-2026`,
      'DEFINITION  Circular selection membership fixture.',
      'FEATURES             Location/Qualifiers',
      ...fixture.annotations.flatMap((annotation) => [
        `     misc_feature    ${annotation.start}..${annotation.end}`,
        `                     /label="${annotation.name}"`,
      ]),
      'ORIGIN',
      `        1 ${fixture.sequence}`,
      '//',
      '',
    ].join('\n')
  );
  await openEditableSequenceFixture(page, sourcePath);
  await expect(page.getByTestId('sequence-wrap-mode')).toHaveText('Wrap');
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  await expect.poll(async () => (await snapshot(page)).sequence).toBe(fixture.sequence);
  const initial = await snapshot(page);
  expect(initial.circular).toBe(true);
  expect(initial.annotations).toEqual(expect.arrayContaining(fixture.annotations));
  return initial;
}

async function selectAcrossOrigin(page: Page, start = 8, end = 1): Promise<void> {
  await scrollWrapToPosition(page, start + 1);
  await wrapNucleotidePoints(page, [start + 1, end + 1]);
  const points: unknown = await page.evaluate(
    (positions) => {
      const canvas = document.querySelector<HTMLCanvasElement>(
        '[data-testid="sequence-canvas-interactive"]'
      );
      const drawn: unknown = Reflect.get(window, '__canvasLastDrawnRows');
      const diagnostics: unknown = Reflect.get(window, '__sequenceViewerDiagnostics');
      if (
        !canvas ||
        typeof drawn !== 'object' ||
        drawn === null ||
        typeof diagnostics !== 'object' ||
        diagnostics === null
      )
        throw new Error('Painted Wrap rows are unavailable');
      const rows: unknown = Reflect.get(drawn, 'rows');
      const scrollTop: unknown = Reflect.get(drawn, 'scrollTop');
      const hitTargetAt: unknown = Reflect.get(diagnostics, 'hitTargetAt');
      if (
        !Array.isArray(rows) ||
        typeof scrollTop !== 'number' ||
        typeof hitTargetAt !== 'function'
      )
        throw new Error('Painted Wrap row geometry is unavailable');
      const rect = canvas.getBoundingClientRect();
      const ys = rows
        .flatMap((row: unknown) => {
          if (typeof row !== 'object' || row === null) return [];
          const sequenceY: unknown = Reflect.get(row, 'absoluteSequenceY');
          return typeof sequenceY === 'number' ? [sequenceY - scrollTop + 8] : [];
        })
        .filter((y) => y > 4 && y < rect.height - 4)
        .sort((a, b) => Math.abs(a - rect.height / 2) - Math.abs(b - rect.height / 2));
      return positions.map((position) => {
        for (const y of ys) {
          for (let x = 4; x < rect.width - 4; x += 3) {
            const clientX = rect.left + x;
            const clientY = rect.top + y;
            if (document.elementFromPoint(clientX, clientY) !== canvas) continue;
            const hit: unknown = Reflect.apply(hitTargetAt, diagnostics, [clientX, clientY]);
            if (
              typeof hit === 'object' &&
              hit !== null &&
              Reflect.get(hit, 'type') === 'nucleotide' &&
              Reflect.get(hit, 'position') === position - 1
            )
              return { x, y };
          }
        }
        throw new Error(`Nucleotide ${position} is not painted on a visible forward DNA band`);
      });
    },
    [start + 1, end + 1]
  );
  const pointSchema = z.object({ x: z.number().finite(), y: z.number().finite() });
  const [from, to] = z.tuple([pointSchema, pointSchema]).parse(points);
  const canvas = page.getByTestId('sequence-canvas-interactive');
  const pointerObservation = () =>
    page.evaluate((point) => {
      const canvas = document.querySelector<HTMLCanvasElement>(
        '[data-testid="sequence-canvas-interactive"]'
      );
      const scroll = document.querySelector<HTMLElement>(
        '[data-testid="sequence-scroll-container"]'
      );
      const rect = canvas?.getBoundingClientRect();
      const diagnostics: unknown = Reflect.get(window, '__sequenceViewerDiagnostics');
      const read = (name: string, ...args: number[]): unknown => {
        if (typeof diagnostics !== 'object' || diagnostics === null) return null;
        const method: unknown = Reflect.get(diagnostics, name);
        return typeof method === 'function' ? Reflect.apply(method, diagnostics, args) : null;
      };
      return {
        point,
        canvas: rect?.toJSON(),
        scroll: scroll && {
          rect: scroll.getBoundingClientRect().toJSON(),
          top: scroll.scrollTop,
          left: scroll.scrollLeft,
        },
        hit: rect ? read('hitTargetAt', rect.left + point.x, rect.top + point.y) : null,
        anchor: read('viewportAnchor'),
        frame: read('frameState'),
        drawn: Reflect.get(window, '__canvasLastDrawnRows'),
        pointerDown: Reflect.get(window, '__e2e3839PointerObservation'),
        mouseDown: Reflect.get(window, '__e2e3839MouseObservation'),
      };
    }, from);
  await canvas.evaluate((element) => {
    for (const eventType of ['pointerdown', 'mousedown']) {
      const key =
        eventType === 'pointerdown' ? '__e2e3839PointerObservation' : '__e2e3839MouseObservation';
      Reflect.deleteProperty(window, key);
      element.addEventListener(
        eventType,
        (event) => {
          if (!(event instanceof MouseEvent)) return;
          const rect = element.getBoundingClientRect();
          const diagnostics: unknown = Reflect.get(window, '__sequenceViewerDiagnostics');
          const hitTargetAt: unknown =
            typeof diagnostics === 'object' && diagnostics !== null
              ? Reflect.get(diagnostics, 'hitTargetAt')
              : null;
          Reflect.set(window, key, {
            clientX: event.clientX,
            clientY: event.clientY,
            canvas: rect.toJSON(),
            hit:
              typeof hitTargetAt === 'function'
                ? Reflect.apply(hitTargetAt, diagnostics, [event.clientX, event.clientY])
                : null,
          });
        },
        { capture: true, once: true, passive: true }
      );
    }
  });
  await test.info().attach('wrapped-selection-before-pointer', {
    body: JSON.stringify({ pointer: await pointerObservation(), draft: await snapshot(page) }),
    contentType: 'application/json',
  });
  await canvas.click({ position: from });
  await test.info().attach('wrapped-selection-after-pointer', {
    body: JSON.stringify({ pointer: await pointerObservation(), draft: await snapshot(page) }),
    contentType: 'application/json',
  });
  try {
    await expect.poll(async () => (await snapshot(page)).cursor).toBe(start);
  } catch (error) {
    const screenshot = await Promise.allSettled([page.screenshot()]);
    const result = screenshot[0];
    if (result?.status === 'fulfilled') {
      await test.info().attach('wrapped-selection-pointer-failure', {
        body: result.value,
        contentType: 'image/png',
      });
    } else {
      await test.info().attach('wrapped-selection-screenshot-failure', {
        body: String(result?.reason),
        contentType: 'text/plain',
      });
    }
    throw error;
  }
  await canvas.click({ position: to, modifiers: ['Shift'] });
  await expect
    .poll(async () => (await snapshot(page)).selection)
    .toEqual({ start, end, wraps: true });
}

async function expectDeletion(page: Page): Promise<Snapshot> {
  await expect.poll(async () => (await snapshot(page)).selection).toBeNull();
  await expect.poll(async () => (await snapshot(page)).deletedRanges.length).toBeGreaterThan(0);
  await expect.poll(async () => (await snapshot(page)).sequence).toBe(retainedBases);
  expect((await snapshot(page)).annotations).toEqual([{ name: 'survivor', start: 1, end: 4 }]);
  return snapshot(page);
}

async function clickEditModeAction(page: Page, action: 'save' | 'discard'): Promise<void> {
  await page.getByTestId('edit-mode-bar').hover({ position: { x: 8, y: 8 } });
  await expect(
    page.getByRole('tooltip').filter({ hasText: 'Sign in before creating a Deep Share.' })
  ).not.toBeVisible();
  await page.getByTestId(`edit-mode-${action}-btn`).click();
}

async function captureState(
  page: Page,
  info: TestInfo,
  capture: VisualCapture,
  change: string,
  state: string
): Promise<void> {
  await page.mouse.move(20, 20);
  await info.attach(`${change}-document-state`, {
    body: JSON.stringify(await snapshot(page)),
    contentType: 'application/json',
  });
  await capture(page, change, state);
}

async function undoTo(page: Page, previous: Snapshot): Promise<void> {
  const steps = (await snapshot(page)).historyIndex - previous.historyIndex;
  expect(steps).toBeGreaterThan(0);
  expect(steps).toBeLessThanOrEqual(8);
  for (let step = 0; step < steps; step++) await page.keyboard.press('ControlOrMeta+z');
  await expect.poll(async () => (await snapshot(page)).sequence).toBe(previous.sequence);
  expect((await snapshot(page)).deletedRanges).toEqual(previous.deletedRanges);
  expect((await snapshot(page)).annotations).toEqual(previous.annotations);
}

async function expectLinearMapLength(page: Page, length: number): Promise<void> {
  await expect(page.getByTestId('sequence-minimap')).toHaveAttribute('data-map-shape', 'linear');
  await expect
    .poll(() =>
      page.evaluate(() => {
        const genome: unknown = Reflect.get(window, '__webglGenome');
        return typeof genome === 'object' && genome !== null ? Reflect.get(genome, 'length') : null;
      })
    )
    .toBe(length);
}

const primerSourceBases = 'CCGGAATTCCGGAATTCCGG';
const pastedPrimerBases = 'ACGTTCCGGAATTCCGGAATTCCGGGCAAA';
const deletedPrimerBases = 'GTTCCGGAATTCCGGAATTCCGGGCA';

async function reconcileImportedProject(page: Page, workspaceRoot: string): Promise<void> {
  await page.evaluate(
    (root) =>
      new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          window.removeEventListener('waypoint:workspace-reconciled', onReconciled);
          window.clearTimeout(timeout);
        };
        const onReconciled = (event: Event) => {
          const detail: unknown = event instanceof CustomEvent ? event.detail : undefined;
          if (
            typeof detail !== 'object' ||
            detail === null ||
            Reflect.get(detail, 'workspaceRoot') !== root
          )
            return;
          cleanup();
          resolve();
        };
        const timeout = window.setTimeout(() => {
          cleanup();
          reject(new Error(`Workspace reconcile did not complete for ${root}`));
        }, 30_000);
        window.addEventListener('waypoint:workspace-reconciled', onReconciled);
        window.dispatchEvent(
          new CustomEvent('waypoint:workspace-files-changed', { detail: { workspaceRoot: root } })
        );
      }),
    workspaceRoot
  );
}

async function openBoundPrimerSource(page: Page): Promise<string> {
  await page.waitForFunction(() => {
    const api: unknown = Reflect.get(window, 'electronAPI');
    const bridge: unknown = Reflect.get(window, '__test');
    if (typeof api !== 'object' || api === null || typeof bridge !== 'object' || bridge === null)
      return false;
    const workspace: unknown = Reflect.get(api, 'workspace');
    return (
      typeof workspace === 'object' &&
      workspace !== null &&
      typeof Reflect.get(workspace, 'importSequenceFromContent') === 'function' &&
      typeof Reflect.get(bridge, 'mountFolderInPlace') === 'function' &&
      typeof Reflect.get(bridge, 'seedBoundPrimerArtifact') === 'function'
    );
  });
  const source = z.object({ workspaceRoot: z.string(), productPath: z.string() }).parse(
    await page.evaluate(async (bases) => {
      function record(value: unknown): value is Record<string, unknown> {
        return typeof value === 'object' && value !== null && !Array.isArray(value);
      }
      async function call(owner: unknown, name: string, ...args: unknown[]): Promise<unknown> {
        if (!record(owner) || typeof owner[name] !== 'function')
          throw new Error(`Missing native fixture method ${name}`);
        return Reflect.apply(owner[name], owner, args);
      }
      const api: unknown = Reflect.get(window, 'electronAPI');
      const bridge: unknown = Reflect.get(window, '__test');
      if (!record(api)) throw new Error('Native fixture API is unavailable');
      const project = await call(api.workspace, 'createEmptyWorkspace', {
        name: 'Circular primer source',
      });
      if (!record(project) || typeof project.rootPath !== 'string')
        throw new Error('Primer source project was not created');
      await call(bridge, 'mountFolderInPlace', project.rootPath);
      const imported = await call(api.workspace, 'importSequenceFromContent', {
        targetRoot: project.rootPath,
        relativePath: 'circular-primer-source.gb',
        collisionPolicy: 'refuse',
        content: [
          'LOCUS       PRIMER_SOURCE            20 bp    DNA     circular SYN 01-JAN-2026',
          'FEATURES             Location/Qualifiers',
          '     misc_feature    1..20',
          '                     /label="pasted-feature"',
          'ORIGIN',
          `        1 ${bases}`,
          '//',
          '',
        ].join('\n'),
      });
      if (
        !record(imported) ||
        imported.kind !== 'imported' ||
        !Array.isArray(imported.packageProductPaths) ||
        imported.packageProductPaths.length !== 1 ||
        typeof imported.packageProductPaths[0] !== 'string'
      )
        throw new Error('Primer source import did not create one managed document');
      const productPath: string = imported.packageProductPaths[0];
      await call(bridge, 'waitForWorkspaceReconcileIdle', project.rootPath);
      return { workspaceRoot: project.rootPath, productPath };
    }, primerSourceBases)
  );
  await reconcileImportedProject(page, source.workspaceRoot);
  const { documentId } = await openManagedFixtureDocument(page, source.productPath);
  const readSequenceId = () =>
    page.evaluate(
      async ({ productPath, documentId }) => {
        const api: unknown = Reflect.get(window, 'electronAPI');
        if (typeof api !== 'object' || api === null)
          throw new Error('Native database API is unavailable');
        const db: unknown = Reflect.get(api, 'db');
        if (typeof db !== 'object' || db === null)
          throw new Error('Native database is unavailable');
        const select: unknown = Reflect.get(db, 'select');
        if (typeof select !== 'function') throw new Error('Native query method is unavailable');
        const rows: unknown = await Reflect.apply(select, db, [
          'SELECT s.id FROM sequences s JOIN indexed_files f ON f.id = s.file_id WHERE f.path = ? AND s.document_id = ?',
          [productPath, documentId],
        ]);
        if (!Array.isArray(rows) || typeof rows[0] !== 'object' || rows[0] === null) return null;
        const id: unknown = Reflect.get(rows[0], 'id');
        return typeof id === 'number' ? id : null;
      },
      { productPath: source.productPath, documentId }
    );
  await expect.poll(readSequenceId).not.toBeNull();
  const sequenceId = z
    .number()
    .int()
    .parse(await readSequenceId());
  const seeded = z.object({ primerId: z.string() }).parse(
    await page.evaluate(
      async (input) => {
        const bridge: unknown = Reflect.get(window, '__test');
        if (typeof bridge !== 'object' || bridge === null)
          throw new Error('Primer fixture bridge is unavailable');
        const seed: unknown = Reflect.get(bridge, 'seedBoundPrimerArtifact');
        if (typeof seed !== 'function') throw new Error('Bound primer fixture is unavailable');
        return Reflect.apply(seed, bridge, [input]);
      },
      {
        workspaceRoot: source.workspaceRoot,
        name: 'circular-surviving-primer',
        sequence: primerSourceBases,
        targetFilePath: source.productPath,
        targetDocumentId: documentId,
        targetLength: 20,
        targetTopology: 'circular',
        bindingSequenceId: sequenceId,
        bindingStart: 0,
        bindingEnd: 20,
        bindingStrand: 1,
      }
    )
  );
  await expect
    .poll(() =>
      page.evaluate(() => {
        const genome: unknown = Reflect.get(window, '__webglGenome');
        if (typeof genome !== 'object' || genome === null) return 0;
        const primers: unknown = Reflect.get(genome, 'primers');
        return Array.isArray(primers) ? primers.length : 0;
      })
    )
    .toBe(1);
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  return seeded.primerId;
}

const scientificAnnotationSchema = annotationSchema.extend({
  type: z.string(),
  direction: z.union([z.literal(1), z.literal(-1), z.literal(0)]),
  qualifiers: z.record(z.array(z.string())).default({}),
});
const scientificModelSchema = z.object({
  id: z.string(),
  name: z.string(),
  sequence: z.string(),
  length: z.number().int(),
  circular: z.boolean(),
  annotations: z.array(scientificAnnotationSchema),
  description: z.string().optional(),
  molecule: z.string().optional(),
});
const ownerSnapshotSchema = z.object({
  documentId: z.string(),
  dirty: z.boolean(),
  model: scientificModelSchema,
});
type ScientificModel = z.infer<typeof scientificModelSchema>;

async function ownerSnapshot(page: Page) {
  return ownerSnapshotSchema.parse(
    await page.evaluate(() => {
      function record(value: unknown): value is Record<string, unknown> {
        return typeof value === 'object' && value !== null;
      }
      const bridge: unknown = Reflect.get(window, '__test');
      if (
        !record(bridge) ||
        typeof bridge.getLoadedSequences !== 'function' ||
        typeof bridge.getSequenceStore !== 'function'
      )
        throw new Error('Native sequence bridge is unavailable');
      const loaded: unknown = bridge.getLoadedSequences();
      const store: unknown = bridge.getSequenceStore();
      if (
        !record(loaded) ||
        typeof loaded.activeDocumentId !== 'string' ||
        !record(store) ||
        !record(store.dirtyPaths) ||
        !record(store.sequences)
      )
        throw new Error('Active native document is unavailable');
      const documentId = loaded.activeDocumentId;
      return {
        documentId,
        dirty: store.dirtyPaths[documentId] === true,
        model: store.sequences[documentId],
      };
    })
  );
}

async function openManagedFixtureDocument(page: Page, productPath: string) {
  const opened = z
    .object({ tabId: z.string(), documentId: z.string() })
    .parse(await openSequenceDocument(page, productPath));
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
  await expect(page.getByText('Read Only', { exact: true })).toHaveCount(0);
  const packageRoot = dirname(productPath);
  const document = parseSequencePackageDocument(
    readFileSync(sequencePackagePaths(packageRoot).metaPath, 'utf8')
  );
  expect(
    sequencePackagePaths(packageRoot, { productFile: document.product.file }).productPath
  ).toBe(productPath);
  expect(opened.documentId).toBe(document.id);
  const canvas = z
    .object({
      focusedPanelId: z.string(),
      panels: z.array(
        z.object({
          id: z.string(),
          activeTabId: z.string().nullable(),
          tabs: z.array(
            z.object({ id: z.string(), type: z.string(), entityId: z.string().optional() })
          ),
        })
      ),
    })
    .parse(
      await page.evaluate(() => {
        const bridge: unknown = Reflect.get(window, '__test');
        if (typeof bridge !== 'object' || bridge === null)
          throw new Error('Sequence loader is unavailable');
        const inspect: unknown = Reflect.get(bridge, 'getCanvasState');
        if (typeof inspect !== 'function') throw new Error('Canvas inspection is unavailable');
        return Reflect.apply(inspect, bridge, []);
      })
    );
  const panel = canvas.panels.find(({ id }) => id === canvas.focusedPanelId);
  expect(panel?.activeTabId).toBe(opened.tabId);
  expect(panel?.tabs.find(({ id }) => id === opened.tabId)).toMatchObject({
    type: 'sequence',
    entityId: document.id,
  });
  await expect.poll(async () => (await ownerSnapshot(page)).documentId).toBe(document.id);
  return opened;
}

function scientificContent(model: ScientificModel | AnnotatedSequence) {
  return {
    sequence: model.sequence,
    length: model.length,
    circular: model.circular,
    annotations: model.annotations.map((annotation) => ({
      name: annotation.name,
      type: annotation.type,
      start: annotation.start,
      end: annotation.end,
      direction: annotation.direction,
      segments: annotation.segments ?? [],
      qualifiers: Object.fromEntries(
        Object.entries(annotation.qualifiers ?? {}).filter(([key]) => !key.startsWith('_'))
      ),
    })),
  };
}

const persistenceFixture = [
  'LOCUS       CIRCULAR_PERSISTENCE      20 bp    DNA     circular SYN 01-JAN-2026',
  'DEFINITION  Native circular persistence fixture.',
  'FEATURES             Location/Qualifiers',
  '     misc_feature    1..2',
  '                     /label="selected-head"',
  '                     /dnaforge_ann_id="38390001-0000-4000-8000-000000000001"',
  '     CDS             join(3..5,8..10)',
  '                     /label="forward-joined"',
  '                     /dnaforge_ann_id="38390002-0000-4000-8000-000000000002"',
  '                     /codon_start=1',
  '                     /transl_table=11',
  '                     /note="forward first"',
  '                     /note="forward second"',
  '     CDS             complement(join(11..13,16..18))',
  '                     /label="reverse-joined"',
  '                     /dnaforge_ann_id="38390003-0000-4000-8000-000000000003"',
  '                     /codon_start=2',
  '                     /transl_table=11',
  '                     /note="reverse first"',
  '                     /note="reverse second"',
  '     misc_feature    19..20',
  '                     /label="selected-tail"',
  '                     /dnaforge_ann_id="38390004-0000-4000-8000-000000000004"',
  'ORIGIN',
  '        1 ACGTACGTACGTACGTACGT',
  '//',
  '',
].join('\n');

async function openPersistenceFixture(page: Page, info: TestInfo) {
  await page.setViewportSize({ width: 1024, height: 768 });
  const lightMode = page.getByRole('button', { name: 'Switch to light mode', exact: true });
  if (await lightMode.isVisible()) await lightMode.click();
  await expect(
    page.getByRole('button', { name: 'Switch to dark mode', exact: true })
  ).toBeVisible();
  await page.evaluate(() => {
    Reflect.set(window, '__webglExposeForTests', true);
    Reflect.set(window, '__canvasDrawnRowDiagnostics', true);
    Reflect.set(window, '__selectionPaintObserver', (frame: unknown) =>
      Reflect.set(window, '__e2e3839SelectionPaint', frame)
    );
    Reflect.set(window, '__mainSelectionPaintObserver', (frame: unknown) =>
      Reflect.set(window, '__e2e3839SelectionPaint', frame)
    );
  });
  mkdirSync(info.outputDir, { recursive: true });
  writeFileSync(info.outputPath('circular-persistence-import.gb'), persistenceFixture);
  const opened = z.object({ workspaceRoot: z.string(), productPath: z.string() }).parse(
    await page.evaluate(async (content) => {
      function record(value: unknown): value is Record<string, unknown> {
        return typeof value === 'object' && value !== null;
      }
      async function call(owner: unknown, name: string, ...args: unknown[]): Promise<unknown> {
        if (!record(owner) || typeof owner[name] !== 'function')
          throw new Error(`Native fixture method ${name} is unavailable`);
        return Reflect.apply(owner[name], owner, args);
      }
      const bridge: unknown = Reflect.get(window, '__test');
      const api: unknown = Reflect.get(window, 'electronAPI');
      if (!record(api)) throw new Error('Native fixture import is unavailable');
      const project = await call(api.workspace, 'createEmptyWorkspace', {
        name: 'Circular persistence acceptance',
      });
      if (!record(project) || typeof project.rootPath !== 'string')
        throw new Error('Native project creation failed');
      await call(bridge, 'mountFolderInPlace', project.rootPath);
      const roots = await call(bridge, 'getWorkspaceRootPaths');
      if (!Array.isArray(roots) || !roots.includes(project.rootPath))
        throw new Error('The native project was not mounted');
      const imported = await call(api.workspace, 'importSequenceFromContent', {
        targetRoot: project.rootPath,
        relativePath: 'circular-persistence.gb',
        content,
        collisionPolicy: 'refuse',
      });
      if (
        !record(imported) ||
        imported.kind !== 'imported' ||
        !Array.isArray(imported.packageProductPaths) ||
        imported.packageProductPaths.length !== 1 ||
        typeof imported.packageProductPaths[0] !== 'string'
      )
        throw new Error('Expected one managed circular product');
      const productPath = imported.packageProductPaths[0];
      await call(bridge, 'waitForWorkspaceReconcileIdle', project.rootPath);
      return { workspaceRoot: project.rootPath, productPath };
    }, persistenceFixture)
  );
  await reconcileImportedProject(page, opened.workspaceRoot);
  await openManagedFixtureDocument(page, opened.productPath);
  await expect
    .poll(async () => (await ownerSnapshot(page)).model.sequence.toUpperCase())
    .toBe('ACGTACGTACGTACGTACGT');
  return opened;
}

async function selectOnCircularMap(page: Page, info: TestInfo) {
  const map = page.getByTestId('sequence-minimap');
  await page.locator('.sequence-map-topology-marker[data-marker="circular"]').click();
  await map.locator('canvas').scrollIntoViewIfNeeded();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const renderer: unknown = Reflect.get(window, '__webglRenderer');
        return (
          typeof renderer === 'object' &&
          renderer !== null &&
          typeof Reflect.get(renderer, 'getCurrentPathMapper') === 'function' &&
          Reflect.apply(Reflect.get(renderer, 'getCurrentPathMapper'), renderer, []) !== null
        );
      })
    )
    .toBe(true);
  const points = z
    .tuple([
      z.object({ x: z.number(), y: z.number(), boundary: z.literal(18) }),
      z.object({ x: z.number(), y: z.number(), boundary: z.literal(2) }),
    ])
    .parse(
      await page.evaluate(() => {
        function record(value: unknown): value is Record<string, unknown> {
          return typeof value === 'object' && value !== null;
        }
        const renderer: unknown = Reflect.get(window, '__webglRenderer');
        const state: unknown = Reflect.get(window, '__webglState');
        const canvas = document.querySelector<HTMLCanvasElement>(
          '[data-testid="sequence-minimap"] canvas'
        );
        if (
          !record(renderer) ||
          !record(state) ||
          !canvas ||
          typeof state.width !== 'number' ||
          typeof state.height !== 'number' ||
          typeof renderer.getCurrentPathMapper !== 'function' ||
          typeof renderer.screenToBoundaryBp !== 'function'
        )
          throw new Error('Map pointer geometry is unavailable');
        const path: unknown = Reflect.apply(renderer.getCurrentPathMapper, renderer, []);
        if (!record(path) || typeof path.boundaryAt !== 'function')
          throw new Error('Map backbone geometry is unavailable');
        const rect = canvas.getBoundingClientRect();
        const width = state.width;
        const height = state.height;
        const boundaryAt = path.boundaryAt;
        const screenToBoundaryBp = renderer.screenToBoundaryBp;
        return [18, 2].map((boundary) => {
          const local: unknown = Reflect.apply(boundaryAt, path, [boundary, 'backbone']);
          if (!record(local) || typeof local.x !== 'number' || typeof local.y !== 'number')
            throw new Error('Map boundary is unavailable');
          const x = Math.round(rect.left + (local.x * rect.width) / width);
          const y = Math.round(rect.top + (local.y * rect.height) / height);
          for (const dx of [-1, 0, 1])
            for (const dy of [-1, 0, 1]) {
              if (document.elementFromPoint(x + dx, y + dy) !== canvas)
                throw new Error('Map boundary is occluded');
              const hit: unknown = Reflect.apply(screenToBoundaryBp, renderer, [
                ((x + dx - rect.left) * width) / rect.width,
                ((y + dy - rect.top) * height) / rect.height,
                state,
              ]);
              if (hit !== boundary)
                throw new Error('Map boundary is not stable at native pointer precision');
            }
          return { x, y, boundary };
        });
      })
    );
  await info.attach('native-map-pointer-geometry', {
    body: JSON.stringify({ points, map: await map.boundingBox() }),
    contentType: 'application/json',
  });
  await page.mouse.move(points[0].x, points[0].y);
  await page.mouse.down();
  await page.mouse.move(points[1].x, points[1].y, { steps: 12 });
  await page.mouse.up();
  await expect
    .poll(() =>
      page.evaluate(() => {
        const state: unknown = Reflect.get(window, '__webglState');
        return typeof state === 'object' && state !== null
          ? Reflect.get(state, 'highlightRange')
          : null;
      })
    )
    .toEqual([18, 1]);
  await info.attach('native-map-selection-state', {
    body: JSON.stringify(
      await page.evaluate(() => {
        const state: unknown = Reflect.get(window, '__webglState');
        if (typeof state !== 'object' || state === null)
          throw new Error('Map state is unavailable');
        return Object.fromEntries(
          ['width', 'height', 'viewOffset', 'zoom', 'morph', 'highlightRange'].map((key) => [
            key,
            Reflect.get(state, key),
          ])
        );
      })
    ),
    contentType: 'application/json',
  });
}

async function attachSelectionGeometry(page: Page, info: TestInfo) {
  await wrapNucleotidePoints(page, [19, 2]);
  await expect
    .poll(() =>
      page.evaluate(() => {
        const paint: unknown = Reflect.get(window, '__e2e3839SelectionPaint');
        return typeof paint === 'object' && paint !== null ? Reflect.get(paint, 'selection') : null;
      })
    )
    .toMatchObject({ start: 18, end: 1, wraps: true });
  const geometry = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(
      '[data-testid="sequence-canvas-interactive"]'
    );
    const diagnostics: unknown = Reflect.get(window, '__sequenceViewerDiagnostics');
    const drawn: unknown = Reflect.get(window, '__canvasLastDrawnRows');
    if (
      !canvas ||
      typeof diagnostics !== 'object' ||
      diagnostics === null ||
      typeof drawn !== 'object' ||
      drawn === null
    )
      throw new Error('Wrap highlight geometry is unavailable');
    const anchor: unknown = Reflect.get(diagnostics, 'viewportAnchor');
    const hitTargetAt: unknown = Reflect.get(diagnostics, 'hitTargetAt');
    const rows: unknown = Reflect.get(drawn, 'rows');
    const scrollTop: unknown = Reflect.get(drawn, 'scrollTop');
    if (
      typeof anchor !== 'function' ||
      typeof hitTargetAt !== 'function' ||
      !Array.isArray(rows) ||
      typeof scrollTop !== 'number'
    )
      throw new Error('Painted Wrap origin copies are unavailable');
    const rect = canvas.getBoundingClientRect();
    const endpoints = rows.flatMap((row: unknown) => {
      if (typeof row !== 'object' || row === null) return [];
      const sequenceY: unknown = Reflect.get(row, 'absoluteSequenceY');
      if (typeof sequenceY !== 'number') return [];
      const y = sequenceY - scrollTop + 8;
      if (y < 4 || y > rect.height - 4) return [];
      const hits = [];
      for (let x = 4; x < rect.width - 4; x += 3) {
        const hit: unknown = Reflect.apply(hitTargetAt, diagnostics, [rect.left + x, rect.top + y]);
        if (
          typeof hit === 'object' &&
          hit !== null &&
          Reflect.get(hit, 'type') === 'nucleotide' &&
          [18, 1].includes(Reflect.get(hit, 'position'))
        )
          hits.push({ x, y, position: Reflect.get(hit, 'position'), hit, row });
      }
      return hits;
    });
    return {
      canvas: rect.toJSON(),
      anchor: Reflect.apply(anchor, diagnostics, []),
      drawn,
      endpoints,
      paint: Reflect.get(window, '__e2e3839SelectionPaint'),
      map: Reflect.get(window, '__webglState'),
    };
  });
  await info.attach('map-to-edit-origin-highlight-geometry', {
    body: JSON.stringify(geometry),
    contentType: 'application/json',
  });
  expect(geometry.endpoints.length).toBeGreaterThan(1);
  expect(new Set(geometry.endpoints.map(({ position }) => position))).toEqual(new Set([18, 1]));
  expect(geometry.paint).toMatchObject({ selection: { start: 18, end: 1, wraps: true } });
  expect(geometry.canvas.left).toBeGreaterThan(0);
  expect(geometry.canvas.top).toBeGreaterThan(0);
}

async function closeAndReopen(page: Page, electronApp: ElectronApplication, productPath: string) {
  await electronApp.evaluate(({ Menu }) => {
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => {
      for (const item of items) {
        if (item.label === 'Close Tab') return item;
        const nested = find(item.submenu?.items ?? []);
        if (nested) return nested;
      }
      return undefined;
    };
    const command = find(Menu.getApplicationMenu()?.items ?? []);
    if (!command) throw new Error('Native Close Tab command is unavailable');
    command.click();
  });
  await expect(page.getByTestId('sequence-viewer-container')).not.toBeVisible();
  await openManagedFixtureDocument(page, productPath);
  return ownerSnapshot(page);
}

const changes: Change[] = [
  'circular-deletion',
  'circular-cut',
  'circular-replacement',
  'circular-undo-redo',
];

test.describe('circular selection mutations', () => {
  test.afterEach(async ({ page }, info) => {
    if (info.status === info.expectedStatus) return;
    const [result] = await Promise.allSettled([page.screenshot()]);
    if (result.status === 'fulfilled') {
      await info.attach('circular-native-failure', {
        body: result.value,
        contentType: 'image/png',
      });
    } else {
      await info.attach('circular-native-failure-screenshot-error', {
        body: String(result.reason),
        contentType: 'text/plain',
      });
    }
  });
  test('circular-native-persistence', async ({ page, electronApp }, info) => {
    test.setTimeout(120_000);
    const capture = createVisualCapture(info);
    const opened = await openPersistenceFixture(page, info);
    const paths = sequencePackagePaths(dirname(opened.productPath));
    const originalBytes = readFileSync(opened.productPath, 'utf8');
    const originalMarker = readFileSync(paths.metaPath, 'utf8');
    const initial = await ownerSnapshot(page);
    const original = scientificContent(parseGenBankFull(originalBytes));
    expect(scientificContent(initial.model)).toEqual(original);
    expect(original).toMatchObject({
      sequence: 'ACGTACGTACGTACGTACGT',
      length: 20,
      circular: true,
    });
    expect(
      original.annotations.map(({ name, start, end, direction, segments }) => ({
        name,
        start,
        end,
        direction,
        segments,
      }))
    ).toEqual([
      { name: 'selected-head', start: 1, end: 2, direction: 0, segments: [] },
      {
        name: 'forward-joined',
        start: 3,
        end: 10,
        direction: 1,
        segments: [
          { start: 3, end: 5 },
          { start: 8, end: 10 },
        ],
      },
      {
        name: 'reverse-joined',
        start: 11,
        end: 18,
        direction: -1,
        segments: [
          { start: 11, end: 13 },
          { start: 16, end: 18 },
        ],
      },
      { name: 'selected-tail', start: 19, end: 20, direction: 0, segments: [] },
    ]);
    expect(original.annotations.map((annotation) => annotation.qualifiers.dnaforge_ann_id)).toEqual(
      [
        ['38390001-0000-4000-8000-000000000001'],
        ['38390002-0000-4000-8000-000000000002'],
        ['38390003-0000-4000-8000-000000000003'],
        ['38390004-0000-4000-8000-000000000004'],
      ]
    );
    const [, forward, reverse] = z
      .tuple([
        scientificAnnotationSchema,
        scientificAnnotationSchema,
        scientificAnnotationSchema,
        scientificAnnotationSchema,
      ])
      .parse(original.annotations);
    expect(forward.qualifiers).toMatchObject({
      codon_start: ['1'],
      transl_table: ['11'],
      note: ['forward first', 'forward second'],
    });
    expect(reverse.qualifiers).toMatchObject({
      codon_start: ['2'],
      transl_table: ['11'],
      note: ['reverse first', 'reverse second'],
    });
    const expected = {
      sequence: 'GTACGTACGTACGTAC',
      length: 16,
      circular: true,
      annotations: [
        {
          ...forward,
          start: 1,
          end: 8,
          segments: [
            { start: 1, end: 3 },
            { start: 6, end: 8 },
          ],
        },
        {
          ...reverse,
          start: 9,
          end: 16,
          segments: [
            { start: 9, end: 11 },
            { start: 14, end: 16 },
          ],
        },
      ],
    };
    const checkpoint = async (id: string, state: string) => {
      await info.attach(`${id}-native-owner-state`, {
        body: JSON.stringify(await ownerSnapshot(page)),
        contentType: 'application/json',
      });
      await page.mouse.move(20, 20);
      await capture(page, id, state);
    };
    await info.attach('canonical-original-genbank', {
      body: originalBytes,
      contentType: 'text/plain',
    });
    await info.attach('canonical-original-package-marker', {
      body: originalMarker,
      contentType: 'application/json',
    });
    await selectOnCircularMap(page, info);
    await checkpoint(
      'circular-map-selected',
      'Native map drag selects biological indices18,19,0,1 before Edit'
    );
    await page.getByTestId('sequence-edit-button').click();
    await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
    await expect
      .poll(async () => (await snapshot(page)).selection)
      .toEqual({ start: 18, end: 1, wraps: true });
    await attachSelectionGeometry(page, info);
    await checkpoint(
      'circular-map-edit-handoff',
      'Map selection18..1 with wraps true arrives in the native edit owner'
    );
    await page.keyboard.press('Delete');
    await expect
      .poll(async () => scientificContent((await ownerSnapshot(page)).model))
      .toEqual(expected);
    expect((await ownerSnapshot(page)).dirty).toBe(true);
    await clickEditModeAction(page, 'save');
    await expect.poll(async () => (await ownerSnapshot(page)).dirty).toBe(false);
    await expect(page.getByTestId('edit-mode-bar')).not.toBeVisible();
    expect(scientificContent(parseGenBankFull(readFileSync(opened.productPath, 'utf8')))).toEqual(
      expected
    );
    expect((await ownerSnapshot(page)).documentId).toBe(initial.documentId);
    await checkpoint(
      'circular-owner-saved',
      'Native Save acknowledged; canonical managed product matches exact bases and annotation membership'
    );
    const reopened = await closeAndReopen(page, electronApp, opened.productPath);
    expect(reopened.documentId).toBe(initial.documentId);
    expect(reopened.model.id).toBe(initial.model.id);
    expect(reopened.dirty).toBe(false);
    expect(scientificContent(reopened.model)).toEqual(expected);
    const exportedPath = info.outputPath('circular-reopened-serializer-export.gb');
    writeFileSync(
      exportedPath,
      serializeGenBank(reopened.model, { date: new Date('2026-01-01T00:00:00Z') }),
      { flag: 'wx' }
    );
    expect(scientificContent(parseGenBankFull(readFileSync(exportedPath, 'utf8')))).toEqual(
      expected
    );
    await info.attach('reopened-serializer-export', {
      path: exportedPath,
      contentType: 'text/plain',
    });
    await checkpoint(
      'circular-reopened-exported',
      'Workspace reopen preserves identities and scientific content; production serializer export independently reparses to the literal result'
    );
    await page.getByTestId('sequence-edit-button').click();
    await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
    await page.keyboard.press('Home');
    expect((await snapshot(page)).cursor).toBe(0);
    await page.keyboard.press('Delete');
    await page.keyboard.type('N');
    const retriedExpected = {
      ...expected,
      sequence: 'NTACGTACGTACGTAC',
    };
    await expect
      .poll(async () => scientificContent((await ownerSnapshot(page)).model))
      .toEqual(retriedExpected);
    const draftBeforeFailure = await snapshot(page);
    const productBeforeFailure = readFileSync(opened.productPath, 'utf8');
    const markerBeforeFailure = readFileSync(paths.metaPath, 'utf8');
    const contentsMode = statSync(paths.contentsDir).mode;
    const failureToast = page.getByText(/Couldn't save .*Your changes are still open/);
    chmodSync(paths.contentsDir, 0o500);
    try {
      await clickEditModeAction(page, 'save');
      await expect(failureToast).toBeVisible();
      await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
      expect((await ownerSnapshot(page)).dirty).toBe(true);
      expect(await snapshot(page)).toEqual(draftBeforeFailure);
      expect(scientificContent((await ownerSnapshot(page)).model)).toEqual(retriedExpected);
      expect(readFileSync(opened.productPath, 'utf8')).toBe(productBeforeFailure);
      expect(readFileSync(paths.metaPath, 'utf8')).toBe(markerBeforeFailure);
      await checkpoint(
        'circular-save-failed',
        'Real managed Contents write failure remains visible; edited draft and previous canonical product/marker are preserved'
      );
    } finally {
      chmodSync(paths.contentsDir, contentsMode);
    }
    expect(statSync(paths.contentsDir).mode).toBe(contentsMode);
    await clickEditModeAction(page, 'save');
    await expect.poll(async () => (await ownerSnapshot(page)).dirty).toBe(false);
    await expect(page.getByTestId('edit-mode-bar')).not.toBeVisible();
    await expect(failureToast).not.toBeVisible();
    expect(scientificContent(parseGenBankFull(readFileSync(opened.productPath, 'utf8')))).toEqual(
      retriedExpected
    );
    const recovered = await closeAndReopen(page, electronApp, opened.productPath);
    expect(recovered.documentId).toBe(initial.documentId);
    expect(recovered.model.id).toBe(initial.model.id);
    expect(recovered.dirty).toBe(false);
    expect(scientificContent(recovered.model)).toEqual(retriedExpected);
    await checkpoint(
      'circular-save-retried',
      'Explicit native retry saves the preserved draft; a second workspace reopen confirms durable scientific content and identities'
    );
  });

  for (const change of changes) {
    test(change, async ({ page, electronApp }, info) => {
      test.setTimeout(120_000);
      const capture = createVisualCapture(info);
      const initial = await openFixture(page, info);
      await selectAcrossOrigin(page);
      const selected = await snapshot(page);
      const observed: Record<string, Snapshot> = { initial, selected };
      if (change === 'circular-deletion') {
        await captureState(
          page,
          info,
          capture,
          'circular-wrap-selected',
          'Circular ACGTTGCAAA, Wrap selection8,9,0,1 before mutation'
        );
        await page.keyboard.press('Delete');
        observed.deleted = await expectDeletion(page);
        await captureState(
          page,
          info,
          capture,
          'circular-delete-draft',
          'Wrap draft after Delete across the origin'
        );
        await page.keyboard.press('ControlOrMeta+z');
        await expect.poll(async () => (await snapshot(page)).sequence).toBe(originalBases);
        await selectAcrossOrigin(page);
        await page.keyboard.press('Backspace');
        observed.backspaced = await expectDeletion(page);
      } else if (change === 'circular-cut') {
        const restoreClipboard = await preserveDigestClipboard([copiedBases]);
        try {
          await page.keyboard.press('ControlOrMeta+x');
          await expect
            .poll(() => electronApp.evaluate(({ clipboard }) => clipboard.readText()))
            .toBe(copiedBases);
          await restoreClipboard.claimSyntheticText(copiedBases);
          observed.cut = await expectDeletion(page);
        } finally {
          await restoreClipboard();
        }
      } else if (change === 'circular-replacement') {
        await page.keyboard.type('GG');
        await expect.poll(async () => (await snapshot(page)).selection).toBeNull();
        await expect.poll(async () => (await snapshot(page)).sequence).toBe(replacedBases);
        observed.typed = await snapshot(page);
        await captureState(
          page,
          info,
          capture,
          'circular-replacement-typed',
          'Wrap draft after typing GG at the clockwise selection start'
        );
        const undoSteps = observed.typed.historyIndex - initial.historyIndex;
        expect(undoSteps).toBeGreaterThan(0);
        expect(undoSteps).toBeLessThanOrEqual(8);
        for (let step = 0; step < undoSteps; step++) await page.keyboard.press('ControlOrMeta+z');
        await expect.poll(async () => (await snapshot(page)).sequence).toBe(originalBases);
        await selectAcrossOrigin(page);
        const restoreClipboard = await preserveDigestClipboard(['GG']);
        try {
          await electronApp.evaluate(({ clipboard }) => clipboard.writeText('GG'));
          await restoreClipboard.claimSyntheticText('GG');
          await page.keyboard.press('ControlOrMeta+v');
          await expect.poll(async () => (await snapshot(page)).selection).toBeNull();
          await expect.poll(async () => (await snapshot(page)).sequence).toBe(replacedBases);
          observed.pasted = await snapshot(page);
        } finally {
          await restoreClipboard();
        }
      } else {
        await page.keyboard.press('Delete');
        observed.deleted = await expectDeletion(page);
        await page.keyboard.press('ControlOrMeta+z');
        await expect.poll(async () => (await snapshot(page)).sequence).toBe(originalBases);
        const undone = await snapshot(page);
        expect(undone.annotations).toEqual(initial.annotations);
        expect(undone.deletedRanges).toEqual([]);
        observed.undone = undone;
        await page.keyboard.press('ControlOrMeta+Shift+z');
        observed.redone = await expectDeletion(page);
        expect(observed.redone.sequence).toBe(observed.deleted.sequence);
        expect(observed.redone.annotations).toEqual(observed.deleted.annotations);
      }
      await page.mouse.move(20, 20);
      await info.attach(`${change}-document-state`, {
        body: Buffer.from(JSON.stringify(observed, null, 2)),
        contentType: 'application/json',
      });
      await capture(
        page,
        change,
        `Circular ACGTTGCAAA after ${change}; selected zero-based indices 8,9,0,1; light Wrap view`
      );
    });
  }
  test('circular-linear-map', async ({ page }, info) => {
    test.setTimeout(120_000);
    const capture = createVisualCapture(info);
    const initial = await openFixture(page, info);
    await page.locator('.sequence-map-topology-marker[data-marker="linear"]').click();
    await expectLinearMapLength(page, 10);
    await expect(page.getByTestId('sequence-viewer-1d')).toHaveCount(0);
    await selectAcrossOrigin(page);
    await captureState(
      page,
      info,
      capture,
      'circular-linear-map-selected',
      'Wrap editing owner with origin selection8,9,0,1 and the linear WebGL companion representation'
    );
    await page.keyboard.press('Delete');
    const deleted = await expectDeletion(page);
    await expectLinearMapLength(page, deleted.sequence.length);
    await undoTo(page, initial);
    await selectAcrossOrigin(page);
    await page.keyboard.press('Backspace');
    const backspaced = await expectDeletion(page);
    await expectLinearMapLength(page, backspaced.sequence.length);
    await info.attach('circular-linear-map-actions', {
      body: JSON.stringify({ deleted, backspaced }),
      contentType: 'application/json',
    });
    await captureState(
      page,
      info,
      capture,
      'circular-linear-map-draft',
      'Wrap-owned deleted draft displayed with the actual linear companion map; no legacy1D editing surface'
    );
  });
  test('circular-full-replacement', async ({ page, electronApp }, info) => {
    test.setTimeout(120_000);
    const capture = createVisualCapture(info);
    const initial = await openFixture(page, info);
    await selectAcrossOrigin(page, 8, 7);
    await captureState(
      page,
      info,
      capture,
      'circular-full-selected',
      'All10 original bases selected as wrapped8..7'
    );
    await page.keyboard.type('GG');
    await expect.poll(async () => (await snapshot(page)).selection).toBeNull();
    await expect.poll(async () => (await snapshot(page)).sequence).toBe('GG');
    expect((await snapshot(page)).annotations).toEqual([
      { name: 'selected-tail', start: 1, end: 2 },
    ]);
    await captureState(
      page,
      info,
      capture,
      'circular-full-typed',
      'Whole-molecule wrapped selection replaced by typed GG'
    );
    await undoTo(page, initial);
    await selectAcrossOrigin(page, 8, 7);
    const restoreClipboard = await preserveDigestClipboard(['GG']);
    try {
      await electronApp.evaluate(({ clipboard }) => clipboard.writeText('GG'));
      await restoreClipboard.claimSyntheticText('GG');
      await page.keyboard.press('ControlOrMeta+v');
      await expect.poll(async () => (await snapshot(page)).selection).toBeNull();
      await expect.poll(async () => (await snapshot(page)).sequence).toBe('GG');
      expect((await snapshot(page)).annotations).toEqual([]);
      await captureState(
        page,
        info,
        capture,
        'circular-full-pasted',
        'Whole-molecule wrapped selection replaced by system-clipboard GG'
      );
    } finally {
      await restoreClipboard();
    }
  });
  test('circular-earlier-deletion-replacement', async ({ page, electronApp }, info) => {
    test.setTimeout(120_000);
    const capture = createVisualCapture(info);
    await openFixture(page, info, {
      sequence: 'ACGTACGT',
      annotations: [{ name: 'previously-removed', start: 7, end: 7 }],
    });
    await page.keyboard.press('Home');
    for (let index = 0; index < 6; index++) await page.keyboard.press('ArrowRight');
    await expect.poll(async () => (await snapshot(page)).cursor).toBe(6);
    await page.keyboard.press('Delete');
    await expect.poll(async () => (await snapshot(page)).sequence).toBe('ACGTACT');
    const earlier = await snapshot(page);
    expect(earlier.rawSequence).toBe('ACGTACGT');
    expect(earlier.deletedRanges).toEqual([{ start: 6, end: 7 }]);
    expect(earlier.annotations).toEqual([]);
    await captureState(
      page,
      info,
      capture,
      'circular-earlier-deletion',
      'Earlier soft deletion of index6 and its annotation from ACGTACGT'
    );
    await selectAcrossOrigin(page, 7, 1);
    await page.keyboard.type('N');
    await expect.poll(async () => (await snapshot(page)).selection).toBeNull();
    await expect.poll(async () => (await snapshot(page)).sequence).toBe('GTACN');
    expect((await snapshot(page)).annotations).toEqual([]);
    expect((await snapshot(page)).substitutedRanges).toEqual([{ start: 7, end: 8, original: 'T' }]);
    await captureState(
      page,
      info,
      capture,
      'circular-earlier-typed',
      'Wrapped7..1 typed N after the earlier deletion; annotation provenance retained'
    );
    await undoTo(page, earlier);
    await selectAcrossOrigin(page, 7, 1);
    const restoreClipboard = await preserveDigestClipboard(['NN']);
    try {
      await electronApp.evaluate(({ clipboard }) => clipboard.writeText('NN'));
      await restoreClipboard.claimSyntheticText('NN');
      await page.keyboard.press('ControlOrMeta+v');
      await expect.poll(async () => (await snapshot(page)).selection).toBeNull();
      await expect.poll(async () => (await snapshot(page)).sequence).toBe('GTACNN');
      expect((await snapshot(page)).annotations).toEqual([]);
      await captureState(
        page,
        info,
        capture,
        'circular-earlier-pasted',
        'Wrapped7..1 pasted NN after an earlier soft deletion'
      );
    } finally {
      await restoreClipboard();
    }
  });
  test('circular-primer-history', async ({ page, electronApp }, info) => {
    test.setTimeout(120_000);
    const capture = createVisualCapture(info);
    const restoreClipboard = await preserveDigestClipboard([primerSourceBases]);
    try {
      const primerId = await openBoundPrimerSource(page);
      await page.keyboard.press('ControlOrMeta+a');
      await page.keyboard.press('ControlOrMeta+c');
      await expect
        .poll(() => electronApp.evaluate(({ clipboard }) => clipboard.readText()))
        .toBe(primerSourceBases);
      await restoreClipboard.claimSyntheticText(primerSourceBases);
      const readRichClipboard = () =>
        page.evaluate(() => {
          const bridge: unknown = Reflect.get(window, '__test');
          if (typeof bridge !== 'object' || bridge === null)
            throw new Error('Rich clipboard inspection is unavailable');
          const read: unknown = Reflect.get(bridge, 'getRichSequenceClipboard');
          if (typeof read !== 'function') throw new Error('Rich clipboard reader is unavailable');
          return Reflect.apply(read, bridge, []);
        });
      const copiedPayload = await readRichClipboard();
      const copied = z
        .object({
          sequence: z.string(),
          annotations: z.array(z.object({ name: z.string(), start: z.number(), end: z.number() })),
          primerBindings: z.array(bindingSchema),
        })
        .parse(copiedPayload);
      expect(copied.sequence).toBe(primerSourceBases);
      expect(copied.annotations).toEqual([{ name: 'pasted-feature', start: 0, end: 20 }]);
      expect(copied.primerBindings).toEqual([{ primerId, start: 0, end: 20, strand: 1 }]);
      const cleanSource = await ownerSnapshot(page);
      expect(cleanSource.dirty).toBe(false);
      await clickEditModeAction(page, 'discard');
      await expect(page.getByTestId('edit-mode-bar')).not.toBeVisible();
      expect(await ownerSnapshot(page)).toEqual(cleanSource);
      expect(await readRichClipboard()).toEqual(copiedPayload);
      expect(await electronApp.evaluate(({ clipboard }) => clipboard.readText())).toBe(
        primerSourceBases
      );
      await openFixture(page, info);
      await page.keyboard.press('Home');
      await expect.poll(async () => (await snapshot(page)).cursor).toBe(0);
      for (let index = 0; index < 5; index++) {
        await page.keyboard.press('ArrowRight');
        await expect.poll(async () => (await snapshot(page)).cursor).toBe(index + 1);
      }
      await expect.poll(async () => (await snapshot(page)).cursor).toBe(5);
      await page.keyboard.press('ControlOrMeta+v');
      await expect.poll(async () => (await snapshot(page)).sequence).toBe(pastedPrimerBases);
      const pasted = await snapshot(page);
      expect(pasted.pendingPrimerBindings).toEqual([{ primerId, start: 5, end: 25, strand: 1 }]);
      expect(pasted.projectedPrimerBindings).toEqual([{ primerId, start: 5, end: 25, strand: 1 }]);
      expect(pasted.insertedRanges).toEqual([{ start: 5, end: 25 }]);
      expect(pasted.annotations).toEqual(
        expect.arrayContaining([{ name: 'pasted-feature', start: 6, end: 25 }])
      );
      await captureState(
        page,
        info,
        capture,
        'circular-primer-pasted',
        'Native rich paste stages20bases, their annotation, and primer binding[5,25)'
      );
      await selectAcrossOrigin(page, 28, 1);
      await page.keyboard.press('Delete');
      await expect.poll(async () => (await snapshot(page)).selection).toBeNull();
      await expect.poll(async () => (await snapshot(page)).sequence).toBe(deletedPrimerBases);
      const deleted = await snapshot(page);
      expect(deleted.projectedPrimerBindings).toEqual([{ primerId, start: 3, end: 23, strand: 1 }]);
      expect(deleted.pendingPrimerBindings).toEqual([{ primerId, start: 5, end: 25, strand: 1 }]);
      expect(deleted.annotations).toEqual(
        expect.arrayContaining([
          { name: 'survivor', start: 1, end: 24 },
          { name: 'pasted-feature', start: 4, end: 23 },
        ])
      );
      expect(deleted.annotations).toHaveLength(2);
      expect(deleted.deletedRanges).toEqual([
        { start: 0, end: 2 },
        { start: 28, end: 30 },
      ]);
      expect(deleted.insertedRanges).toEqual([{ start: 5, end: 25 }]);
      await captureState(
        page,
        info,
        capture,
        'circular-primer-deleted',
        'Wrapped28..1 deletion preserves the interior rich-pasted primer and annotation'
      );
      await page.keyboard.press('ControlOrMeta+z');
      await expect.poll(async () => (await snapshot(page)).sequence).toBe(pastedPrimerBases);
      const undone = await snapshot(page);
      expect(undone.annotations).toEqual(pasted.annotations);
      expect(undone.insertedRanges).toEqual([{ start: 5, end: 25 }]);
      expect(undone.deletedRanges).toEqual([]);
      expect(undone.substitutedRanges).toEqual([]);
      expect(undone.pendingPrimerBindings).toEqual([{ primerId, start: 5, end: 25, strand: 1 }]);
      expect(undone.projectedPrimerBindings).toEqual([{ primerId, start: 5, end: 25, strand: 1 }]);
      await captureState(
        page,
        info,
        capture,
        'circular-primer-undone',
        'Undo restores the exact pasted bases, annotations, mutation marks, and primer binding[5,25)'
      );
      await page.keyboard.press('ControlOrMeta+Shift+z');
      await expect.poll(async () => (await snapshot(page)).sequence).toBe(deleted.sequence);
      const redone = await snapshot(page);
      expect(redone.annotations).toEqual(deleted.annotations);
      expect(redone.insertedRanges).toEqual(deleted.insertedRanges);
      expect(redone.deletedRanges).toEqual(deleted.deletedRanges);
      expect(redone.substitutedRanges).toEqual(deleted.substitutedRanges);
      expect(redone.pendingPrimerBindings).toEqual([{ primerId, start: 5, end: 25, strand: 1 }]);
      expect(redone.projectedPrimerBindings).toEqual([{ primerId, start: 3, end: 23, strand: 1 }]);
      await captureState(
        page,
        info,
        capture,
        'circular-primer-redone',
        'Redo restores the circular deletion and surviving clean primer binding[3,23)'
      );
    } finally {
      await restoreClipboard();
    }
  });
  test('circular-interior-deleted-feature', async ({ page, electronApp }, info) => {
    test.setTimeout(120_000);
    const capture = createVisualCapture(info);
    await openFixture(page, info, {
      sequence: 'ACGTACGT',
      annotations: [{ name: 'deleted-interior', start: 3, end: 6 }],
    });
    await page.keyboard.press('Home');
    for (let index = 0; index < 2; index++) await page.keyboard.press('ArrowRight');
    for (let index = 0; index < 3; index++) await page.keyboard.press('Shift+ArrowRight');
    await expect
      .poll(async () => (await snapshot(page)).selection)
      .toMatchObject({ start: 2, end: 5 });
    expect((await snapshot(page)).selection?.wraps).not.toBe(true);
    await page.keyboard.press('Delete');
    await expect.poll(async () => (await snapshot(page)).sequence).toBe('ACGT');
    expect((await snapshot(page)).annotations).toEqual([]);
    await captureState(
      page,
      info,
      capture,
      'circular-interior-deleted',
      'Feature 3..6 wholly soft-deleted before insertion at its interior'
    );
    await page.keyboard.press('Home');
    for (let index = 0; index < 4; index++) await page.keyboard.press('ArrowRight');
    await expect.poll(async () => (await snapshot(page)).cursor).toBe(4);
    const restoreClipboard = await preserveDigestClipboard(['NN']);
    try {
      await electronApp.evaluate(({ clipboard }) => clipboard.writeText('NN'));
      await restoreClipboard.claimSyntheticText('NN');
      await page.keyboard.press('ControlOrMeta+v');
      await expect.poll(async () => (await snapshot(page)).rawSequence).toBe('ACGTNNACGT');
      const pasted = await snapshot(page);
      expect(pasted.sequence).toBe('ACNNGT');
      expect(pasted.annotations).toEqual([]);
      expect(pasted.rawAnnotations).toEqual([
        {
          name: 'deleted-interior',
          start: 3,
          end: 8,
          segments: [
            { start: 3, end: 4 },
            { start: 7, end: 8 },
          ],
        },
      ]);
      await captureState(
        page,
        info,
        capture,
        'circular-interior-pasted',
        'Native interior paste retains NN without resurrecting the deleted feature'
      );
      await page.keyboard.press('Home');
      for (let index = 0; index < 2; index++) await page.keyboard.press('ArrowRight');
      await expect.poll(async () => (await snapshot(page)).cursor).toBe(2);
      await page.keyboard.type('GT');
      await page.keyboard.press('Home');
      for (let index = 0; index < 6; index++) await page.keyboard.press('ArrowRight');
      await expect.poll(async () => (await snapshot(page)).cursor).toBe(6);
      await page.keyboard.type('AC');
      const restored = await snapshot(page);
      expect(restored.sequence).toBe('ACGTNNACGT');
      expect(restored.annotations).toEqual([
        {
          name: 'deleted-interior',
          start: 3,
          end: 8,
          segments: [
            { start: 3, end: 4 },
            { start: 7, end: 8 },
          ],
        },
      ]);
      expect(restored.deletedRanges).toEqual([]);
      expect(restored.insertedRanges).toEqual([{ start: 4, end: 6 }]);
      const steps = restored.historyIndex - pasted.historyIndex;
      expect(steps).toBe(4);
      await undoTo(page, pasted);
      for (let step = 0; step < steps; step++) await page.keyboard.press('ControlOrMeta+Shift+z');
      await expect.poll(async () => (await snapshot(page)).sequence).toBe(restored.sequence);
      expect((await snapshot(page)).annotations).toEqual(restored.annotations);
      expect((await snapshot(page)).deletedRanges).toEqual(restored.deletedRanges);
      expect((await snapshot(page)).insertedRanges).toEqual(restored.insertedRanges);
      await captureState(
        page,
        info,
        capture,
        'circular-interior-restored',
        'Original bases restored, undone, and redone; feature segments exclude inserted NN'
      );
    } finally {
      await restoreClipboard();
    }
  });
});
