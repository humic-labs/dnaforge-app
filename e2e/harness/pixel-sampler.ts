import type { Page } from '@playwright/test';

export interface PixelChangeSample {
  t: number;
  hash: number;
  lum: number;
}

export async function startPixelSampler(page: Page): Promise<void> {
  await page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w: any = window;
    if (w.__pixSamplerRunning) return;
    w.__pixSamplerRunning = true;
    w.__pixChanges = [];
    w.__pixStopped = false;

    const SAMPLE_SIZE = 64;
    const scratch = document.createElement('canvas');
    scratch.width = SAMPLE_SIZE;
    scratch.height = SAMPLE_SIZE;
    const ctx = scratch.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
      w.__pixSamplerRunning = false;
      return;
    }

    const findContainer = () =>
      document.querySelector<HTMLElement>('[data-testid="sequence-scroll-container"]');
    const findAllCanvases = (): HTMLCanvasElement[] => {
      const c = findContainer();
      if (!c) return [];
      const rc = c.getBoundingClientRect();
      const result: HTMLCanvasElement[] = [];
      for (const cv of Array.from(document.querySelectorAll('canvas'))) {
        const r = cv.getBoundingClientRect();
        if (r.right < rc.left || r.left > rc.right || r.bottom < rc.top || r.top > rc.bottom)
          continue;
        if (r.width < 4 || r.height < 4) continue;
        result.push(cv as HTMLCanvasElement);
      }
      return result;
    };

    const hashCanvas = (cv: HTMLCanvasElement): { hash: number; lum: number } | null => {
      if (cv.width <= 0 || cv.height <= 0) return null;
      try {
        const srcW = cv.width;
        const srcH = cv.height;
        const srcX = 0;
        const srcY = 0;
        ctx.clearRect(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
        ctx.drawImage(cv, srcX, srcY, srcW, srcH, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
        const data = ctx.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE).data;
        let hash = 0x811c9dc5;
        let lumSum = 0;
        let lumN = 0;
        for (let i = 0; i < data.length; i += 4) {
          const r = data[i],
            g = data[i + 1],
            b = data[i + 2];
          lumSum += 0.299 * r + 0.587 * g + 0.114 * b;
          lumN++;
          hash ^= r;
          hash = (hash * 0x01000193) >>> 0;
          hash ^= g;
          hash = (hash * 0x01000193) >>> 0;
          hash ^= b;
          hash = (hash * 0x01000193) >>> 0;
        }
        return { hash, lum: lumN ? lumSum / lumN : 0 };
      } catch {
        return null;
      }
    };

    const lastHashes = new Map<HTMLCanvasElement, number>();
    w.__pixAll = [];
    const tick = () => {
      if (w.__pixStopped) return;
      const canvases = findAllCanvases();
      const allFrame: Array<{ ci: number; hash: number; lum: number }> = [];
      for (let i = 0; i < canvases.length; i++) {
        const cv = canvases[i];
        const h = hashCanvas(cv);
        if (!h) continue;
        allFrame.push({ ci: i, hash: h.hash, lum: +h.lum.toFixed(1) });
        const prev = lastHashes.get(cv);
        if (prev !== h.hash) {
          w.__pixChanges.push({
            t: +performance.now().toFixed(1),
            hash: h.hash,
            lum: +h.lum.toFixed(1),
            ci: i,
          });
          lastHashes.set(cv, h.hash);
        }
      }
      if (allFrame.length > 0) {
        w.__pixAll.push({ t: +performance.now().toFixed(1), canvases: allFrame });
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

export async function stopPixelSampler(page: Page): Promise<PixelChangeSample[]> {
  return page.evaluate(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const w: any = window;
    w.__pixStopped = true;
    w.__pixSamplerRunning = false;
    return w.__pixChanges ?? [];
  });
}
