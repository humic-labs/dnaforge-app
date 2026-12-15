// @electron-lane linux
import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import type { IndexedPixiLinearRenderer } from '@waypoint/genome-renderer';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { test, expect } from './electron-fixtures';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

const STALENESS_FIXTURES_DIR = resolve(
  process.cwd(),
  'apps/desktop/src/features/alignment-manager/__tests__/__fixtures__/staleness-detection'
);
const REFERENCE_FIXTURE = parseGenBankFull(
  readFileSync(join(STALENESS_FIXTURES_DIR, 'reference.gb'), 'utf-8')
);
const QUERY_FIXTURE = parseGenBankFull(
  readFileSync(join(STALENESS_FIXTURES_DIR, 'reference-with-substitutions.gb'), 'utf-8')
);

const FIXTURE_REFERENCE_SEQUENCE = REFERENCE_FIXTURE.sequence.toUpperCase();
const FIXTURE_QUERY_SEQUENCE = QUERY_FIXTURE.sequence.toUpperCase();
const FIXTURE_MUTATIONS = findSubstitutions(FIXTURE_REFERENCE_SEQUENCE, FIXTURE_QUERY_SEQUENCE);

function findSubstitutions(referenceSequence: string, querySequence: string) {
  if (referenceSequence.length !== querySequence.length) {
    throw new Error('alignment DevPanel Electron E2E expects same-length substitution fixtures');
  }

  const mutations = [];
  for (let index = 0; index < referenceSequence.length; index++) {
    const referenceBase = referenceSequence[index];
    const alternateBase = querySequence[index];
    if (referenceBase === alternateBase) continue;
    mutations.push({
      position: index + 1,
      type: 'substitution' as const,
      referenceBase,
      alternateBase,
      length: 1,
    });
  }
  return mutations;
}

