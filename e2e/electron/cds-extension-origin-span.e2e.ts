// @electron-lane linux
import { test, expect } from './electron-fixtures';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';
import { jsonAttachment } from '../helpers/test-attachments';

const CDS_NAME = 'origin runner';

const LAST_BASE_INDEX = 2685;

type ArrowSnapshot = {
  direction: string;
  kind: string;
  x: number;
  y: number;
  width: number;
  height: number;
  cdsKey: string;
  anchorBp: number;
};

type CanvasBox = { x: number; y: number; width: number; height: number };

declare global {
  interface Window {
    __enableDiag?: boolean;
    __cdsExtensionArrows?: () => ArrowSnapshot[];
    __cdsExtensionActive?: () => { cdsKey: string; direction: string } | null;
    __lastCanvasRenderTime?: number;
    __arrowSettle?: { seen: string; runs: number };
    __canvasTranslationCells?: () => Array<{
      lineIndex: number;
      startPos: number;
      endPos: number;
      codon: string;
      aa: string;
      visibleStart: number;
      visibleEnd: number;
    }>;
    __scenarios?: {
      applyScenarioDev: (scenario: unknown) => void | Promise<void>;
      cdsExtensionOriginSpanScenario: () => unknown;
      cdsExtensionStopJustPastOriginScenario: () => unknown;
      cdsExtensionStopFarPastOriginScenario: () => unknown;
    };
    __test?: {
      getLoadedSequences?: () => {
        activeDocumentId: string | null;
        sequences: Array<{ documentId: string }>;
      };
      getSequenceAnnotations?: (
        documentId: string
      ) => Array<{ name?: string; start: number; end: number }>;
    };
  }
}

type Page = Parameters<Parameters<typeof test>[1]>[0]['page'];

const openedDocumentIds = new WeakMap<Page, string>();

async function bindOpenedDocument(page: Page): Promise<void> {
  const loaded = await page.evaluate(() => window.__test?.getLoadedSequences?.());
  const documentId = loaded?.activeDocumentId;
  expect(
    documentId,
    'the painted fixture must have an active native sequence document'
  ).toBeTruthy();
  if (!documentId) throw new Error('The painted fixture has no active native sequence document.');
  expect(loaded?.sequences.some((sequence) => sequence.documentId === documentId)).toBe(true);
  openedDocumentIds.set(page, documentId);
}

function openedDocumentId(page: Page): string {
  const documentId = openedDocumentIds.get(page);
  if (!documentId) throw new Error('The fixture native sequence document was not resolved.');
  return documentId;
}

const arrowSceneSamples: unknown[] = [];
test.beforeEach(() => {
  arrowSceneSamples.length = 0;
});
test.afterEach(async ({ page }, info) => {
  if (info.status === info.expectedStatus) return;
  await captureArrowScene(page, 'failure');
  await info.attach('cds-extension-presented-geometry', jsonAttachment(arrowSceneSamples));
});

async function captureArrowScene(page: Page, reason: string, box?: CanvasBox) {
  const sample = await page
    .evaluate(
      ({ reason, box }) => {
        const diagnostics = (window as unknown as DesktopTestWindow).__sequenceViewerDiagnostics;
        const canvases = Array.from(document.querySelectorAll('canvas')).map((element) => {
          const rect = element.getBoundingClientRect();
          const parent = element.parentElement!.getBoundingClientRect();
          return {
            id: element.dataset.testid,
            renderer: element.dataset.renderer,
            rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
            parent: { x: parent.x, y: parent.y, width: parent.width, height: parent.height },
          };
        });
        const arrows = window.__cdsExtensionArrows?.() ?? [];
        const interactive = document.querySelector('[data-testid="sequence-canvas-interactive"]');
        const rect = interactive?.getBoundingClientRect();
        return {
          reason,
          box,
          paint: window.__lastCanvasRenderTime,
          anchor: diagnostics?.viewportAnchor?.(),
          canvases,
          centerTarget: box
            ? document
                .elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)
                ?.getAttribute('data-testid')
            : null,
          arrows: arrows.map((arrow) => {
            const x = (rect?.left ?? 0) + arrow.x + arrow.width / 2;
            const y = (rect?.top ?? 0) + arrow.y + arrow.height / 2;
            return {
              ...arrow,
              pointerTarget: document.elementFromPoint(x, y)?.getAttribute('data-testid'),
              hit: diagnostics?.hitTargetAt?.(x, y),
            };
          }),
        };
      },
      { reason, box }
    )
    .catch((error) => ({ reason, error: String(error) }));
  arrowSceneSamples.push(sample);
  if (arrowSceneSamples.length > 100) arrowSceneSamples.shift();
}

