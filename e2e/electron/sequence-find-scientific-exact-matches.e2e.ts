// @electron-lane linux
import { writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { Page } from '@playwright/test';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { test as base, expect, fileTreeItemByName } from './electron-fixtures';
import {
  expectedCircularSearches,
  scientificBases,
  scientificGenBank,
  type ExpectedScientificHit,
} from './fixtures/sequence-find-exact-expectations';
import { sequenceFixtureCatalogPath } from './helpers/workspace-file-tree-readiness';

const test = base.extend({
  workspace: async ({ workspace }, use) => {
    for (const topology of ['circular', 'linear'] as const) {
      const content = scientificGenBank(topology);
      const parsed = parseGenBankFull(content);
      expect(parsed.sequence.toUpperCase()).toBe(scientificBases);
      expect(parsed.circular).toBe(topology === 'circular');
      const path = join(workspace.dir, `find-expected-${topology}.gb`);
      writeFileSync(path, content, { flag: 'wx' });
      workspace.files.push(path);
    }
    await use(workspace);
  },
});

test.use({ sidecarOwnership: 'electron' });

type SourceProbe = {
  resolveSequenceDocumentIdForSource: (source: string) => Promise<string | null>;
  getLoadedSequences: () => {
    activeDocumentId: string | null;
    sequences: Array<{ documentId: string; length: number; circular: boolean; dirty: boolean }>;
  };
};

async function openedSourceDocumentId(page: Page, path: string, circular: boolean) {
  return page.evaluate(
    async ({ path, circular }) => {
      const bridge = (window as Window & { __test?: SourceProbe }).__test;
      if (!bridge) throw new Error('The actual document authority bridge is absent');
      const documentId = await bridge.resolveSequenceDocumentIdForSource(path);
      const state = bridge.getLoadedSequences();
      const source = state.sequences.find((value) => value.documentId === documentId);
      return documentId !== null &&
        state.activeDocumentId === documentId &&
        source?.length === 36 &&
        source.circular === circular &&
        source.dirty === false
        ? documentId
        : null;
    },
    { path: sequenceFixtureCatalogPath(dirname(path), path), circular }
  );
}

async function openScientificSource(page: Page, path: string, circular: boolean) {
  await fileTreeItemByName(page, basename(path)).dblclick();
  await expect.poll(() => openedSourceDocumentId(page, path, circular)).not.toBeNull();
  const documentId = await openedSourceDocumentId(page, path, circular);
  const viewer = page
    .getByTestId(`tab-content-container-${documentId}`)
    .locator('[data-testid="sequence-viewer-container"]:visible');
  await expect(viewer).toBeVisible();
  await viewer.click({ position: { x: 24, y: 24 } });
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+f' : 'Control+f');
  const shell = page.locator('[data-testid="findbar-shell"]:visible');
  await expect(shell).toBeVisible();
  await expect(
    shell.getByRole('button', { name: 'Search mode: DNA bases', exact: true })
  ).toBeVisible();
  return {
    shell,
    search: shell.getByRole('search', { name: 'Find in sequence' }),
    input: shell.getByLabel('Search pattern'),
    rows: shell.getByTestId('findbar-aa-result-row'),
  };
}

async function scientificViewport(page: Page, hit: ExpectedScientificHit) {
  const segments = hit.wraps
    ? [
        [hit.start, 36],
        [0, hit.end + 1],
      ]
    : [[hit.start, hit.end + 1]];
  return page.evaluate(
    ({ segments, expectedSequence }) => {
      const diagnostics = (
        window as Window & {
          __sequenceViewerDiagnostics?: {
            assemblyDisplay: () => { sequence?: string };
            viewportAnchor: () => {
              scrollTop: number;
              height: number;
              ackMatchesDisplayedLayout: boolean;
              presentationPending: boolean;
            };
            layoutGeometry: () => {
              summary: { cpr: number };
              rows: Array<{
                startPos: number;
                endPos: number;
                paintedBackground: { y: number; height: number };
              }>;
            };
          };
        }
      ).__sequenceViewerDiagnostics;
      if (!diagnostics) throw new Error('The current Wrap renderer has no actual readback');
      const anchor = diagnostics.viewportAnchor();
      const viewport = Array.from(
        document.querySelectorAll<HTMLElement>('[data-testid="sequence-scroll-container"]')
      ).find((element) => element.getBoundingClientRect().height > 0);
      if (!viewport) throw new Error('The physical current Wrap viewport is absent');
      const geometry = diagnostics.layoutGeometry();
      const visibleRows = geometry.rows.filter(
        (row) =>
          row.paintedBackground.y >= viewport.scrollTop &&
          row.paintedBackground.y + row.paintedBackground.height <=
            viewport.scrollTop + viewport.clientHeight
      );
      const expectedPositions = segments.flatMap(([start, end]) =>
        Array.from({ length: end - start }, (_, index) => start + index)
      );
      const coverage = expectedPositions.map((position) => ({
        position,
        rows: visibleRows.filter(
          (row) =>
            (position - row.startPos + expectedSequence.length) % expectedSequence.length <
            geometry.summary.cpr
        ),
      }));
      return {
        physicalScrollTop: viewport.scrollTop,
        physicalHeight: viewport.clientHeight,
        ...anchor,
        currentSourceMatchesFixture: diagnostics.assemblyDisplay().sequence === expectedSequence,
        charsPerLine: geometry.summary.cpr,
        visibleRows,
        coverage,
        allExpectedSegmentsVisible: coverage.every((base) => base.rows.length > 0),
      };
    },
    { segments, expectedSequence: scientificBases.toLowerCase() }
  );
}

test('Find returns exact forward reverse circular and IUPAC matches from its current native source', async ({
  page,
  workspace,
  electronApp,
}, info) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await page.evaluate(() => document.fonts.ready);
  const controls = await openScientificSource(
    page,
    join(workspace.dir, 'find-expected-circular.gb'),
    true
  );
  const clockStart = new Date('2026-01-01T00:00:00.000Z');
  await page.clock.install({ time: clockStart });
  await page.clock.pauseAt(new Date(clockStart.getTime() + 1000));
  const results: Array<Record<string, unknown>> = [];
  try {
    for (const fixture of expectedCircularSearches) {
      await controls.input.fill(fixture.query);
      await page.clock.runFor(32);
      await expect(controls.rows).toHaveCount(0);
      await expect(
        controls.search.getByRole('button', { name: 'Next match', exact: true })
      ).toBeDisabled();
      await page.clock.runFor(118);
      await expect(controls.rows).toHaveCount(fixture.hits.length);
      for (const [index, hit] of fixture.hits.entries()) {
        const direction = hit.strand === 'reverse' ? '←' : '→';
        await expect(
          controls.rows.nth(index).getByText(`${hit.start + 1} ${direction} ${hit.end + 1}`, {
            exact: true,
          })
        ).toBeVisible();
      }
      for (const [index, hit] of fixture.hits.entries()) {
        await controls.rows.nth(index).click();
        await page.clock.runFor(350);
        await expect(controls.rows.nth(index)).toHaveAttribute('aria-current', 'true');
        await expect(
          controls.search.getByText(
            `${index + 1} of ${fixture.hits.length}${hit.strand === 'reverse' ? ' (rev)' : ''}`,
            { exact: true }
          )
        ).toBeVisible();
        const acknowledged = await scientificViewport(page, hit);
        await info.attach(`scientific-find-viewport-${fixture.id}-${index}`, {
          body: Buffer.from(JSON.stringify({ expected: hit, acknowledged }, null, 2)),
          contentType: 'application/json',
        });
        expect(
          Math.abs(acknowledged.scrollTop - acknowledged.physicalScrollTop)
        ).toBeLessThanOrEqual(0.5);
        expect(acknowledged.currentSourceMatchesFixture).toBe(true);
        expect(acknowledged.allExpectedSegmentsVisible).toBe(true);
        expect(acknowledged.ackMatchesDisplayedLayout).toBe(true);
        expect(acknowledged.presentationPending).toBe(false);
        results.push({
          category: fixture.id,
          expected: hit,
          displayedRows: await controls.rows.allTextContents(),
          acknowledged,
        });
      }
    }
  } finally {
    await page.clock.resume();
  }
  await controls.search.getByRole('button', { name: 'Close find bar', exact: true }).click();
  const linear = await openScientificSource(
    page,
    join(workspace.dir, 'find-expected-linear.gb'),
    false
  );
  await linear.input.fill('TAAAC');
  await expect(linear.search).toHaveAttribute('aria-busy', 'false');
  await expect(linear.rows).toHaveCount(0);
  await expect(linear.search.getByText('No matches', { exact: true })).toBeVisible();
  await expect(
    linear.search.getByRole('button', { name: 'Next match', exact: true })
  ).toBeDisabled();
  const runtime = await electronApp.evaluate(({ app }) => ({
    version: app.getVersion(),
    appPath: app.getAppPath(),
    executable: process.execPath,
  }));
  await info.attach('actual-native-scientific-find-expected-sets', {
    body: Buffer.from(
      JSON.stringify(
        {
          runtime,
          results,
          linearOriginMatches: 0,
          activeSourcesAndTopologyVerified: true,
          scope:
            'One Wrap in-memory exact-set workflow; no indexed, 1D or full-parent qualification',
        },
        null,
        2
      )
    ),
    contentType: 'application/json',
  });
});
