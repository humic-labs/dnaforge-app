// @electron-lane linux
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Page, TestInfo } from '@playwright/test';
import { cdsToProteinSpliced, parseGenBankFull, serializeGenBank } from '@waypoint/sequence-utils';
import {
  parseSequencePackageDocument,
  sequencePackagePaths,
} from '../../apps/desktop/src/db/sequence-package';
import {
  closeAndReopen,
  importManagedFixture,
  ownerSnapshot,
  scientificContent,
} from './helpers/managed-document-persistence';
import { expect, test } from './electron-fixtures';
import { wrapNucleotidePoints } from '../helpers/wrap-viewer';
import { preserveDigestClipboard } from './helpers/digest-clipboard-custody';
import { jsonAttachment, pngAttachment } from '../helpers/test-attachments';

const persistenceFixture = [
  'LOCUS       JOINED_INSERTION         12 bp    DNA     linear SYN 01-JAN-2026',
  'DEFINITION  Joined segment insertion boundary.',
  'FEATURES             Location/Qualifiers',
  '     CDS             join(3..5,10..12)',
  '                     /label="forward-joined"',
  '                     /dnaforge_ann_id="38390002-0000-4000-8000-000000000002"',
  '                     /codon_start=1',
  '                     /transl_table=11',
  '                     /note="retained first"',
  '                     /note="retained second"',
  '     CDS             complement(join(3..5,10..12))',
  '                     /label="reverse-joined"',
  '                     /dnaforge_ann_id="38390003-0000-4000-8000-000000000003"',
  '                     /codon_start=1',
  '                     /transl_table=11',
  'ORIGIN',
  '        1 AAATGCCCCAAA',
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
  });
  mkdirSync(info.outputDir, { recursive: true });
  writeFileSync(info.outputPath('joined-insertion-import.gb'), persistenceFixture);
  const opened = await importManagedFixture(page, {
    content: persistenceFixture,
    workspaceName: 'Joined insertion acceptance',
    relativePath: 'joined-insertion.gb',
  });
  await expect
    .poll(async () => (await ownerSnapshot(page)).model.sequence.toUpperCase())
    .toBe('AAATGCCCCAAA');
  return opened;
}

const insertionCases = [
  {
    name: 'before first segment',
    gap: 2,
    sequence: 'AAGGATGCCCCAAA',
    start: 5,
    end: 14,
    segments: [
      { start: 5, end: 7 },
      { start: 12, end: 14 },
    ],
  },
  {
    name: 'before second segment',
    gap: 9,
    sequence: 'AAATGCCCCGGAAA',
    start: 3,
    end: 14,
    segments: [
      { start: 3, end: 5 },
      { start: 12, end: 14 },
    ],
  },
  {
    name: 'after last segment',
    gap: 12,
    sequence: 'AAATGCCCCAAAGG',
    start: 3,
    end: 12,
    segments: [
      { start: 3, end: 5 },
      { start: 10, end: 12 },
    ],
  },
];

function readPhysicalProduct(productPath: string) {
  const { metaPath } = sequencePackagePaths(dirname(productPath));
  return {
    product: readFileSync(productPath, 'utf8'),
    productMtimeNs: statSync(productPath, { bigint: true }).mtimeNs.toString(),
    marker: readFileSync(metaPath, 'utf8'),
    markerMtimeNs: statSync(metaPath, { bigint: true }).mtimeNs.toString(),
  };
}

const originInsertions = [
  {
    title:
      'native circular-origin gap insertion preserves coding membership through Save and reopen',
    fixture: 'circular-origin',
    templateName: 'circular origin template',
    workspaceName: 'Circular origin membership acceptance',
    idPrefix: '33680031',
    gap: 7,
    expectedSequence: 'AAACCCGGCCCCATG',
    expectedStart: 13,
    expectedProteins: ['MK', 'FH'],
  },
  {
    title:
      'native circular-origin high-arc insertion updates coding membership through Save and reopen',
    fixture: 'circular-high-arc',
    templateName: 'circular high arc template',
    workspaceName: 'Circular high arc membership acceptance',
    idPrefix: '33680033',
    gap: 11,
    expectedSequence: 'AAACCCCCCAGGCTG',
    expectedStart: 10,
    expectedProteins: ['RLK', 'FQP'],
  },
];