async function runnerBounds(page: Page): Promise<number[][]> {
  return page.evaluate(
    ([documentId, name]) =>
      (window.__test?.getSequenceAnnotations?.(documentId) ?? [])
        .filter((annotation) => annotation.name === name)
        .map((annotation) => [annotation.start, annotation.end]),
    [openedDocumentId(page), CDS_NAME] as const
  );
}

function arrows(page: Page): Promise<ArrowSnapshot[]> {
  return page.evaluate(() => window.__cdsExtensionArrows?.() ?? []);
}

async function arrowLabels(page: Page): Promise<string[]> {
  return (await arrows(page))
    .filter((arrow) => arrow.cdsKey.startsWith(CDS_NAME))
    .map((arrow) => `${arrow.direction}/${arrow.kind}@${arrow.anchorBp}`)
    .sort();
}

function findCanvas(page: Page): Promise<CanvasBox | null> {
  return page.evaluate(() => {
    const canvas = document.querySelector('[data-testid="sequence-canvas-interactive"]');
    if (!canvas?.parentElement) return null;
    const rect = canvas.getBoundingClientRect();
    const clip = canvas.parentElement.getBoundingClientRect();
    const width = Math.min(rect.right, clip.right) - Math.max(rect.left, clip.left);
    const height = Math.min(rect.bottom, clip.bottom) - Math.max(rect.top, clip.top);
    if (width <= 300 || height <= 300) return null;
    return { x: rect.x, y: rect.y, width, height };
  });
}

async function openOriginSpanFixture(page: Page): Promise<CanvasBox> {
  await page.addInitScript(() => {
    window.__enableDiag = true;
  });
  await page.waitForFunction(
    () =>
      Boolean(
        window.__scenarios?.applyScenarioDev && window.__scenarios?.cdsExtensionOriginSpanScenario
      ),
    undefined,
    { timeout: 60_000 }
  );

  for (let attempt = 0; attempt < 5; attempt++) {
    const applied = await page.evaluate(async () => {
      try {
        const scenarios = window.__scenarios!;
        await scenarios.applyScenarioDev(scenarios.cdsExtensionOriginSpanScenario());
        return 'ok';
      } catch (error) {
        return `threw: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`;
      }
    });
    expect(applied, 'the scenario bridge should accept this profile').toBe('ok');

    const painted = await page
      .waitForFunction(
        () =>
          (() => {
            const element = document.querySelector('[data-testid="sequence-canvas-interactive"]');
            const rect = element?.parentElement?.getBoundingClientRect();
            return rect && rect.width > 300 && rect.height > 300;
          })(),
        undefined,
        { timeout: 20_000 }
      )
      .then(() => true)
      .catch(() => false);
    if (painted) {
      const box = await findCanvas(page);
      if (box) {
        await bindOpenedDocument(page);
        return box;
      }
    }
  }
  throw new Error('the sequence canvas never painted after applying the origin-span fixture');
}

function renderState(page: Page): Promise<{ paint: number; arrows: string }> {
  return page.evaluate(() => ({
    paint: window.__lastCanvasRenderTime ?? 0,
    arrows: (window.__cdsExtensionArrows?.() ?? [])
      .map((arrow) => `${arrow.cdsKey}@${arrow.anchorBp}:${Math.round(arrow.y)}`)
      .join('|'),
  }));
}

async function settleArrows(
  page: Page,
  before: { paint: number; arrows: string },
  timeout = 8_000
): Promise<boolean> {
  return page
    .waitForFunction(
      ([needed, paintedBefore]) => {
        if ((window.__lastCanvasRenderTime ?? 0) <= (paintedBefore as number)) return false;
        const signature = (window.__cdsExtensionArrows?.() ?? [])
          .map((arrow) => `${arrow.cdsKey}@${arrow.anchorBp}:${Math.round(arrow.y)}`)
          .join('|');
        const state = window.__arrowSettle;
        if (!state || state.seen !== signature) {
          window.__arrowSettle = { seen: signature, runs: 1 };
          return false;
        }
        state.runs += 1;
        return state.runs >= (needed as number);
      },
      [2, before.paint] as [number, number],
      { polling: 100, timeout }
    )
    .then(() => true)
    .catch(() => false);
}

async function scrollSequenceBy(
  page: Page,
  box: CanvasBox,
  deltaY: number,
  steps: number
): Promise<boolean> {
  const before = await renderState(page);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.getByTestId('sequence-scroll-container').evaluate((element, distance) => {
    element.scrollTop += distance;
    element.dispatchEvent(new Event('scroll'));
  }, deltaY * steps);
  const drew = await settleArrows(page, before);
  await captureArrowScene(page, `scroll:${deltaY}x${steps}`, box);
  return drew;
}

