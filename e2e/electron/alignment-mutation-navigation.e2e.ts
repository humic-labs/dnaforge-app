// @electron-lane linux
/* eslint-disable @typescript-eslint/no-explicit-any */
import { test, expect } from './electron-fixtures';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

test('mutation rows and position controls highlight exact gapped columns in the native viewer', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (
      message.type() === 'error' &&
      /alignment|sequence|renderer|coordinate/i.test(message.text())
    )
      errors.push(message.text());
  });
  await page.waitForFunction(
    () =>
      typeof (window as unknown as DesktopTestWindow).__scenarios?.applyScenarioDev === 'function'
  );
  await page.evaluate(async () => {
    const runtime = window as unknown as DesktopTestWindow;
    runtime.__webglExposeForTests = true;
    await runtime.__scenarios.applyScenarioDev(
      runtime.__scenarios.staleAlignmentSession({ isStale: false })
    );
  });
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  await page.getByTestId('toolbar-alignments').click();
  const fixture = await page.evaluate(() => {
    const store = (window as unknown as DesktopTestWindow).__storeRefs.verificationStore;
    const state = store.getState();
    const documentId = Object.keys(state.verificationState)[0];
    const ref = state.verificationState[documentId];
    const session = ref.sessions.find((item: any) => item.id === ref.activeSessionId);
    const original = session.tracks[0];
    const track = {
      ...original,
      alignment: {
        ...original.alignment,
        alignedReference: `----${original.alignment.alignedReference}`,
        alignedQuery: `GGGG${original.alignment.alignedQuery}`,
      },
      mutations: [
        {
          id: 'leading-insertion',
          position: 1,
          type: 'insertion',
          referenceBase: '',
          alternateBase: 'GGGG',
          length: 4,
        },
        ...original.mutations,
      ],
    };
    store.setState({
      focusedPosition: null,
      sessionMutations: {},
      verificationState: {
        ...state.verificationState,
        [documentId]: {
          ...ref,
          sessions: ref.sessions.map((item: any) =>
            item.id === session.id ? { ...item, tracks: [track] } : item
          ),
        },
      },
    });
    return { position: original.mutations[0].position as number, documentId };
  });
  const viewer = page.getByTestId('shared-sequence-read-viewer');
  await expect(viewer).toBeVisible();
  await expect(viewer.locator('canvas')).toBeVisible();
  const snapshot = () =>
    page.evaluate(() => {
      const renderer = (window as unknown as DesktopTestWindow).__webglRendererByProduct?.indexed;
      if (!renderer) return null;
      const debug = renderer.getRendererDebugSnapshot();
      return {
        highlight: renderer.getState().highlightRange,
        start: debug.camera.viewStartBp,
        end: debug.camera.viewEndBp,
      };
    });
  const position = page.locator(`button[title="Go to position ${fixture.position}"]`);
  const row = page.getByRole('option').filter({ has: position });
  const expectedColumn = fixture.position - 1 + 4;
  await test.info().attach('before-gapped-mutation-navigation', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await row.click();
  await expect
    .poll(async () => (await snapshot())?.highlight)
    .toEqual([expectedColumn, expectedColumn]);
  await expect(viewer).toHaveAttribute('data-selection-start', String(fixture.position - 1));
  await expect
    .poll(async () => {
      const state = await snapshot();
      return !!state && state.start <= expectedColumn && state.end > expectedColumn;
    })
    .toBe(true);
  const insertion = page
    .getByRole('option')
    .filter({ has: page.locator('button[title="Go to end of 4bp insertion"]') });
  await insertion.click();
  await expect.poll(async () => (await snapshot())?.highlight).toEqual([0, 3]);
  await expect(viewer).toHaveAttribute('data-selection-start', '');
  await insertion.getByTitle('Go to end of 4bp insertion').click();
  await expect.poll(async () => (await snapshot())?.highlight).toEqual([0, 3]);
  await position.click();
  await expect
    .poll(async () => (await snapshot())?.highlight)
    .toEqual([expectedColumn, expectedColumn]);
  await row.click();
  await expect
    .poll(async () => (await snapshot())?.highlight)
    .toEqual([expectedColumn, expectedColumn]);
  await expect(page.getByTestId('shared-sequence-read-error')).toHaveCount(0);
  expect(errors).toEqual([]);
  const loaded = await page.evaluate(
    (id) =>
      (window as unknown as DesktopTestWindow).__test
        .getLoadedSequences()
        .sequences.find((item: any) => item.documentId === id),
    fixture.documentId
  );
  expect(loaded.dirty).toBe(false);
  await test.info().attach('after-gapped-mutation-navigation', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await test.info().attach('gapped-mutation-navigation-state', {
    body: JSON.stringify({ fixture, expectedColumn, final: await snapshot(), loaded }),
    contentType: 'application/json',
  });
});

