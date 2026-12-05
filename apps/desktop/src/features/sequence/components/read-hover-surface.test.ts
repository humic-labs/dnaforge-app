// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest';
import {
  createReadHoverSurface,
  readHoverCrop,
  readHoverLayoutScale,
  READ_HOVER_FILTERS,
  READ_SELECTION_FILTERS,
} from './read-hover-surface';

const bounds = { left: 32, top: 16, width: 256, height: 160 };
const read = { left: 83.296875, top: 82.6875, width: 26.546875, height: 2.390625 };

function setupPaint(alpha = false, scale = 1) {
  const source = document.createElement('canvas');
  source.width = bounds.width * scale;
  source.height = bounds.height * scale;
  vi.spyOn(source, 'ownerDocument', 'get').mockReturnValue({
    defaultView: { devicePixelRatio: scale },
  } as Document);
  vi.spyOn(source, 'getBoundingClientRect').mockReturnValue(
    DOMRect.fromRect({
      x: bounds.left,
      y: bounds.top,
      width: bounds.width,
      height: bounds.height,
    })
  );
  vi.spyOn(source, 'getContext').mockReturnValue({
    getContextAttributes: () => ({ alpha }),
  } as WebGL2RenderingContext);
  const scratch = document.createElement('canvas');
  const drawImage = vi.fn();
  vi.spyOn(scratch, 'getContext').mockReturnValue({
    drawImage,
    getContextAttributes: () => ({ colorSpace: 'srgb' }),
  } as unknown as CanvasRenderingContext2D);
  const canvas = document.createElement('canvas');
  const gl = {
    COLOR_BUFFER_BIT: 0x4000,
    getExtension: () => null,
    createProgram: () => ({}),
    createShader: () => null,
    linkProgram: vi.fn(),
    getProgramParameter: () => true,
    getUniformLocation: vi.fn((_program: unknown, name: string) => name),
    useProgram: vi.fn(),
    createTexture: () => ({}),
    activeTexture: vi.fn(),
    bindTexture: vi.fn(),
    texParameteri: vi.fn(),
    getParameter: () => 4096,
    isContextLost: () => false,
    pixelStorei: vi.fn(),
    texImage2D: vi.fn(),
    texSubImage2D: vi.fn(),
    viewport: vi.fn(),
    uniform1f: vi.fn(),
    uniform1i: vi.fn(),
    uniform2f: vi.fn(),
    uniform4f: vi.fn(),
    clear: vi.fn(),
    drawArrays: vi.fn(),
  };
  vi.spyOn(canvas, 'getContext').mockReturnValue(gl as unknown as WebGL2RenderingContext);
  const surface = createReadHoverSurface({
    document: {
      createElement: vi.fn().mockReturnValueOnce(scratch).mockReturnValueOnce(canvas),
    } as unknown as Document,
    colorSpace: 'srgb',
    layoutScale: scale,
    viewportPixelWidth: 512,
  });
  if (!surface) throw new Error('Hover surface creation failed.');
  return { surface, source, scratch, drawImage, gl };
}

