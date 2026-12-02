import type { ActiveMolstarViewer } from '../../page/public/embeds/structure3d/viewerCache';
import { throwStructureError } from './errors';

export const MAX_SCREENSHOT_BYTES = 500 * 1024;
export const MAX_SCREENSHOT_DIMENSION = 1024;
export const AGENT_REVIEW_SCREENSHOT_DIMENSION = 768;
export const SCREENSHOT_RETRY_SCALE = 0.5;

type ScreenshotHelperLike = {
  getImageDataUri: () => Promise<string> | string;
  getSizeAndViewport?: () => { width: number; height: number; viewport?: unknown };
  values?: Record<string, unknown>;
  behaviors?: {
    values?: {
      next?: (value: Record<string, unknown>) => void;
    };
  };
};

function imageBytesFromBase64(data: string): number {
  const padding = data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0;
  return Math.floor((data.length * 3) / 4) - padding;
}

export function parseScreenshotDataUri(dataUri: string, viewerId: string) {
  const match = /^data:([^;]+);base64,(.+)$/.exec(dataUri);
  if (!match) {
    throwStructureError('RENDER_ERROR', 'Mol* screenshot did not return a base64 data URI.', {
      viewerId,
    });
  }

  const [, mimeType, data] = match;
  return {
    mimeType,
    data,
    byteLength: imageBytesFromBase64(data),
  };
}

function fitScreenshotSize(width: number, height: number, scale: number) {
  const safeWidth = Number.isFinite(width) && width > 0 ? width : MAX_SCREENSHOT_DIMENSION;
  const safeHeight = Number.isFinite(height) && height > 0 ? height : MAX_SCREENSHOT_DIMENSION;
  const maxDimension = Math.max(safeWidth, safeHeight);
  const capScale = Math.min(1, MAX_SCREENSHOT_DIMENSION / maxDimension);
  return {
    width: Math.max(1, Math.floor(safeWidth * capScale * scale)),
    height: Math.max(1, Math.floor(safeHeight * capScale * scale)),
  };
}

function canvasScreenshotDataUri(
  canvas: HTMLCanvasElement,
  target: { width: number; height: number }
): string {
  if (canvas.width === target.width && canvas.height === target.height) {
    return canvas.toDataURL('image/png');
  }

  const output = document.createElement('canvas');
  output.width = target.width;
  output.height = target.height;
  const context = output.getContext('2d');
  if (!context) {
    throwStructureError('RENDER_ERROR', 'Could not create screenshot canvas context.');
  }
  context.drawImage(canvas, 0, 0, target.width, target.height);
  return output.toDataURL('image/png');
}

export async function screenshotDataUri(
  active: ActiveMolstarViewer,
  scale = 1
): Promise<{ dataUri: string; width: number | null; height: number | null; downscaled: boolean }> {
  active.plugin.canvas3d?.commit(true);
  const helper = active.plugin.helpers.viewportScreenshot as ScreenshotHelperLike | undefined;
  if (helper) {
    const viewport = helper.getSizeAndViewport?.();
    if (viewport && helper.behaviors?.values?.next) {
      const side = Math.max(1, Math.floor(AGENT_REVIEW_SCREENSHOT_DIMENSION * scale));
      const target = { width: side, height: side };
      const originalValues = helper.values;
      const nextValues = {
        ...(originalValues ?? {}),
        resolution: { name: 'custom', params: target },
        format: { name: 'png', params: {} },
      };
      helper.behaviors.values.next(nextValues);
      try {
        return {
          dataUri: await helper.getImageDataUri(),
          width: target.width,
          height: target.height,
          downscaled: scale < 1 || target.width < viewport.width || target.height < viewport.height,
        };
      } finally {
        if (originalValues) {
          helper.behaviors.values.next(originalValues);
        }
      }
    }

    return {
      dataUri: await helper.getImageDataUri(),
      width: null,
      height: null,
      downscaled: scale < 1,
    };
  }

  const canvas = active.container.querySelector('canvas');
  if (canvas instanceof HTMLCanvasElement) {
    const target = fitScreenshotSize(canvas.width, canvas.height, scale);
    return {
      dataUri: canvasScreenshotDataUri(canvas, target),
      width: target.width,
      height: target.height,
      downscaled: scale < 1 || target.width < canvas.width || target.height < canvas.height,
    };
  }

  throwStructureError('RENDER_ERROR', 'Mol* screenshot helper is unavailable.', {
    viewerId: active.structureKey,
  });
}
