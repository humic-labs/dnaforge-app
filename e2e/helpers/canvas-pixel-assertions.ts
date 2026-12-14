import { expect, type Page } from '@playwright/test';
import sharp from 'sharp';

export interface CanvasSample {
  total: number;

  nonBackground: number;

  avgLuminance: number;

  yellowishPixels: number;

  redGreenPixels: number;
  hash: number;

  opaquePixels: number;

  backingWidth: number;

  backingHeight: number;

  cssWidth: number;

  cssHeight: number;
}

export interface SampleOptions {
  bandTopY?: number;

  bandHeight?: number;

  background?: { r: number; g: number; b: number };

  tolerance?: number;

  canvasSelector?: string;
}

export const CAPTURE_TIMEOUT_MS = 10_000;
export const CAPTURE_ATTEMPTS = 2;

export async function withCaptureTimeout<T>(capture: Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${label} did not return within ${CAPTURE_TIMEOUT_MS} ms`)),
      CAPTURE_TIMEOUT_MS
    );
  });
  try {
    return await Promise.race([capture, expired]);
  } finally {
    clearTimeout(timer);
  }
}

export async function withCaptureRetry<T>(capture: () => Promise<T>): Promise<T> {
  let lastError: unknown;
  for (let attempt = 1; attempt <= CAPTURE_ATTEMPTS; attempt += 1) {
    try {
      return await capture();
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

async function captureDisplayedView(page: Page): Promise<Buffer> {
  return withCaptureRetry(async () => {
    const session = await page.context().newCDPSession(page);
    try {
      const captured = await withCaptureTimeout(
        session.send('Page.captureScreenshot', {
          format: 'png',
          fromSurface: false,
          captureBeyondViewport: false,
        }),
        'Page.captureScreenshot'
      );
      return Buffer.from(captured.data, 'base64');
    } finally {
      void session.detach().catch(() => undefined);
    }
  });
}

export async function sampleCanvasBand(
  page: Page,
  testid: string,
  options: SampleOptions = {}
): Promise<CanvasSample> {
  const bandTopY = options.bandTopY ?? 0;
  const bandHeight = options.bandHeight;
  const background = options.background ?? { r: 255, g: 255, b: 255 };
  const tolerance = options.tolerance ?? 4;
  const canvasSelector = options.canvasSelector ?? 'canvas';

  const presented = await page.evaluate(
    ({ testid, canvasSelector }) => {
      const root = document.querySelector(`[data-testid="${testid}"]`);
      const canvas = (
        root instanceof HTMLCanvasElement ? root : root?.querySelector(canvasSelector)
      ) as HTMLCanvasElement | null;
      if (!canvas) return null;

      if (canvas.dataset.renderer === 'webgl2') {
        if (canvas.dataset.renderStatus !== 'ready')
          throw new Error(
            `sampleCanvasBand: WebGL renderer is not ready (${canvas.dataset.renderStatus ?? 'pending'})`
          );
        if (root?.querySelector('[data-testid="sequence-render-error"]'))
          throw new Error('sampleCanvasBand: sequence renderer reports an error');
      } else if (canvas.getContext('2d')) return null;
      const rect = canvas.getBoundingClientRect();
      return {
        x: rect.left,
        y: rect.top,
        cssWidth: canvas.clientWidth,
        cssHeight: canvas.clientHeight,
        backingWidth: canvas.width,
        backingHeight: canvas.height,
        viewportWidth: innerWidth,
        viewportHeight: innerHeight,
      };
    },
    { testid, canvasSelector }
  );
  if (presented) {
    const x = Math.max(0, presented.x);
    const y = Math.max(0, presented.y + bandTopY);
    const width = Math.min(presented.x + presented.cssWidth, presented.viewportWidth) - x;
    const height =
      Math.min(
        presented.y + Math.min(presented.cssHeight, bandTopY + (bandHeight ?? presented.cssHeight)),
        presented.viewportHeight
      ) - y;
    if (width <= 0 || height <= 0)
      throw Error(`sampleCanvasBand: ${testid} has no presented pixels`);
    let screenshot: Buffer;
    if (process.platform === 'linux') {
      const view = sharp(await captureDisplayedView(page));
      const size = await view.metadata();
      if (!size.width || !size.height)
        throw Error(`sampleCanvasBand: ${testid} displayed view has no pixels`);
      const scaleX = size.width / presented.viewportWidth;
      const scaleY = size.height / presented.viewportHeight;
      const left = Math.max(0, Math.floor(x * scaleX));
      const top = Math.max(0, Math.floor(y * scaleY));
      const right = Math.min(size.width, Math.ceil((x + width) * scaleX));
      const bottom = Math.min(size.height, Math.ceil((y + height) * scaleY));
      screenshot = await view
        .extract({ left, top, width: right - left, height: bottom - top })
        .png()
        .toBuffer();
    } else {
      screenshot = await withCaptureRetry(() =>
        page.screenshot({ clip: { x, y, width, height }, timeout: CAPTURE_TIMEOUT_MS })
      );
    }
    const { data } = await sharp(screenshot)
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    let nonBackground = 0,
      yellowishPixels = 0,
      redGreenPixels = 0,
      opaquePixels = 0,
      lumSum = 0,
      hash = 0;
    for (let i = 0; i < data.length; i += 4) {
      const r = data[i],
        g = data[i + 1],
        b = data[i + 2],
        a = data[i + 3];
      if (a === 0) continue;
      opaquePixels++;
      if (
        Math.abs(r - background.r) > tolerance ||
        Math.abs(g - background.g) > tolerance ||
        Math.abs(b - background.b) > tolerance
      )
        nonBackground++;
      if (Math.abs(r - g) <= 8 && r > 200 && g > 200 && b < r - 15) yellowishPixels++;
      if (a > 30 && ((g > 100 && r < 60) || (r > 100 && g < 60))) redGreenPixels++;
      lumSum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
      if ((i & 15) === 0) hash = (hash * 31 + r * 13 + g * 7 + b * 3 + i) | 0;
    }
    const total = data.length / 4;
    return {
      total,
      nonBackground,
      yellowishPixels,
      redGreenPixels,
      opaquePixels,
      avgLuminance: total ? lumSum / total : 0,
      hash,
      backingWidth: presented.backingWidth,
      backingHeight: presented.backingHeight,
      cssWidth: presented.cssWidth,
      cssHeight: presented.cssHeight,
    };
  }

  return page.evaluate(
    ({ testid, bandTopY, bandHeight, background, tolerance, canvasSelector }) => {
      const root = document.querySelector(`[data-testid="${testid}"]`);
      if (!root) throw new Error(`sampleCanvasBand: no element with data-testid="${testid}"`);
      const canvas = (
        root instanceof HTMLCanvasElement ? root : root.querySelector(canvasSelector)
      ) as HTMLCanvasElement | null;
      if (!canvas) throw new Error(`sampleCanvasBand: no canvas under [data-testid="${testid}"]`);

      const cssWidth = canvas.clientWidth;
      const cssHeight = canvas.clientHeight;
      let sampleCanvas = canvas;
      let ctx = canvas.getContext('2d');
      if (!ctx) {
        const scratch = document.createElement('canvas');
        scratch.width = canvas.width;
        scratch.height = canvas.height;
        const scratchCtx = scratch.getContext('2d');
        if (!scratchCtx) {
          throw new Error('sampleCanvasBand: getContext("2d") returned null for scratch canvas');
        }
        try {
          scratchCtx.drawImage(canvas, 0, 0, scratch.width, scratch.height);
        } catch (error) {
          throw new Error(
            `sampleCanvasBand: could not copy non-2D canvas for sampling: ${
              error instanceof Error ? error.message : String(error)
            }`
          );
        }
        sampleCanvas = scratch;
        ctx = scratchCtx;
      }

      const scaleY = sampleCanvas.height / Math.max(1, cssHeight);

      const x = 0;
      const y = Math.max(0, Math.round(bandTopY * scaleY));
      const w = sampleCanvas.width;
      const h = Math.max(1, Math.round((bandHeight ?? cssHeight) * scaleY));
      const hClamped = Math.min(h, sampleCanvas.height - y);
      if (hClamped <= 0) {
        return {
          total: 0,
          nonBackground: 0,
          yellowishPixels: 0,
          redGreenPixels: 0,
          avgLuminance: 0,
          hash: 0,
          opaquePixels: 0,
          backingWidth: canvas.width,
          backingHeight: canvas.height,
          cssWidth,
          cssHeight,
        };
      }

      const { data } = ctx.getImageData(x, y, w, hClamped);
      let nonBackground = 0;
      let yellowishPixels = 0;
      let redGreenPixels = 0;
      let opaquePixels = 0;
      let lumSum = 0;
      let hash = 0;
      const total = data.length / 4;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i];
        const g = data[i + 1];
        const b = data[i + 2];
        const a = data[i + 3];
        if (a === 0) continue;
        opaquePixels++;
        if (
          Math.abs(r - background.r) <= tolerance &&
          Math.abs(g - background.g) <= tolerance &&
          Math.abs(b - background.b) <= tolerance
          // eslint-disable-next-line no-empty
        ) {
        } else {
          nonBackground++;
        }

        if (Math.abs(r - g) <= 8 && r > 200 && g > 200 && b < r - 15) {
          yellowishPixels++;
        }
        if (a > 30 && ((g > 100 && r < 60) || (r > 100 && g < 60))) redGreenPixels++;
        lumSum += 0.2126 * r + 0.7152 * g + 0.0722 * b;
        if ((i & 15) === 0) {
          hash = (hash * 31 + r * 13 + g * 7 + b * 3 + i) | 0;
        }
      }

      return {
        total,
        nonBackground,
        avgLuminance: total > 0 ? lumSum / total : 0,
        yellowishPixels,
        redGreenPixels,
        hash,
        opaquePixels,
        backingWidth: canvas.width,
        backingHeight: canvas.height,
        cssWidth,
        cssHeight,
      };
    },
    { testid, bandTopY, bandHeight, background, tolerance, canvasSelector }
  );
}

export async function assertCanvasHasContent(
  page: Page,
  testid: string,
  options: SampleOptions & { minNonBackground?: number } = {}
): Promise<CanvasSample> {
  const sample = await sampleCanvasBand(page, testid, options);
  const min = options.minNonBackground ?? 100;
  const diag =
    `canvas=${sample.backingWidth}×${sample.backingHeight} (css ${sample.cssWidth}×${sample.cssHeight}), ` +
    `opaque=${sample.opaquePixels}/${sample.total}, ` +
    `nonBackground=${sample.nonBackground}, ` +
    `avgLuminance=${sample.avgLuminance.toFixed(1)}`;

  expect(
    sample.backingWidth,
    `assertCanvasHasContent(${testid}): canvas backing is browser-default 300px ` +
      `wide — draw() never ran. ${diag}`
  ).not.toBe(300);
  expect(
    sample.backingHeight,
    `assertCanvasHasContent(${testid}): canvas backing is browser-default 150px ` +
      `tall — draw() never ran. ${diag}`
  ).not.toBe(150);

  expect(
    sample.opaquePixels,
    `assertCanvasHasContent(${testid}): canvas is fully transparent — ` +
      `draw() may have run but produced no opaque pixels. ${diag}`
  ).toBeGreaterThan(0);

  expect(
    sample.nonBackground,
    `assertCanvasHasContent(${testid}): expected ≥ ${min} non-background px, ` +
      `got ${sample.nonBackground}. ${diag}`
  ).toBeGreaterThanOrEqual(min);

  return sample;
}

export async function assertCanvasHasContentEventually(
  page: Page,
  testid: string,
  options: SampleOptions & { minNonBackground?: number } = {},
  pollOptions: { timeout?: number } = {}
): Promise<CanvasSample> {
  const min = options.minNonBackground ?? 100;
  await expect
    .poll(
      async () => {
        try {
          const s = await sampleCanvasBand(page, testid, options);

          if (s.backingWidth === 300 && s.backingHeight === 150) return -1;
          if (s.opaquePixels <= 0) return 0;
          return s.nonBackground;
        } catch {
          return -1;
        }
      },
      { timeout: pollOptions.timeout ?? 30000 }
    )
    .toBeGreaterThanOrEqual(min);

  return assertCanvasHasContent(page, testid, options);
}

export function assertSamplesDiffer(before: CanvasSample, after: CanvasSample): void {
  expect(
    after.hash,
    `assertSamplesDiffer: identical pixel hashes (${before.hash}) — content did not change`
  ).not.toBe(before.hash);
}

export async function assertSelectionFillPresent(
  page: Page,
  testid: string,
  options: SampleOptions & { minYellowishPixels?: number } = {}
): Promise<CanvasSample> {
  const sample = await sampleCanvasBand(page, testid, options);
  const min = options.minYellowishPixels ?? 200;
  expect(
    sample.yellowishPixels,
    `assertSelectionFillPresent(${testid}): expected ≥ ${min} yellow-tinted px, got ${sample.yellowishPixels}`
  ).toBeGreaterThanOrEqual(min);
  return sample;
}

export async function assertNoSelectionFill(
  page: Page,
  testid: string,
  options: SampleOptions = {}
): Promise<CanvasSample> {
  const sample = await sampleCanvasBand(page, testid, options);
  expect(
    sample.yellowishPixels,
    `assertNoSelectionFill(${testid}): expected 0 yellow px, got ${sample.yellowishPixels}`
  ).toBeLessThan(50);
  return sample;
}