for (const insertion of originInsertions) {
  test(
    insertion.title,
    async ({ noWorkspacePage: page, noWorkspaceElectronApp: electronApp }, info) => {
      await page.evaluate(() => {
        Reflect.set(window, '__canvasDrawnRowDiagnostics', true);
      });
      const directions: Array<1 | -1> = [1, -1];
      const content = serializeGenBank(
        {
          id: `${insertion.fixture}-template`,
          name: insertion.templateName,
          sequence: 'AAACCCCCCATG',
          length: 12,
          circular: true,
          annotations: directions.map((direction) => ({
            name: direction === 1 ? 'forward origin CDS' : 'reverse origin CDS',
            type: 'CDS',
            direction,
            start: 10,
            end: 3,
            segments: [
              { start: 10, end: 12 },
              { start: 1, end: 3 },
            ],
            qualifiers: {
              dnaforge_ann_id: [
                direction === 1
                  ? `${insertion.idPrefix}-0000-4000-8000-000000000003`
                  : `${insertion.idPrefix}-0000-4000-8000-000000000004`,
              ],
              note: ['retained circular template provenance'],
              transl_table: ['11'],
              codon_start: ['1'],
            },
          })),
        },
        { date: new Date('2026-01-01T00:00:00Z') }
      );
      const opened = await importManagedFixture(page, {
        content,
        workspaceName: insertion.workspaceName,
        relativePath: `${insertion.fixture}-template.gb`,
      });

      const originalPhysical = readPhysicalProduct(opened.productPath);
      const initial = await ownerSnapshot(page);
      const original = scientificContent(parseGenBankFull(originalPhysical.product));
      expect(scientificContent(initial.model)).toEqual(original);
      expect(original.circular).toBe(true);
      expect(original.annotations.map(({ start, end }) => ({ start, end }))).toEqual([
        { start: 10, end: 3 },
        { start: 10, end: 3 },
      ]);
      const expected = {
        ...original,
        sequence: insertion.expectedSequence,
        length: 15,
        annotations: original.annotations.map((annotation) => ({
          ...annotation,
          start: insertion.expectedStart,
          end: 3,
          segments: [
            { start: insertion.expectedStart, end: 15 },
            { start: 1, end: 3 },
          ],
        })),
      };
      if (insertion.fixture === 'circular-high-arc') {
        expect(expected.annotations.map(({ start, end }) => ({ start, end }))).toEqual(
          original.annotations.map(({ start, end }) => ({ start, end }))
        );
      }
      await page.getByTestId('sequence-edit-button').click();
      await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
      const [point] = await wrapNucleotidePoints(page, [insertion.gap]);
      if (!point) throw new Error('Circular template insertion gap is not painted');
      await page.getByTestId('sequence-canvas-interactive').click({ position: point });
      await page.keyboard.type('GGC');
      await expect
        .poll(async () => scientificContent((await ownerSnapshot(page)).model))
        .toEqual(expected);
      const edited = await ownerSnapshot(page);
      expect(edited.dirty).toBe(true);
      expect(
        edited.model.annotations.map((annotation) =>
          cdsToProteinSpliced(annotation, edited.model.sequence, {
            sequenceLength: edited.model.length,
          })
        )
      ).toEqual(insertion.expectedProteins);
      for (let index = 0; index < 3; index++) await page.keyboard.press('ControlOrMeta+z');
      await expect
        .poll(async () => scientificContent((await ownerSnapshot(page)).model))
        .toEqual(original);
      for (let index = 0; index < 3; index++) await page.keyboard.press('ControlOrMeta+Shift+z');
      await expect
        .poll(async () => scientificContent((await ownerSnapshot(page)).model))
        .toEqual(expected);
      const draftBeforeSave = await ownerSnapshot(page);
      await info.attach(
        `${insertion.fixture}-before-save`,
        jsonAttachment({ original, expected, originalPhysical, draftBeforeSave })
      );
      await page.getByTestId('edit-mode-save-btn').click();
      await expect(page.getByTestId('edit-mode-bar')).not.toBeVisible();
      await expect.poll(async () => (await ownerSnapshot(page)).dirty).toBe(false);
      const saved = await ownerSnapshot(page);
      expect(saved.documentId).toBe(initial.documentId);
      expect(scientificContent(saved.model)).toEqual(expected);
      const savedPhysical = readPhysicalProduct(opened.productPath);
      expect(savedPhysical.product).not.toBe(originalPhysical.product);
      expect(savedPhysical.marker).not.toBe(originalPhysical.marker);
      expect(savedPhysical.productMtimeNs).not.toBe(originalPhysical.productMtimeNs);
      expect(savedPhysical.markerMtimeNs).not.toBe(originalPhysical.markerMtimeNs);
      const persisted = parseGenBankFull(savedPhysical.product);
      expect(scientificContent(persisted)).toEqual(expected);
      expect(
        persisted.annotations.map((annotation) =>
          cdsToProteinSpliced(annotation, persisted.sequence, { sequenceLength: persisted.length })
        )
      ).toEqual(insertion.expectedProteins);
      const savedPackage = parseSequencePackageDocument(savedPhysical.marker);
      const originalPackage = parseSequencePackageDocument(originalPhysical.marker);
      expect(savedPackage.id).toBe(originalPackage.id);
      expect(savedPackage.product.file).toBe(originalPackage.product.file);
      expect(savedPackage.product.topology).toBe('circular');
      expect(savedPackage.product.sequenceChecksum).toBe(
        `sha256:${createHash('sha256').update(expected.sequence).digest('hex')}`
      );
      expect(savedPackage.product.genBankChecksum).toBe(
        `sha256:${createHash('sha256').update(savedPhysical.product).digest('hex')}`
      );
      await info.attach(
        `${insertion.fixture}-after-save`,
        jsonAttachment({ saved, savedPhysical, savedPackage, persisted })
      );
      const reopened = await closeAndReopen(page, electronApp, opened.productPath);
      expect(reopened.documentId).toBe(initial.documentId);
      expect(reopened.dirty).toBe(false);
      expect(scientificContent(reopened.model)).toEqual(expected);
      const reopenedPhysical = readPhysicalProduct(opened.productPath);
      expect(reopenedPhysical).toEqual(savedPhysical);
      await info.attach(
        `${insertion.fixture}-membership-save-and-reopen`,
        jsonAttachment({
          original,
          expected,
          edited,
          draftBeforeSave,
          saved,
          reopened,
          originalPhysical,
          savedPhysical,
          reopenedPhysical,
          savedPackage,
        })
      );
    }
  );
}