describe('read hover', () => {
  it('uses the actual device scale when the browser snaps fractional layout edges', () => {
    const css = { inlineSize: 708, blockSize: 550.5 };
    const pixels = { inlineSize: 708, blockSize: 551 };
    const canvas = { left: 268, top: 126.25, width: 708, height: 550.5 };
    expect(readHoverLayoutScale(canvas, css, pixels, 1)).toBe(1);
    expect(
      readHoverLayoutScale({ ...canvas, top: 126.5 }, css, { ...pixels, blockSize: 550 }, 1)
    ).toBe(1);
    expect(readHoverLayoutScale(canvas, css, { ...pixels, blockSize: 549 }, 1)).toBe(0);
  });

  it('retains a measured physical layout scale for an emulated viewport', () => {
    const css = { inlineSize: 256, blockSize: 160 };
    expect(readHoverLayoutScale(bounds, css, { inlineSize: 512, blockSize: 320 }, 1.25)).toBe(2);
  });

  it('captures a small aligned patch for a fractional read', () => {
    const crop = readHoverCrop({ width: 320, height: 200 }, bounds, read, 2);
    expect(crop).toEqual({
      x: 4,
      y: 3,
      w: 33.125,
      h: 3.125,
      clipW: 34,
      clipH: 4,
      left: 100,
      top: 100,
      width: 40,
      height: 10,
      scale: 1.25,
      presentedWidth: 320,
      presentedHeight: 200,
    });
  });

  it('clips the last device pixel when the painted border exceeds its layer', () => {
    const crop = readHoverCrop(
      { width: 512, height: 320 },
      bounds,
      { left: 24.953125, top: 12.078125, width: 108.765625, height: 5.140625 },
      2
    );
    expect(crop).toMatchObject({ left: 50, top: 24, w: 218, h: 10, clipW: 217, clipH: 10 });
  });

  it('reads only visible pixels when the read extends beyond the map', () => {
    expect(
      readHoverCrop(
        { width: 256, height: 160 },
        bounds,
        { left: -10.796875, top: 155.25, width: 29.1875, height: 8.625 },
        2
      )
    ).toMatchObject({ left: 0, top: 155, width: 18, height: 5, x: -11 });
    expect(
      readHoverCrop({ width: 256, height: 160 }, bounds, { ...read, left: 270 }, 2)
    ).toBeNull();
  });

  it('keeps the native tint for subpixel map placement or an unavailable backing surface', () => {
    const backing = { width: 320, height: 200 };
    expect(readHoverCrop(backing, { ...bounds, left: 31.375 }, read, 2)).toBeNull();
    expect(readHoverCrop({ ...backing, width: 0 }, bounds, read, 2)).toBeNull();
    expect(readHoverCrop(backing, bounds, { ...read, width: Number.NaN }, 2)).toBeNull();
  });

  it.each([
    { top: 126.25, presentedHeight: 551, patchTop: 274 },
    { top: 126.5, presentedHeight: 550, patchTop: 273 },
    { top: 126.75, presentedHeight: 550, patchTop: 273 },
  ])(
    'uses the snapped canvas height at a CSS origin of $top',
    ({ top, presentedHeight, patchTop }) => {
      const crop = readHoverCrop(
        { width: 708, height: 551 },
        { left: 268, top, width: 708, height: 550.5 },
        { left: 339.296875, top: 273.4375, width: 26.546875, height: 2.390625 },
        1,
        1
      );
      expect(crop).toMatchObject({ top: patchTop, presentedHeight, presentedWidth: 708, scale: 1 });
    }
  );

  it('preserves the native filter for a texture resize beyond edge rounding', () => {
    expect(
      readHoverCrop({ width: 256, height: 160 }, { ...bounds, height: 158 }, read, 1, 1)
    ).toBeNull();
  });

  it('declines a browser without the requested color surface', () => {
    const getContext = vi.fn().mockReturnValue(null);
    const document = { createElement: () => ({ getContext }) } as unknown as Document;
    expect(
      createReadHoverSurface({
        document,
        colorSpace: 'display-p3',
        layoutScale: 2,
        viewportPixelWidth: 512,
      })
    ).toBeNull();
    expect(getContext).toHaveBeenCalledTimes(1);
  });

  it('keeps the native drawable allocated across different crops and samples current pixels', () => {
    const { surface, source, scratch, gl } = setupPaint();
    const canvas = surface.canvas;
    const resizeWidth = vi.spyOn(canvas, 'width', 'set');
    const resizeHeight = vi.spyOn(canvas, 'height', 'set');
    const first = { left: 80, top: 45, width: 24, height: 6 };
    const second = { left: 81, top: 46, width: 72, height: 12 };

    expect(surface.paint(source, first, 'light', 2)).toBe(true);
    expect(surface.paint(source, second, 'dark', 2)).toBe(true);
    expect(resizeWidth).not.toHaveBeenCalled();
    expect(resizeHeight).not.toHaveBeenCalled();
    expect([canvas.width, canvas.height]).toEqual([512, 150]);
    expect([scratch.width, scratch.height]).toEqual([300, 150]);
    expect(gl.viewport.mock.calls).toEqual([
      [0, 144, 24, 6],
      [0, 138, 72, 12],
    ]);
    expect(gl.uniform1f).toHaveBeenCalledWith('backingHeight', 150);
    expect(gl.texSubImage2D.mock.calls.map((args) => args.at(-1))).toEqual([source, source]);
    expect(gl.clear.mock.calls).toEqual([[gl.COLOR_BUFFER_BIT], [gl.COLOR_BUFFER_BIT]]);
    expect(canvas.style).toMatchObject({
      left: '81px',
      top: '46px',
      width: '512px',
      height: '150px',
    });
  });

  it('uses the current scratch crop for a transparent source and exact backing for a tall crop', () => {
    const { surface, source, scratch, drawImage, gl } = setupPaint(true);
    const canvas = surface.canvas;
    const tall = { left: 18, top: 0, width: 24, height: 155 };
    const short = { ...tall, height: 6 };

    expect(surface.paint(source, tall, 'light', 2)).toBe(true);
    expect([canvas.width, canvas.height]).toEqual([24, 155]);
    expect(drawImage).toHaveBeenLastCalledWith(source, 18, 0, 24, 155, 0, 0, 24, 155);
    expect(gl.clear).not.toHaveBeenCalled();

    expect(surface.paint(source, short, 'light', 2)).toBe(true);
    expect([canvas.width, canvas.height]).toEqual([512, 150]);
    expect([scratch.width, scratch.height]).toEqual([24, 6]);
    expect(drawImage).toHaveBeenLastCalledWith(source, 18, 0, 24, 6, 0, 0, 24, 6);
    expect(gl.texSubImage2D.mock.calls.map((args) => args.at(-1))).toEqual([scratch, scratch]);
    expect(gl.viewport.mock.calls).toEqual([
      [0, 0, 24, 155],
      [0, 144, 24, 6],
    ]);
  });

  it('preserves the exact drawable for a Retina crop with a fractional CSS origin', () => {
    const { surface, source, gl } = setupPaint(false, 2);
    const rect = { left: 80, top: 45, width: 24, height: 6 };

    expect(surface.paint(source, rect, 'light', 2)).toBe(true);
    expect([surface.canvas.width, surface.canvas.height]).toEqual([512, 150]);
    expect(surface.paint(source, { ...rect, left: 80.5 }, 'light', 2)).toBe(true);
    expect([surface.canvas.width, surface.canvas.height]).toEqual([48, 12]);
    expect(gl.viewport.mock.calls).toEqual([
      [0, 138, 48, 12],
      [0, 0, 48, 12],
    ]);
    expect(surface.canvas.style).toMatchObject({ left: '80.5px', width: '24px' });
  });

  it('keeps the original tint for hover and selection in both themes', () => {
    expect(READ_HOVER_FILTERS).toEqual({
      light: 'brightness(0.82) saturate(2)',
      dark: 'brightness(1.18)',
    });
    expect(READ_SELECTION_FILTERS).toEqual({
      light: READ_HOVER_FILTERS.light,
      dark: 'brightness(1.1)',
    });
  });
});