test.describe('Alignment dev scenarios in Electron', () => {
  test('Edit leaves the alignment view, preserves its session, and saves exact biological bases', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.waitForFunction(
      () =>
        typeof (window as unknown as DesktopTestWindow).__scenarios?.applyScenarioDev === 'function'
    );
    await page.evaluate(async () => {
      const scenarios = (window as unknown as DesktopTestWindow).__scenarios;
      await scenarios.applyScenarioDev(scenarios.staleAlignmentSession({ isStale: false }));
    });
    await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('toolbar-alignments').click();
    const readViewer = page.getByTestId('shared-sequence-read-viewer');
    await expect(readViewer).toBeVisible();
    const snapshot = () =>
      page.evaluate(() => {
        const state = (
          window as unknown as DesktopTestWindow
        ).__storeRefs.verificationStore.getState();
        const documentId = Object.keys(state.verificationState)[0];
        const session = state.getActiveSession(documentId);
        return {
          documentId: documentId as string,
          referencePath: state.referenceSourcePaths[documentId] as string,
          sessionId: session.id as string,
          trackIds: session.tracks.map((track: { id: string }) => track.id) as string[],
        };
      });
    const original = await snapshot();
    const readBases = () =>
      parseGenBankFull(readFileSync(original.referencePath, 'utf8')).sequence.toUpperCase();
    const before = readBases();
    expect(before).toBe(FIXTURE_REFERENCE_SEQUENCE);

    for (const save of [false, true]) {
      if (save) {
        await page.getByRole('button', { name: 'Show alignment in viewer' }).click();
        await expect(readViewer).toBeVisible();
      }
      await page.getByTestId('sequence-edit-button').click();
      await expect(page.getByTestId('edit-mode-bar')).toBeVisible();
      await expect(readViewer).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Show alignment in viewer' })).toBeVisible();
      const canvas = page.getByTestId('sequence-canvas-interactive');
      await canvas.click({ position: { x: 100, y: 50 } });
      await page.keyboard.press('Home');
      const insertionPosition = await page.evaluate((id) => {
        const draft = (window as unknown as DesktopTestWindow).__test.getSequenceStore().drafts[id];
        if (!draft || !Number.isInteger(draft.cursor)) throw new Error('No biological edit cursor');
        return draft.cursor as number;
      }, original.documentId);
      expect(insertionPosition).toBeGreaterThanOrEqual(0);
      expect(insertionPosition).toBeLessThanOrEqual(before.length);
      const expectedBases =
        before.slice(0, insertionPosition) + 'GGGGG' + before.slice(insertionPosition);
      await page.keyboard.type('GGGGG');
      await expect(page.getByTestId('sequence-info-bar')).toContainText(
        `${(before.length + 5).toLocaleString()} bp`
      );
      expect(readBases()).toBe(before);
      await page.getByTestId(save ? 'edit-mode-save-btn' : 'edit-mode-discard-btn').click();
      await expect(page.getByTestId('edit-mode-bar')).toHaveCount(0);
      await expect.poll(readBases).toBe(save ? expectedBases : before);
      expect(await snapshot()).toEqual(original);
      await expect(page.getByTestId('shared-sequence-read-error')).toHaveCount(0);
    }
    expect(pageErrors).toEqual([]);
  });

  test('active pairwise alignment paints a query row in the shared Pixi viewer', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.evaluate(() => {
      (window as unknown as { __webglExposeForTests?: boolean }).__webglExposeForTests = true;
    });
    await page.waitForFunction(
      () =>
        typeof (window as unknown as DesktopTestWindow).__scenarios?.applyScenarioDev ===
        'function',
      undefined,
      { timeout: 30_000 }
    );
    await page.evaluate(async () => {
      const scenarios = (window as unknown as DesktopTestWindow).__scenarios;
      await scenarios.applyScenarioDev(scenarios.staleAlignmentSession({ isStale: false }));
    });
    await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('toolbar-alignments').click();
    const viewer = page.getByTestId('shared-sequence-read-viewer');
    await expect(viewer).toBeVisible({ timeout: 10_000 });
    await expect(viewer.getByTestId('indexed-genome-webgl-map').locator('canvas')).toBeVisible();
    const laneId = (await viewer.getAttribute('data-read-lane-ids'))?.split(',')[0] ?? '';
    expect(laneId).toMatch(/^alignment-query-/);
    const mutation = FIXTURE_MUTATIONS[0];
    const diagnostics = () =>
      page.evaluate((mutationColumn) => {
        const runtime = window as Window & {
          __webglRendererByProduct?: { indexed?: IndexedPixiLinearRenderer };
        };
        const renderer = runtime.__webglRendererByProduct?.indexed;
        const paint = renderer?.getSequencePaintSnapshot();
        const snapshot = renderer?.getRendererDebugSnapshot() as
          | {
              sequenceTrack?: {
                nucleotideHighlights: Array<{
                  kind: string;
                  source: string;
                  start: number;
                  end: number;
                  width: number;
                  height: number;
                }>;
              } | null;
            }
          | null
          | undefined;
        const substitutionRows = snapshot?.sequenceTrack?.nucleotideHighlights
          .filter(
            (mark) =>
              mark.kind === 'substitution' &&
              mark.start <= mutationColumn &&
              mark.end > mutationColumn &&
              mark.width > 0 &&
              mark.height > 0
          )
          .map((mark) => mark.source);
        return { paint, substitutionRows };
      }, mutation.position - 1);
    await expect.poll(diagnostics, { timeout: 20_000 }).toMatchObject({
      paint: {
        kind: 'alignment',
        visible: true,
        queryRow: { top: expect.any(Number), bottom: expect.any(Number) },
      },
    });
    await expect
      .poll(async () => {
        const { paint } = await diagnostics();
        return Math.min(paint?.forwardGlyphs ?? 0, paint?.secondaryGlyphs ?? 0);
      })
      .toBeGreaterThan(0);
    await page.evaluate((position) => {
      const bridge = (window as unknown as DesktopTestWindow).__test?.workspaceViewer;
      if (!bridge?.scrollToBp) throw new Error('sequence navigation bridge is unavailable');
      bridge.scrollToBp(position);
    }, mutation.position);
    await expect
      .poll(async () => (await diagnostics()).substitutionRows)
      .toEqual(expect.arrayContaining(['edited', 'original']));
    const painted = await diagnostics();
    expect(painted.paint?.secondaryGlyphs).toBeGreaterThan(0);
    expect(painted.paint?.forwardGlyphs).toBeGreaterThan(0);
    expect(painted.paint?.queryRow?.bottom ?? 0).toBeGreaterThan(painted.paint?.queryRow?.top ?? 0);
    expect(painted.paint?.visibleStart).toBeLessThanOrEqual(mutation.position - 1);
    expect(painted.paint?.visibleEnd).toBeGreaterThan(mutation.position - 1);
    expect(pageErrors).toEqual([]);
    await expect(page.getByTestId('shared-sequence-read-error')).toHaveCount(0);
  });

  test('stacked alignments share insertion columns and allow selection in a query row', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    await page.evaluate(() => {
      (window as unknown as DesktopTestWindow).__webglExposeForTests = true;
    });
    await page.waitForFunction(
      () =>
        typeof (window as unknown as DesktopTestWindow).__scenarios?.applyScenarioDev === 'function'
    );
    await page.evaluate(async () => {
      const scenarios = (window as unknown as DesktopTestWindow).__scenarios;
      await scenarios.applyScenarioDev(scenarios.staleAlignmentSession({ isStale: false }));
    });
    await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 15_000 });
    await page.getByTestId('toolbar-alignments').click();
    await expect(page.getByTestId('shared-sequence-read-viewer')).toBeVisible();

    await page.evaluate(() => {
      const store = (window as unknown as DesktopTestWindow).__storeRefs.verificationStore;
      const state = store.getState();
      const documentId = Object.keys(state.verificationState)[0];
      const referenceState = state.verificationState[documentId];
      const session = referenceState.sessions.find(
        (item: any) => item.id === referenceState.activeSessionId
      );
      const first = session.tracks[0];
      const inserted = {
        ...first,
        id: `${first.id}-insertion`,
        label: 'query with insertion',
        alignment: {
          ...first.alignment,
          alignedReference: `${first.alignment.alignedReference.slice(0, 10)}-${first.alignment.alignedReference.slice(10)}`,
          alignedQuery: `${first.alignment.alignedQuery.slice(0, 10)}T${first.alignment.alignedQuery.slice(10)}`,
        },
      };
      store.setState({
        verificationState: {
          ...state.verificationState,
          [documentId]: {
            ...referenceState,
            sessions: referenceState.sessions.map((item: any) =>
              item.id === session.id ? { ...item, tracks: [first, inserted] } : item
            ),
          },
        },
        sessionViewPreferences: {
          ...state.sessionViewPreferences,
          [`${documentId}::${session.id}`]: {
            ...state.sessionViewPreferences[`${documentId}::${session.id}`],
            viewMode: 'stacked',
            selectedTrackId: inserted.id,
            hiddenTrackIds: [],
          },
        },
      });
    });

    const viewer = page.getByTestId('shared-sequence-read-viewer');
    await expect
      .poll(async () => (await viewer.getAttribute('data-read-lane-ids'))?.split(',').length)
      .toBe(2);
    const laneIds = (await viewer.getAttribute('data-read-lane-ids'))!.split(',');
    await page.evaluate((position) => {
      const bridge = (window as unknown as DesktopTestWindow).__test?.workspaceViewer;
      if (!bridge?.scrollToBp) throw new Error('sequence navigation bridge is unavailable');
      bridge.scrollToBp(position);
    }, FIXTURE_MUTATIONS[0].position);
    const snapshot = () =>
      page.evaluate((ids) => {
        const renderer = (window as unknown as DesktopTestWindow).__webglRendererByProduct?.indexed;
        return {
          diagnostics: ids.map((id: string) => renderer?.getTrackDiagnostics(id)),
          debug: renderer?.getRendererDebugSnapshot()?.laneContract,
        };
      }, laneIds);
    await expect
      .poll(async () => (await snapshot()).diagnostics.every((row: any) => row?.baseGlyphs > 0))
      .toBe(true);
    await expect
      .poll(async () => (await snapshot()).diagnostics[1]?.mutationColumns ?? 0)
      .toBeGreaterThan(0);
    const painted = await snapshot();
    expect(painted.debug?.chromosomeLength).toBe(FIXTURE_REFERENCE_SEQUENCE.length + 1);
    expect(painted.debug?.trackInstanceIds).toEqual(laneIds);
    expect(painted.diagnostics[1]?.mutationColumns).toBeGreaterThan(0);

    const row = painted.debug?.trackScreenBounds?.[laneIds[1]];
    expect(row).toBeTruthy();
    const canvas = viewer.getByTestId('indexed-genome-webgl-map').locator('canvas');
    const box = await canvas.boundingBox();
    expect(box).toBeTruthy();
    await canvas.click({
      position: { x: Math.min(100, box!.width / 2), y: row.topPx + row.heightPx / 2 },
    });
    await expect.poll(async () => await viewer.getAttribute('data-selection-start')).not.toBe('');
    const selectedColumn = Number(await viewer.getAttribute('data-selection-start'));
    expect(selectedColumn).toBeGreaterThanOrEqual(painted.diagnostics[1].visibleStart);
    expect(selectedColumn).toBeLessThan(painted.diagnostics[1].visibleEnd);
    expect(pageErrors).toEqual([]);
  });

  test('staleAlignmentSession materializes real fixtures into an IPC-readable dev path', async ({
    page,
  }) => {
    const pathFailures: string[] = [];
    const recordFailure = (message: string) => {
      if (
        /Path access denied|Failed to read reference file|\/mock\/test\/workspace/.test(message)
      ) {
        pathFailures.push(message);
      }
    };

    page.on('console', (message) => recordFailure(`${message.type()}: ${message.text()}`));
    page.on('pageerror', (err) => recordFailure(`pageerror: ${err.message}`));

    const pairwiseRequests: Array<{ reference: string; queryCount: number }> = [];
    await page.route('**/operations/pairwise-session-alignment', async (route) => {
      const submission = route.request().postDataJSON() as {
        input?: { referenceSequence?: string; queries?: unknown[] };
      };
      pairwiseRequests.push({
        reference: submission.input?.referenceSequence ?? '',
        queryCount: submission.input?.queries?.length ?? 0,
      });
      await route.continue();
    });

    await page.waitForFunction(
      () => {
        const w = window as unknown as {
          electronAPI?: unknown;
          __scenarios?: { applyScenarioDev?: unknown; staleAlignmentSession?: unknown };
          __storeRefs?: { verificationStore?: unknown };
        };
        return Boolean(
          w.electronAPI &&
          w.__scenarios?.applyScenarioDev &&
          w.__scenarios?.staleAlignmentSession &&
          w.__storeRefs?.verificationStore
        );
      },
      undefined,
      { timeout: 30000 }
    );

    await page.evaluate(async () => {
      const scenarios = (
        window as unknown as {
          __scenarios: {
            applyScenarioDev: (scenario: unknown) => void | Promise<void>;
            staleAlignmentSession: () => unknown;
          };
        }
      ).__scenarios;
      await scenarios.applyScenarioDev(scenarios.staleAlignmentSession());
    });

    await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 15000 });
    await page.getByTestId('toolbar-alignments').click();
    await expect(page.locator('text=Alignments').first()).toBeVisible({ timeout: 10000 });
    await expect(
      page.locator('[role="alert"]').filter({ hasText: 'Reference sequence has changed' })
    ).toBeVisible({ timeout: 10000 });

    const appDataDir = await page.evaluate(async () => {
      const api = (
        window as unknown as {
          electronAPI: { path: { appDataDir: () => Promise<string> } };
        }
      ).electronAPI;
      return api.path.appDataDir();
    });

    const snapshot = await page.evaluate(() => {
      type VerificationState = {
        referenceSourcePaths: Record<string, string>;
        verificationState: Record<
          string,
          {
            sessions?: Array<{
              tracks?: Array<{ queryPath?: string }>;
            }>;
          }
        >;
      };
      const verificationStore = (
        window as unknown as {
          __storeRefs: { verificationStore: { getState: () => VerificationState } };
        }
      ).__storeRefs.verificationStore;
      const state = verificationStore.getState();
      const documentId = Object.keys(state.verificationState)[0] as string | undefined;
      const referencePath = documentId ? state.referenceSourcePaths[documentId] : undefined;
      const session = documentId ? state.verificationState[documentId]?.sessions?.[0] : undefined;
      const track = session?.tracks?.[0];
      return {
        referencePath: referencePath ?? null,
        queryPath: track?.queryPath ?? null,
      };
    });

    expect(snapshot.referencePath).toContain(`${appDataDir}/managed-workspaces/`);
    expect(snapshot.referencePath).not.toContain('/mock/test/workspace');
    expect(snapshot.queryPath).toContain(`${appDataDir}/managed-workspaces/`);
    expect(snapshot.queryPath).not.toContain('/mock/test/workspace');

    const readProbe = await page.evaluate(async ({ referencePath, queryPath }) => {
      const api = (
        window as unknown as {
          electronAPI: {
            fs: {
              readTextFile: (path: string) => Promise<string>;
            };
          };
        }
      ).electronAPI;
      const reference = await api.fs.readTextFile(referencePath!);
      const query = await api.fs.readTextFile(queryPath!);
      return {
        referenceHasLocus: reference.includes('LOCUS'),
        queryHasLocus: query.includes('LOCUS'),
      };
    }, snapshot);

    expect(readProbe).toEqual({ referenceHasLocus: true, queryHasLocus: true });

    const staleBanner = page
      .locator('[role="alert"]')
      .filter({ hasText: 'Reference sequence has changed' });
    await staleBanner.locator('button').filter({ hasText: 'Re-run all' }).click();
    await expect
      .poll(() => pairwiseRequests.length, {
        timeout: 15000,
        message: 're-run should submit the managed pairwise session after reading both files',
      })
      .toBeGreaterThan(0);
    expect(pairwiseRequests[0].reference.toUpperCase()).toBe(FIXTURE_REFERENCE_SEQUENCE);
    expect(pairwiseRequests[0].queryCount).toBe(1);

    expect(pathFailures).toEqual([]);
  });

  test('reviewing and applying a mutation updates the real GenBank reference and marks alignments stale', async ({
    page,
  }) => {
    await page.waitForFunction(
      () => {
        const w = window as unknown as {
          electronAPI?: unknown;
          __scenarios?: { applyScenarioDev?: unknown; staleAlignmentSession?: unknown };
          __storeRefs?: { verificationStore?: unknown };
        };
        return Boolean(
          w.electronAPI &&
          w.__scenarios?.applyScenarioDev &&
          w.__scenarios?.staleAlignmentSession &&
          w.__storeRefs?.verificationStore
        );
      },
      undefined,
      { timeout: 30000 }
    );

    await page.evaluate(async () => {
      const scenarios = (
        window as unknown as {
          __scenarios: {
            applyScenarioDev: (scenario: unknown) => void | Promise<void>;
            staleAlignmentSession: (options?: { isStale?: boolean }) => unknown;
          };
        }
      ).__scenarios;
      await scenarios.applyScenarioDev(scenarios.staleAlignmentSession());
    });

    await expect(page.getByTestId('sequence-loaded')).toBeVisible({ timeout: 15000 });
    await page.getByTestId('toolbar-alignments').click();
    await expect(page.locator('text=Alignments').first()).toBeVisible({ timeout: 10000 });

    const referencePath = await page.evaluate(() => {
      type VerificationState = {
        referenceSourcePaths: Record<string, string>;
        verificationState: Record<string, unknown>;
      };
      const state = (
        window as unknown as {
          __storeRefs: { verificationStore: { getState: () => VerificationState } };
        }
      ).__storeRefs.verificationStore.getState();
      const documentId = Object.keys(state.verificationState)[0] as string | undefined;
      return documentId ? state.referenceSourcePaths[documentId] : null;
    });
    expect(referencePath).toBeTruthy();
    const before = parseGenBankFull(readFileSync(referencePath!, 'utf-8')).sequence.toUpperCase();

    await page.getByRole('button', { name: 'Re-run', exact: true }).click();
    await expect
      .poll(async () => {
        return page.evaluate(() => {
          const state = (
            window as unknown as DesktopTestWindow
          ).__storeRefs.verificationStore.getState();
          const documentId = Object.keys(state.verificationState)[0];
          const session = state.getActiveSession(documentId);
          return Boolean(
            session?.tracks[0]?.evidenceRunId &&
            session?.tracks[0]?.testedReference &&
            !state.staleReferences[documentId]
          );
        });
      })
      .toBe(true);

    const review = page.getByRole('button', { name: 'Review', exact: true });
    await expect(review).toBeVisible({ timeout: 10000 });
    await review.click();
    await expect(page.getByRole('button', { name: 'Done', exact: true })).toBeVisible();

    const firstMutationRow = page
      .getByRole('listbox', { name: 'Mutations' })
      .getByRole('option')
      .first();
    await expect(firstMutationRow).toBeVisible();
    await firstMutationRow.click();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowUp');
    await expect(firstMutationRow).toHaveAttribute('aria-selected', 'true');
    await page.keyboard.press('Space');

    const apply = page.getByRole('button', { name: 'Apply 1 changes', exact: true });
    await expect(apply).toBeVisible();
    await apply.click();

    await expect(review).toBeVisible({ timeout: 10000 });
    await expect(
      page.locator('[role="alert"]').filter({ hasText: 'Reference sequence has changed' })
    ).toBeVisible({ timeout: 10000 });

    await expect
      .poll(() => parseGenBankFull(readFileSync(referencePath!, 'utf-8')).sequence.toUpperCase())
      .not.toBe(before);
    const after = parseGenBankFull(readFileSync(referencePath!, 'utf-8')).sequence.toUpperCase();
    const firstMutation = FIXTURE_MUTATIONS[0];
    expect(after).toHaveLength(before.length);
    expect(before[firstMutation.position - 1]).toBe(firstMutation.referenceBase);
    expect(after[firstMutation.position - 1]).toBe(firstMutation.alternateBase);
  });
});