const COMFORTABLE_TOP = 200;

async function sweepToArrow(
  page: Page,
  box: CanvasBox,
  match: (arrow: ArrowSnapshot) => boolean,
  bottomMargin: number
): Promise<ArrowSnapshot | undefined> {
  const comfortable = (arrow: ArrowSnapshot): boolean =>
    arrow.y > COMFORTABLE_TOP && arrow.y < box.height - bottomMargin;
  const nudgeStride = Math.max(
    24,
    Math.min(180, Math.floor((box.height - bottomMargin - COMFORTABLE_TOP) / 2))
  );
  const stride = Math.max(240, Math.round(box.height * 0.6));
  const deadline = Date.now() + 90_000;

  await scrollSequenceBy(page, box, -4000, 15);

  let stalled = 0;
  for (let travel = 0; travel < 24 && stalled < 2 && Date.now() < deadline; travel++) {
    if ((await arrows(page)).some(match)) break;
    stalled = (await scrollSequenceBy(page, box, stride, 1)) ? 0 : stalled + 1;
  }

  stalled = 0;
  for (let nudge = 0; nudge < 30 && stalled < 2 && Date.now() < deadline; nudge++) {
    const current = (await arrows(page)).filter(match);
    const found = current.find(comfortable);
    if (found) return found;
    const target = current[0];
    const drew = await scrollSequenceBy(
      page,
      box,
      target && target.y <= COMFORTABLE_TOP ? -nudgeStride : nudgeStride,
      1
    );
    stalled = drew ? 0 : stalled + 1;
  }
  return undefined;
}

async function scrollToArrow(
  page: Page,
  box: CanvasBox,
  match: (arrow: ArrowSnapshot) => boolean
): Promise<ArrowSnapshot | undefined> {
  return sweepToArrow(page, box, (arrow) => arrow.cdsKey.startsWith(CDS_NAME) && match(arrow), 240);
}

async function scrollToArrowIn(
  page: Page,
  box: CanvasBox,
  match: (arrow: ArrowSnapshot) => boolean
): Promise<ArrowSnapshot | undefined> {
  return sweepToArrow(page, box, match, 260);
}

async function clickArrow(page: Page, box: CanvasBox, arrow: ArrowSnapshot): Promise<void> {
  const sameArrow = (candidate: ArrowSnapshot) =>
    candidate.cdsKey === arrow.cdsKey &&
    candidate.direction === arrow.direction &&
    candidate.kind === arrow.kind &&
    candidate.anchorBp === arrow.anchorBp;
  let pointerSettled = false;
  for (let correction = 0; correction < 4 && !pointerSettled; correction++) {
    const current = (await arrows(page)).find(sameArrow);
    expect(current, 'the same presented CDS arrow must remain available').toBeTruthy();
    const liveBox = await findCanvas(page);
    expect(liveBox, 'the arrow must belong to a reachable interaction canvas').not.toBeNull();
    const x = liveBox!.x + current!.x + current!.width / 2;
    const y = liveBox!.y + current!.y + current!.height / 2;
    const before = await renderState(page);
    const activeBefore = await page.evaluate(() => window.__cdsExtensionActive?.() ?? null);
    await page.mouse.move(x, y);
    const activeAfter = await page.evaluate(() => window.__cdsExtensionActive?.() ?? null);
    if (
      activeBefore?.cdsKey !== activeAfter?.cdsKey ||
      activeBefore?.direction !== activeAfter?.direction
    )
      await settleArrows(page, before, 10_000);
    const presented = (await arrows(page)).find(sameArrow);
    const presentedBox = await findCanvas(page);
    pointerSettled = Boolean(
      presented &&
      presentedBox &&
      Math.abs(presentedBox.x + presented.x + presented.width / 2 - x) <= 1 &&
      Math.abs(presentedBox.y + presented.y + presented.height / 2 - y) <= 1 &&
      presented.x >= 0 &&
      presented.x + presented.width <= presentedBox.width &&
      presented.y >= 0 &&
      presented.y + presented.height <= presentedBox.height
    );
  }
  expect(pointerSettled, 'the pointer must reach the current presented arrow before pressing').toBe(
    true
  );
  const beforeDraft = await renderState(page);
  await page.mouse.down();
  await page.mouse.up();
  await page.mouse.move(box.x + 12, box.y + 12);
  await settleArrows(page, beforeDraft, 15_000);
}