for (const insertion of insertionCases) {
  for (const method of ['typing', 'paste'] as const) {
    test(`joined insertion ${method} ${insertion.name} preserves native save, retry and reopened coding membership`, async ({
      page,
      electronApp,
    }, info) => {
      test.setTimeout(120_000);
      const opened = await openPersistenceFixture(page, info);
      const paths = sequencePackagePaths(dirname(opened.productPath));
      const originalBytes = readFileSync(opened.productPath, 'utf8');
      const originalMarker = readFileSync(paths.metaPath, 'utf8');
      const initial = await ownerSnapshot(page);
      const original = scientificContent(parseGenBankFull(originalBytes));
      expect(scientificContent(initial.model)).toEqual(original);
      expect(original.annotations).toHaveLength(2);
      expect(
        original.annotations.map(({ direction, segments }) => ({ direction, segments }))
      ).toEqual([
        {
          direction: 1,
          segments: [
            { start: 3, end: 5 },
            { start: 10, end: 12 },
          ],
        },
        {
          direction: -1,
          segments: [
            { start: 3, end: 5 },
            { start: 10, end: 12 },
          ],
        },
      ]);
      expect(
        original.annotations.map((annotation) => annotation.qualifiers.dnaforge_ann_id)
      ).toEqual([
        ['38390002-0000-4000-8000-000000000002'],
        ['38390003-0000-4000-8000-000000000003'],
      ]);
      const expected = {
        ...original,
        sequence: insertion.sequence,
        length: 14,
        annotations: original.annotations.map((annotation) => ({
          ...annotation,
          start: insertion.start,
          end: insertion.end,
          segments: insertion.segments,
        })),
      };
      const checkpoint = async (name: string) => {
        await info.attach(`${name}-owner`, jsonAttachment(await ownerSnapshot(page)));
        await info.attach(`${name}-image`, pngAttachment(await page.screenshot()));
      };
      await info.attach('original-product', { body: originalBytes, contentType: 'text/plain' });
      await page.getByTestId('sequence-edit-button').click();
      await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
      await expect(page.getByTestId('sequence-wrap-mode')).toHaveText('Wrap');
      const [point] = await wrapNucleotidePoints(page, [Math.min(insertion.gap + 1, 12)]);
      if (!point) throw new Error('Insertion boundary is not painted');
      await info.attach(
        'insertion-pointer',
        jsonAttachment({
          point,
          canvas: await page.getByTestId('sequence-canvas-interactive').boundingBox(),
        })
      );
      await page.getByTestId('sequence-canvas-interactive').click({ position: point });
      const cursor = () =>
        page.evaluate(() => {
          function record(value: unknown): value is Record<string, unknown> {
            return typeof value === 'object' && value !== null;
          }
          const bridge: unknown = Reflect.get(window, '__test');
          if (!record(bridge)) throw new Error('Missing sequence bridge');
          const getStore: unknown = Reflect.get(bridge, 'getSequenceStore');
          const getLoaded: unknown = Reflect.get(bridge, 'getLoadedSequences');
          if (typeof getStore !== 'function' || typeof getLoaded !== 'function')
            throw new Error('Missing sequence inspection');
          const store: unknown = Reflect.apply(getStore, bridge, []);
          const loaded: unknown = Reflect.apply(getLoaded, bridge, []);
          if (
            !record(store) ||
            !record(store.drafts) ||
            !record(loaded) ||
            typeof loaded.activeDocumentId !== 'string'
          )
            throw new Error('Missing active draft');
          const draft = store.drafts[loaded.activeDocumentId];
          if (!record(draft) || typeof draft.cursor !== 'number')
            throw new Error('Missing draft cursor');
          return draft.cursor;
        });
      await expect.poll(cursor).toBe(Math.min(insertion.gap, 11));
      if (insertion.gap === 12) await page.keyboard.press('ArrowRight');
      await expect.poll(cursor).toBe(insertion.gap);
      await checkpoint('before-insertion');
      if (method === 'typing') await page.keyboard.type('GG');
      else {
        const restore = await preserveDigestClipboard(['GG']);
        try {
          await electronApp.evaluate(({ clipboard }) => clipboard.writeText('GG'));
          await restore.claimSyntheticText('GG');
          await page.keyboard.press('ControlOrMeta+v');
          await expect
            .poll(async () => (await ownerSnapshot(page)).model.sequence)
            .toBe(expected.sequence);
        } finally {
          await restore();
        }
      }
      await expect
        .poll(async () => scientificContent((await ownerSnapshot(page)).model))
        .toEqual(expected);
      const edited = await ownerSnapshot(page);
      expect(
        edited.model.annotations.map((annotation) =>
          cdsToProteinSpliced(annotation, edited.model.sequence)
        )
      ).toEqual(['MK', 'FH']);
      await checkpoint('inserted');
      const undoCount = method === 'typing' ? 2 : 1;
      for (let index = 0; index < undoCount; index++) await page.keyboard.press('ControlOrMeta+z');
      await expect
        .poll(async () => scientificContent((await ownerSnapshot(page)).model))
        .toEqual(original);
      for (let index = 0; index < undoCount; index++)
        await page.keyboard.press('ControlOrMeta+Shift+z');
      await expect
        .poll(async () => scientificContent((await ownerSnapshot(page)).model))
        .toEqual(expected);
      const draftBeforeFailure = await ownerSnapshot(page);
      mkdirSync(paths.contentsDir, { recursive: true });
      const contentsMode = statSync(paths.contentsDir).mode;
      const failureToast = page.getByText(/Couldn't save .*Your changes are still open/);
      const save = async () => {
        await page.getByTestId('edit-mode-bar').hover({ position: { x: 8, y: 8 } });
        await page.getByTestId('edit-mode-save-btn').click();
      };
      chmodSync(paths.contentsDir, 0o500);
      try {
        await save();
        await expect(failureToast).toBeVisible();
        await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
        expect(await ownerSnapshot(page)).toEqual(draftBeforeFailure);
        expect(draftBeforeFailure.dirty).toBe(true);
        expect(readFileSync(opened.productPath, 'utf8')).toBe(originalBytes);
        expect(readFileSync(paths.metaPath, 'utf8')).toBe(originalMarker);
        await checkpoint('failed-save');
      } finally {
        chmodSync(paths.contentsDir, contentsMode);
      }
      expect(statSync(paths.contentsDir).mode).toBe(contentsMode);
      await save();
      await expect.poll(async () => (await ownerSnapshot(page)).dirty).toBe(false);
      await expect(page.getByTestId('edit-mode-bar')).not.toBeVisible();
      await expect(failureToast).not.toBeVisible();
      expect(scientificContent(parseGenBankFull(readFileSync(opened.productPath, 'utf8')))).toEqual(
        expected
      );
      await checkpoint('saved');
      const reopened = await closeAndReopen(page, electronApp, opened.productPath);
      expect(reopened.documentId).toBe(initial.documentId);
      expect(reopened.model.id).toBe(initial.model.id);
      expect(reopened.dirty).toBe(false);
      expect(scientificContent(reopened.model)).toEqual(expected);
      const exportedPath = info.outputPath('reopened-serializer-export.gb');
      writeFileSync(
        exportedPath,
        serializeGenBank(reopened.model, { date: new Date('2026-01-01T00:00:00Z') })
      );
      expect(scientificContent(parseGenBankFull(readFileSync(exportedPath, 'utf8')))).toEqual(
        expected
      );
      expect(
        reopened.model.annotations.map((annotation) =>
          cdsToProteinSpliced(annotation, reopened.model.sequence)
        )
      ).toEqual(['MK', 'FH']);
      await info.attach('reopened-serializer-export', {
        path: exportedPath,
        contentType: 'text/plain',
      });
      await checkpoint('reopened');
    });
  }
}

test('native scalar circular CDS insertion preserves coding material through Save and reopen', async ({
  noWorkspacePage: page,
  noWorkspaceElectronApp: electronApp,
}, info) => {
  await page.evaluate(() => {
    Reflect.set(window, '__canvasDrawnRowDiagnostics', true);
  });
  const directions: Array<1 | -1> = [1, -1];
  const content = serializeGenBank(
    {
      id: 'scalar-circular-template',
      name: 'scalar circular template',
      sequence: 'CCATGAAACCCC',
      length: 12,
      circular: true,
      annotations: directions.map((direction) => ({
        name: direction === 1 ? 'forward scalar CDS' : 'reverse scalar CDS',
        type: 'CDS',
        direction,
        start: 3,
        end: 8,
        qualifiers: {
          dnaforge_ann_id: [
            direction === 1
              ? '33680036-0000-4000-8000-000000000003'
              : '33680036-0000-4000-8000-000000000004',
          ],
          note: ['retained scalar template provenance'],
          transl_table: ['11'],
          codon_start: ['1'],
        },
      })),
    },
    { date: new Date('2026-01-01T00:00:00Z') }
  );
  const opened = await importManagedFixture(page, {
    content,
    workspaceName: 'Scalar circular membership acceptance',
    relativePath: 'scalar-circular-template.gb',
  });

  const originalPhysical = readPhysicalProduct(opened.productPath);
  const initial = await ownerSnapshot(page);
  const original = scientificContent(parseGenBankFull(originalPhysical.product));
  expect(scientificContent(initial.model)).toEqual(original);
  expect(original.circular).toBe(true);
  expect(original.annotations.map(({ start, end }) => ({ start, end }))).toEqual([
    { start: 3, end: 8 },
    { start: 3, end: 8 },
  ]);
  const expected = {
    ...original,
    sequence: 'CCATGGGCAAACCCC',
    length: 15,
    annotations: original.annotations.map((annotation) => ({
      ...annotation,
      start: 3,
      end: 11,
    })),
  };
  expect(initial.model.annotations.every((annotation) => annotation.segments === undefined)).toBe(
    true
  );
  expect(
    initial.model.annotations.map((annotation) => annotation.qualifiers.dnaforge_ann_id)
  ).toEqual([['33680036-0000-4000-8000-000000000003'], ['33680036-0000-4000-8000-000000000004']]);
  expect(original.sequence.slice(2, 8)).toBe('ATGAAA');
  expect(
    initial.model.annotations.map((annotation) =>
      cdsToProteinSpliced(annotation, initial.model.sequence, {
        sequenceLength: initial.model.length,
      })
    )
  ).toEqual(['MK', 'FH']);
  expect(expected.annotations.map(({ start, end }) => ({ start, end }))).toEqual([
    { start: 3, end: 11 },
    { start: 3, end: 11 },
  ]);
  await page.getByTestId('sequence-edit-button').click();
  await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
  const [point] = await wrapNucleotidePoints(page, [6]);
  if (!point) throw new Error('Circular template insertion gap is not painted');
  await page.getByTestId('sequence-canvas-interactive').click({ position: point });
  await page.keyboard.type('GGC');
  await expect
    .poll(async () => scientificContent((await ownerSnapshot(page)).model))
    .toEqual(expected);
  const edited = await ownerSnapshot(page);
  expect(edited.dirty).toBe(true);
  expect(edited.model.sequence.slice(2, 11)).toBe('ATGGGCAAA');
  expect(edited.model.annotations.every((annotation) => annotation.segments === undefined)).toBe(
    true
  );
  expect(
    edited.model.annotations.map((annotation) => annotation.qualifiers._locationString)
  ).toEqual([undefined, undefined]);
  expect(
    edited.model.annotations.map((annotation) =>
      cdsToProteinSpliced(annotation, edited.model.sequence, {
        sequenceLength: edited.model.length,
      })
    )
  ).toEqual(['MGK', 'FAH']);
  for (let index = 0; index < 3; index++) await page.keyboard.press('ControlOrMeta+z');
  await expect
    .poll(async () => scientificContent((await ownerSnapshot(page)).model))
    .toEqual(original);
  for (let index = 0; index < 3; index++) await page.keyboard.press('ControlOrMeta+Shift+z');
  await expect
    .poll(async () => scientificContent((await ownerSnapshot(page)).model))
    .toEqual(expected);
  const draftBeforeSave = await ownerSnapshot(page);
  await info.attach(
    'scalar-circular-before-save',
    jsonAttachment({ initial, original, expected, originalPhysical, draftBeforeSave })
  );
  await page.getByTestId('edit-mode-save-btn').click();
  await expect(page.getByTestId('edit-mode-bar')).not.toBeVisible();
  await expect.poll(async () => (await ownerSnapshot(page)).dirty).toBe(false);
  const saved = await ownerSnapshot(page);
  expect(saved.documentId).toBe(initial.documentId);
  expect(scientificContent(saved.model)).toEqual(expected);
  expect(saved.model.annotations.every((annotation) => annotation.segments === undefined)).toBe(
    true
  );
  const savedPhysical = readPhysicalProduct(opened.productPath);
  expect(savedPhysical.product).not.toBe(originalPhysical.product);
  expect(savedPhysical.marker).not.toBe(originalPhysical.marker);
  expect(savedPhysical.productMtimeNs).not.toBe(originalPhysical.productMtimeNs);
  expect(savedPhysical.markerMtimeNs).not.toBe(originalPhysical.markerMtimeNs);
  const persisted = parseGenBankFull(savedPhysical.product);
  expect(scientificContent(persisted)).toEqual(expected);
  expect(persisted.annotations.every((annotation) => annotation.segments === undefined)).toBe(true);
  expect(savedPhysical.product).not.toContain('join(');
  expect(
    persisted.annotations.map((annotation) =>
      cdsToProteinSpliced(annotation, persisted.sequence, { sequenceLength: persisted.length })
    )
  ).toEqual(['MGK', 'FAH']);
  const savedPackage = parseSequencePackageDocument(savedPhysical.marker);
  const originalPackage = parseSequencePackageDocument(originalPhysical.marker);
  expect(savedPackage.id).toBe(originalPackage.id);
  expect(savedPackage.product.file).toBe(originalPackage.product.file);
  expect(savedPackage.product.topology).toBe('circular');
  expect(savedPackage.product.sequenceChecksum).toBe(
    `sha256:${createHash('sha256').update(expected.sequence).digest('hex')}`
  );
  expect(savedPackage.product.genBankChecksum).toBe(
    `sha256:${createHash('sha256').update(savedPhysical.product).digest('hex')}`
  );
  await info.attach(
    'scalar-circular-after-save',
    jsonAttachment({ saved, savedPhysical, savedPackage, persisted })
  );
  const reopened = await closeAndReopen(page, electronApp, opened.productPath);
  expect(reopened.documentId).toBe(initial.documentId);
  expect(reopened.dirty).toBe(false);
  expect(scientificContent(reopened.model)).toEqual(expected);
  expect(reopened.model.annotations.every((annotation) => annotation.segments === undefined)).toBe(
    true
  );
  const reopenedPhysical = readPhysicalProduct(opened.productPath);
  expect(reopenedPhysical).toEqual(savedPhysical);
  await info.attach(
    'scalar-circular-membership-save-and-reopen',
    jsonAttachment({
      original,
      expected,
      edited,
      draftBeforeSave,
      saved,
      reopened,
      originalPhysical,
      savedPhysical,
      reopenedPhysical,
      savedPackage,
    })
  );
});
