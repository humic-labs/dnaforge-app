import { expect, type Page } from '@playwright/test';

interface OrfCanvasCandidate {
  x: number;
  y: number;
  bp: number;
}

export async function openOrfContextMenuAtBp(
  page: Page,
  targetBp: number
): Promise<OrfCanvasCandidate> {
  await page.waitForFunction(
    () =>
      typeof (
        window as unknown as {
          __test?: { workspaceViewer?: { scrollToBp?: unknown } };
          __harnessAnchor?: { zoomBpAt?: unknown };
        }
      ).__test?.workspaceViewer?.scrollToBp === 'function' &&
      typeof (
        window as unknown as {
          __harnessAnchor?: { zoomBpAt?: unknown };
        }
      ).__harnessAnchor?.zoomBpAt === 'function'
  );

  await page.evaluate((bp) => {
    (
      window as unknown as {
        __test: { workspaceViewer: { scrollToBp: (position: number) => void } };
      }
    ).__test.workspaceViewer.scrollToBp(bp);
  }, targetBp);

  const interactive = page.getByTestId('sequence-canvas-interactive');
  await expect(interactive).toBeVisible();

  const readCandidates = () =>
    page.evaluate((bp) => {
      const canvas = document.querySelector<HTMLCanvasElement>(
        '[data-testid="sequence-canvas-interactive"]'
      );
      const anchor = (
        window as unknown as {
          __harnessAnchor?: {
            zoomBpAt?: (clientX: number, clientY: number) => number | null;
          };
        }
      ).__harnessAnchor;
      if (!canvas || !anchor?.zoomBpAt) return [];

      const rect = canvas.getBoundingClientRect();
      const matches: OrfCanvasCandidate[] = [];
      for (let y = 4; y <= rect.height - 4; y += 4) {
        let best: OrfCanvasCandidate | null = null;
        let bestDelta = Number.POSITIVE_INFINITY;
        for (let x = 4; x <= rect.width - 4; x += 2) {
          const resolvedBp = anchor.zoomBpAt(rect.left + x, rect.top + y);
          if (resolvedBp === null) continue;
          const delta = Math.abs(resolvedBp - bp);
          if (delta >= bestDelta) continue;
          best = { x, y, bp: resolvedBp };
          bestDelta = delta;
          if (delta === 0) break;
        }
        if (best && bestDelta <= 1) matches.push(best);
      }
      return matches;
    }, targetBp);

  await expect
    .poll(async () => (await readCandidates()).length, {
      timeout: 10_000,
      message: `live Canvas2D layout never exposed bp ${targetBp}`,
    })
    .toBeGreaterThan(0);
  const candidates = await readCandidates();

  for (const candidate of candidates) {
    await interactive.click({
      position: { x: candidate.x, y: candidate.y },
      button: 'right',
      force: true,
    });
    const menuOpened = await expect
      .poll(() => page.locator('text=/Add ORF as CDS/').isVisible(), {
        timeout: 300,
        intervals: [25, 50, 100],
      })
      .toBe(true)
      .then(() => true)
      .catch(() => false);
    if (menuOpened) {
      return candidate;
    }
    await page.keyboard.press('Escape');
  }

  throw new Error(
    `no ORF context-menu target found at bp ${targetBp} across ${candidates.length} live-layout candidates`
  );
}