test.describe('incomplete-CDS extension across the origin', () => {
  test('offers a 3-prime arrow on a CDS ending at the last base, fully on screen', async ({
    page,
  }) => {
    test.setTimeout(180_000);
    const box = await openOriginSpanFixture(page);
    await expect.poll(() => runnerBounds(page), { timeout: 30_000 }).toEqual([[2569, 2686]]);

    const threePrime = await scrollToArrow(
      page,
      box,
      (arrow) => arrow.direction === 'three-prime' && arrow.kind === 'extend'
    );
    expect(
      threePrime,
      "the 3' end has no stop codon and its frame finishes past the origin, so it must offer an arrow"
    ).toBeTruthy();

    expect(threePrime!.anchorBp).toBe(LAST_BASE_INDEX);

    expect(
      threePrime!.x + threePrime!.width,
      'the whole arrow must stay inside the canvas so all of it is clickable'
    ).toBeLessThanOrEqual(box.width);
    expect(threePrime!.x).toBeGreaterThanOrEqual(0);

    await expect
      .poll(async () =>
        (await arrowLabels(page)).filter((label) => label.startsWith('three-prime/'))
      )
      .toEqual(['three-prime/extend@2685']);
    const fivePrime = await scrollToArrow(
      page,
      box,
      (arrow) => arrow.direction === 'five-prime' && arrow.kind === 'extend'
    );
    expect(
      fivePrime,
      "the 5' end starts with AGT and must offer a reachable extension"
    ).toBeTruthy();
    expect(fivePrime!.anchorBp).toBe(2568);
    expect(fivePrime!.x).toBeGreaterThanOrEqual(0);
    expect(fivePrime!.x + fivePrime!.width).toBeLessThanOrEqual(box.width);
    await expect
      .poll(async () =>
        (await arrowLabels(page)).filter((label) => label.startsWith('five-prime/'))
      )
      .toEqual(['five-prime/extend@2568']);
  });

  test('saves an origin-spanning CDS and then leaves it alone', async ({ page }) => {
    test.setTimeout(240_000);
    const box = await openOriginSpanFixture(page);
    await expect.poll(() => runnerBounds(page), { timeout: 30_000 }).toEqual([[2569, 2686]]);

    const threePrime = await scrollToArrow(
      page,
      box,
      (arrow) => arrow.direction === 'three-prime' && arrow.kind === 'extend'
    );
    expect(threePrime, "the 3' extend arrow should be reachable").toBeTruthy();
    await clickArrow(page, box, threePrime!);

    const seenAfterClick = new Set<string>();
    for (let sweep = 0, stalled = 0; sweep < 40 && stalled < 2; sweep++) {
      for (const label of await arrowLabels(page)) seenAfterClick.add(label);
      if (seenAfterClick.has('three-prime/undo@1')) break;
      stalled = (await scrollSequenceBy(page, box, 700, 1)) ? 0 : stalled + 1;
    }
    expect(
      [...seenAfterClick].sort(),
      `the drafted 3' end should show an undo arrow at the wrapped end; saw: ${[...seenAfterClick].sort().join(', ') || 'nothing'}`
    ).toEqual(expect.arrayContaining(['three-prime/undo@1']));

    const saved = await page.evaluate(() => {
      const button = Array.from(document.querySelectorAll('button')).find(
        (element) => (element.textContent || '').trim() === 'Save'
      );
      if (!button) return false;
      button.click();
      return true;
    });
    expect(saved, 'clicking the arrow should have opened the draft in the drawer').toBe(true);

    await expect
      .poll(() => runnerBounds(page), { timeout: 15_000, message: 'the saved CDS should wrap' })
      .toEqual([[2569, 2]]);

    await page.keyboard.press('Escape');
    await expect
      .poll(
        () =>
          page.evaluate(() =>
            Array.from(document.querySelectorAll('button')).some(
              (element) => (element.textContent || '').trim() === 'Save'
            )
          ),
        { timeout: 10_000 }
      )
      .toBe(false);

    const paintedBases = new Set<number>();
    const pieces = new Set<string>();
    for (let sweep = 0, stalled = 0; sweep < 150 && stalled < 2; sweep++) {
      for (const cell of await page.evaluate(() => window.__canvasTranslationCells?.() ?? [])) {
        if (cell.startPos !== 2685 || cell.endPos !== 1) continue;
        pieces.add(`${cell.visibleStart}-${cell.visibleEnd}`);
        let base = cell.visibleStart;
        for (let step = 0; step < 3; step++) {
          paintedBases.add(base);
          if (base === cell.visibleEnd) break;
          base = (base + 1) % 2686;
        }
      }
      if (paintedBases.has(2685) && paintedBases.has(0) && paintedBases.has(1)) break;
      stalled = (await scrollSequenceBy(page, box, 800, 1)) ? 0 : stalled + 1;
    }
    expect(
      [...paintedBases].sort((a, b) => a - b),
      `every base of the stop codon straddling the origin must be painted. ` +
        `T is base 2685 and GA are bases 0 and 1. Pieces drawn: ${[...pieces].sort().join(', ') || 'none'}`
    ).toEqual(expect.arrayContaining([0, 1, 2685]));

    await page.keyboard.press('Escape');
    const afterSaveBox = (await findCanvas(page)) ?? box;
    const afterSave = new Set<string>();
    await scrollSequenceBy(page, afterSaveBox, -4000, 15);
    for (let sweep = 0, stalled = 0; sweep < 40 && stalled < 2; sweep++) {
      for (const label of await arrowLabels(page)) afterSave.add(label);
      stalled = (await scrollSequenceBy(page, afterSaveBox, 700, 1)) ? 0 : stalled + 1;
    }
    expect(
      [...afterSave].filter((label) => label.startsWith('three-prime')),
      `a CDS that ends in TGA must not offer to extend its 3' end; saw: ${[...afterSave].sort().join(', ') || 'nothing'}`
    ).toEqual([]);
  });
});