test('CDS chevrons translate inserted query bases and update when the query changes', async ({
  page,
}) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (
      message.type() === 'error' &&
      message.text().includes('Evidence state does not match the retained producer result')
    ) {
      errors.push(message.text());
    }
  });
  await page.waitForFunction(
    () =>
      typeof (window as unknown as DesktopTestWindow).__scenarios?.applyDevScenarioPreset ===
      'function'
  );
  await page.evaluate(async () => {
    const runtime = window as unknown as DesktopTestWindow;
    runtime.__webglExposeForTests = true;
    await runtime.__scenarios.applyDevScenarioPreset('cds-mutation-gallery');
  });
  await expect(page.getByTestId('sequence-loaded')).toBeVisible();
  await page.getByTestId('sequence-renderer-visibility-sequence').click();
  const drawer = page.getByTestId('toolbar-alignments');
  if ((await drawer.getAttribute('data-active')) !== 'true') await drawer.click();
  await expect(page.getByTestId('shared-sequence-read-viewer')).toBeVisible();
  await expect(page.getByTestId('cds-comparison-controls')).toBeVisible();
  const fixture = await page.evaluate(() => {
    const runtime = window as unknown as DesktopTestWindow;
    const state = runtime.__storeRefs.verificationStore.getState();
    const documentId = runtime.__test.getLoadedSequences().activeDocumentId;
    const session = state.getActiveSession(documentId);
    const reference = session.tracks[0].alignment.alignedReference.replaceAll('-', '');
    const feature = runtime.__webglRendererByProduct.indexed
      .getState()
      .sequencePresentation.referenceCoding.genome.features.find(
        (item: any) =>
          item.displayName === 'Silent substitution' &&
          item.type === 'CDS' &&
          item.direction === 'forward' &&
          (!item.qualifiers?.codon_start || item.qualifiers.codon_start === '1')
      );
    if (!feature) throw new Error('The native reference CDS is unavailable');
    return {
      documentId,
      reference: reference as string,
      start: feature.start as number,
      featureId: feature.id as number,
    };
  });
  await test.info().attach('before-query-cds-recomputation', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  const variants: unknown[] = [];
  for (const variant of [
    { inserted: 'CCC', replacement: 'GAA', expected: 'MPE' },
    { inserted: 'GGG', replacement: 'TTT', expected: 'MGF' },
    { inserted: 'CCC', replacement: 'TAG', expected: 'MP*' },
  ]) {
    await page.evaluate(
      ({ fixture, variant }) => {
        const runtime = window as unknown as DesktopTestWindow;
        const store = runtime.__storeRefs.verificationStore;
        const state = store.getState();
        const ref = state.verificationState[fixture.documentId];
        const session = state.getActiveSession(fixture.documentId);
        const at = fixture.start + 3;
        const track = {
          ...session.tracks[0],
          evidenceRunId: undefined,
          structuralAnalysis: undefined,
          mutations: [],
          alignment: {
            ...session.tracks[0].alignment,
            alignedReference: fixture.reference.slice(0, at) + '---' + fixture.reference.slice(at),
            alignedQuery:
              fixture.reference.slice(0, fixture.start) +
              'ATG' +
              variant.inserted +
              variant.replacement +
              fixture.reference.slice(at + 3),
          },
        };
        store.setState({
          focusedPosition: null,
          sessionMutations: {},
          verificationState: {
            ...state.verificationState,
            [fixture.documentId]: {
              ...ref,
              sessions: ref.sessions.map((item: any) =>
                item.id === session.id ? { ...item, tracks: [track] } : item
              ),
            },
          },
        });
      },
      { fixture, variant }
    );
    await page.evaluate(
      (start) =>
        (window as unknown as DesktopTestWindow).__test.workspaceViewer.scrollToBp(start + 1),
      fixture.start
    );
    const snapshot = () =>
      page.evaluate((featureId) => {
        const renderer = (window as unknown as DesktopTestWindow).__webglRendererByProduct?.indexed;
        const queryFeature = renderer?.genome.features.find(
          (feature: any) =>
            feature.codingSource === 'query' && feature.codingSourceFeatureId === featureId
        );
        const codons = renderer
          ?.getState()
          .sequencePresentation?.codingFeatures?.get(queryFeature?.id)?.codons;
        const debug = renderer?.getRendererDebugSnapshot();
        return {
          protein: codons
            ?.slice(0, 3)
            .map((codon: any) => codon.aa)
            .join(''),
          drawn: debug?.codonTrack.codingRows
            .find((row: any) => row.featureId === queryFeature?.id)
            ?.letters.slice(0, 3)
            .join(''),
          queryEnd: queryFeature?.end,
          lastCodonEnd: codons?.at(-1)?.endBp,
          mismatches: debug?.codonTrack.translationMismatchCount,
          mutations: debug?.codonTrack.mutationKindCounts,
          stops: debug?.codonTrack.mutationSamples.filter((sample: any) => sample.prematureStop),
          reference: renderer?.genome.sequence.replaceAll('-', ''),
        };
      }, fixture.featureId);
    await expect.poll(async () => (await snapshot()).protein).toBe(variant.expected);
    await expect.poll(async () => (await snapshot()).drawn).toBe(variant.expected);
    expect((await snapshot()).mismatches).toBe(0);
    expect((await snapshot()).reference?.toUpperCase()).toBe(fixture.reference.toUpperCase());
    expect((await snapshot()).mutations.inserted).toBeGreaterThan(0);
    if (variant.replacement === 'TAG') {
      expect((await snapshot()).stops.length).toBeGreaterThan(0);
      expect((await snapshot()).queryEnd).toBe(fixture.start + 9);
      expect((await snapshot()).lastCodonEnd).toBe(fixture.start + 9);
    }
    variants.push({ variant, state: await snapshot() });
  }
  const camera = () =>
    page.evaluate(() => {
      const renderer = (window as unknown as DesktopTestWindow).__webglRendererByProduct.indexed;
      const camera = renderer.getRendererDebugSnapshot().camera;
      return {
        ppb: camera.viewportWidthPx / (camera.viewEndBp - camera.viewStartBp),
        center: (camera.viewStartBp + camera.viewEndBp) / 2,
        zoom: Number(document.querySelector<HTMLInputElement>('input[aria-label="Zoom"]')!.value),
      };
    });
  const center = (await camera()).center;
  const zoomSlider = page.getByRole('slider', { name: 'Zoom', exact: true });
  for (const [key, ppb] of [
    ['Home', 0.016],
    ['End', 9.6],
  ] as const) {
    await zoomSlider.press(key);
    await expect.poll(async () => (await camera()).ppb).toBeCloseTo(ppb, 5);
    expect((await camera()).center).toBeCloseTo(center, 2);
  }
  await zoomSlider.locator('xpath=..').getByTestId('toolbar-zoom-out').click();
  await expect.poll(async () => (await camera()).ppb).toBeLessThan(9.6);
  await expect
    .poll(async () => {
      const state = await camera();
      return Math.abs(state.zoom - (state.ppb / 8) * 100);
    })
    .toBeLessThan(0.101);
  await page.getByTestId('toolbar-view-gear').click();
  const numbers = page.getByTestId('toolbar-toggle-residue-numbers');
  if ((await numbers.getAttribute('data-active')) !== 'true') await numbers.click();
  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          (
            window as unknown as DesktopTestWindow
          ).__webglRendererByProduct.indexed.getRendererDebugSnapshot().codonTrack
            .residueNumberCount
      )
    )
    .toBeGreaterThan(0);
  await page.getByTestId('toolbar-toggle-translation').click();
  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          (
            window as unknown as DesktopTestWindow
          ).__webglRendererByProduct.indexed.getRendererDebugSnapshot().codonTrack.hitCount
      )
    )
    .toBe(0);
  await page.getByTestId('toolbar-toggle-translation').click();
  await expect
    .poll(async () =>
      page.evaluate(
        () =>
          (
            window as unknown as DesktopTestWindow
          ).__webglRendererByProduct.indexed.getRendererDebugSnapshot().codonTrack.letterCount
      )
    )
    .toBeGreaterThan(0);
  await numbers.click();
  await page.getByTestId('toolbar-view-gear').click();
  await expect(page.getByTestId('shared-sequence-read-error')).toHaveCount(0);
  expect(errors).toEqual([]);
  const loaded = await page.evaluate(
    (id) =>
      (window as unknown as DesktopTestWindow).__test
        .getLoadedSequences()
        .sequences.find((item: any) => item.documentId === id),
    fixture.documentId
  );
  expect(loaded.dirty).toBe(false);
  await test.info().attach('after-query-cds-recomputation-and-zoom', {
    body: await page.screenshot(),
    contentType: 'image/png',
  });
  await test.info().attach('query-cds-recomputation-state', {
    body: JSON.stringify({ variants, camera: await camera(), loaded }),
    contentType: 'application/json',
  });
});
