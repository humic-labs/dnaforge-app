import type { CDPSession, Locator } from '@playwright/test';
import sharp from 'sharp';

type ElementScreenshotPaintDiagnostic =
  | {
      capture: 'failed';
      captureError: string;
      painted: false;
      uniqueColors: 0;
      nonWhitePixels: 0;
    }
  | {
      capture: 'captured';
      captureError: null;
      painted: boolean;
      uniqueColors: number;
      nonWhitePixels: number;
    };

// Element screenshots first wait for fonts, which can take a slow runner past half a second.
const CAPTURE_TIMEOUT_MS = 5_000;

export async function elementScreenshotPaintDiagnostic(
  locator: Pick<Locator, 'screenshot'>
): Promise<ElementScreenshotPaintDiagnostic> {
  let png: Buffer;
  try {
    png = await locator.screenshot({ timeout: CAPTURE_TIMEOUT_MS });
  } catch (error) {
    return {
      capture: 'failed',
      captureError: error instanceof Error ? error.message : String(error),
      painted: false,
      uniqueColors: 0,
      nonWhitePixels: 0,
    };
  }
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const unique = new Set<string>();
  let nonWhitePixels = 0;
  const stride = Math.max(1, Math.floor((info.width * info.height) / 2500));
  for (let pixelIndex = 0; pixelIndex < info.width * info.height; pixelIndex += stride) {
    const offset = pixelIndex * 4;
    const r = data[offset] ?? 255;
    const g = data[offset + 1] ?? 255;
    const b = data[offset + 2] ?? 255;
    const a = data[offset + 3] ?? 255;
    unique.add(`${r},${g},${b},${a}`);
    if (a > 0 && (r < 245 || g < 245 || b < 245)) nonWhitePixels += 1;
  }
  return {
    capture: 'captured',
    captureError: null,
    painted: nonWhitePixels >= 3 && unique.size >= 2,
    uniqueColors: unique.size,
    nonWhitePixels,
  };
}

export async function presentedElementScreenshotPaintDiagnostic(
  session: Pick<CDPSession, 'send'>,
  frame: {
    clip: { x: number; y: number; width: number; height: number };
    viewport: { width: number; height: number };
  },
  platform: NodeJS.Platform = process.platform
): Promise<ElementScreenshotPaintDiagnostic> {
  return elementScreenshotPaintDiagnostic({
    screenshot: async ({ timeout = CAPTURE_TIMEOUT_MS } = {}) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const captured = await Promise.race([
          session.send('Page.captureScreenshot', {
            format: 'png',
            fromSurface: platform !== 'linux',
            captureBeyondViewport: false,
            optimizeForSpeed: true,
          }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error(`Presented-frame capture exceeded ${timeout} ms`)),
              timeout
            );
          }),
        ]);
        const view = sharp(Buffer.from(captured.data, 'base64'));
        const size = await view.metadata();
        if (!size.width || !size.height || frame.viewport.width <= 0 || frame.viewport.height <= 0)
          throw new Error('Displayed view has no measurable pixels');
        const scaleX = size.width / frame.viewport.width;
        const scaleY = size.height / frame.viewport.height;
        const left = Math.max(0, Math.floor(frame.clip.x * scaleX));
        const top = Math.max(0, Math.floor(frame.clip.y * scaleY));
        const right = Math.min(size.width, Math.ceil((frame.clip.x + frame.clip.width) * scaleX));
        const bottom = Math.min(
          size.height,
          Math.ceil((frame.clip.y + frame.clip.height) * scaleY)
        );
        if (right <= left || bottom <= top) throw new Error('Element has no presented pixels');
        return await view
          .extract({ left, top, width: right - left, height: bottom - top })
          .png()
          .toBuffer();
      } finally {
        clearTimeout(timer);
      }
    },
  });
}