test.describe('how far past the origin an extension reaches', () => {
  const cases = [
    {
      title: 'a stop just past the origin, with the join between codons',
      factory: 'cdsExtensionStopJustPastOriginScenario',
      before: [151, 300],
      after: [151, 9],
    },
    {
      title: 'a stop a hundred codons past the origin',
      factory: 'cdsExtensionStopFarPastOriginScenario',
      before: [400, 900],
      after: [400, 303],
    },
  ] as const;

  for (const subject of cases) {
    test(subject.title, async ({ page }) => {
      test.setTimeout(180_000);
      await page.addInitScript(() => {
        window.__enableDiag = true;
      });
      await page.waitForFunction(() => Boolean(window.__scenarios?.applyScenarioDev), undefined, {
        timeout: 60_000,
      });

      let box: CanvasBox | null = null;
      for (let attempt = 0; attempt < 5 && !box; attempt++) {
        await page.evaluate(async (factory) => {
          const scenarios = window.__scenarios as unknown as Record<string, () => unknown> & {
            applyScenarioDev: (scenario: unknown) => void | Promise<void>;
          };
          await scenarios.applyScenarioDev(scenarios[factory]());
        }, subject.factory);
        await page
          .waitForFunction(
            () =>
              (() => {
                const element = document.querySelector(
                  '[data-testid="sequence-canvas-interactive"]'
                );
                const rect = element?.parentElement?.getBoundingClientRect();
                return rect && rect.width > 300 && rect.height > 300;
              })(),
            undefined,
            { timeout: 20_000 }
          )
          .catch(() => undefined);
        box = await findCanvas(page);
      }
      expect(box, 'the fixture should paint').not.toBeNull();
      await bindOpenedDocument(page);

      const bounds = () =>
        page.evaluate(
          (documentId) =>
            (window.__test?.getSequenceAnnotations?.(documentId) ?? []).map((a) => [
              a.start,
              a.end,
            ]),
          openedDocumentId(page)
        );
      await expect.poll(bounds, { timeout: 30_000 }).toEqual([[...subject.before]]);

      const isTarget = (a: ArrowSnapshot) => a.direction === 'three-prime' && a.kind === 'extend';
      let drawerOpen = false;
      for (let attempt = 0; attempt < 4 && !drawerOpen; attempt++) {
        const threePrime = await scrollToArrowIn(page, box!, isTarget);
        expect(threePrime, "the 3' end should offer an arrow").toBeTruthy();
        await clickArrow(page, box!, threePrime!);
        drawerOpen = await page
          .waitForFunction(
            () =>
              Array.from(document.querySelectorAll('button')).some(
                (element) => (element.textContent || '').trim() === 'Save'
              ),
            undefined,
            { timeout: 5_000, polling: 100 }
          )
          .then(() => true)
          .catch(() => false);
      }

      expect(drawerOpen, 'clicking the arrow should open the draft in the drawer').toBe(true);
      await page.evaluate(() => {
        const buttons = Array.from(document.querySelectorAll('button')).filter(
          (element) => (element.textContent || '').trim() === 'Save'
        );
        buttons[buttons.length - 1].click();
      });

      await expect
        .poll(bounds, {
          timeout: 20_000,
          message: `the saved CDS should reach its stop at ${subject.after.join('..')}`,
        })
        .toEqual([[...subject.after]]);
    });
  }
});
