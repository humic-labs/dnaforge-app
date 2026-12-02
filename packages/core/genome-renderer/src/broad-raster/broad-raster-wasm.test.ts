import { describe, expect, it } from 'vitest';

import { WasmBroadRasterizerV1 } from './broad-raster-wasm';

function encodeGlyph(startBp: number, endBp: number, halfH: number, color: readonly [number, number, number, number]): Uint8Array {
  const buffer = new ArrayBuffer(48);
  const view = new Float32Array(buffer);
  view[0] = 0;
  view[1] = startBp;
  view[2] = 0;
  view[3] = endBp;
  view[4] = 0;
  view[5] = halfH;
  view[6] = 0;
  view[7] = 0;
  view[8] = color[0];
  view[9] = color[1];
  view[10] = color[2];
  view[11] = color[3];
  return new Uint8Array(buffer);
}

function buildPayload(glyphCount: number, prefixes: readonly number[]): Uint8Array {
  const glyphBytes = glyphCount * 48;
  const payload = new Uint8Array(glyphBytes + prefixes.length * 4);
  for (let index = 0; index < glyphCount; index++) {
    payload.set(encodeGlyph(10, 90, 4, [1, 0, 0, 1]), index * 48);
  }
  const view = new DataView(payload.buffer);
  prefixes.forEach((value, index) => {
    view.setUint32(glyphBytes + index * 4, value, true);
  });
  return payload;
}

describe('WasmBroadRasterizerV1 safety and isolation', () => {
  it('returns typed errors instead of trapping on out-of-range roles and invalid prefixes', () => {
    const payload = buildPayload(1, [0, 1]);
    const rasterizer = new WasmBroadRasterizerV1(payload, 8, 8);
    try {
      expect(() =>
        rasterizer.rasterize({
          glyphs: { byteOffset: 0, count: 1 },
          lanePrefixes: { byteOffset: 48, count: 2 },
          partitions: [
            {
              firstInstance: 0,
              minStartBp: 0,
              maxEndBp: 100,
              lanePrefixOffset: 0,
              lanePrefixCount: 2,
            },
          ],
          maxPrimitiveSpanBp: 80,
          tileSpanBp: 100,
          nominalStartBp: 0,
          nominalEndBpExclusive: 100,
          firstLaneRow: 0,
          sourceLaneRowCount: 1,
          tilePhysicalWidthPx: 8,
          guardPx: 0,
          dpr: 1,
          laneRowStridePx: 8,
          laneRowTailGutterPx: 0,
          roles: new Uint8Array([9]),
        })
      ).toThrow(/role index is out of range/i);
    } finally {
      rasterizer.dispose();
    }

    const badPrefixPayload = buildPayload(1, [0, 5]);
    const badPrefixRasterizer = new WasmBroadRasterizerV1(badPrefixPayload, 8, 8);
    try {
      expect(() =>
        badPrefixRasterizer.rasterize({
          glyphs: { byteOffset: 0, count: 1 },
          lanePrefixes: { byteOffset: 48, count: 2 },
          partitions: [
            {
              firstInstance: 0,
              minStartBp: 0,
              maxEndBp: 100,
              lanePrefixOffset: 0,
              lanePrefixCount: 2,
            },
          ],
          maxPrimitiveSpanBp: 80,
          tileSpanBp: 100,
          nominalStartBp: 0,
          nominalEndBpExclusive: 100,
          firstLaneRow: 0,
          sourceLaneRowCount: 1,
          tilePhysicalWidthPx: 8,
          guardPx: 0,
          dpr: 1,
          laneRowStridePx: 8,
          laneRowTailGutterPx: 0,
        })
      ).toThrow(/glyph index is outside its section/i);
    } finally {
      badPrefixRasterizer.dispose();
    }
  });

  it('keeps pixels attached across concurrent allocations and rasterizer disposal', () => {
    const payload = buildPayload(1, [0, 1]);
    const rasterizer = new WasmBroadRasterizerV1(payload, 8, 8);
    const result = rasterizer.rasterize({
      glyphs: { byteOffset: 0, count: 1 },
      lanePrefixes: { byteOffset: 48, count: 2 },
      partitions: [
        {
          firstInstance: 0,
          minStartBp: 0,
          maxEndBp: 100,
          lanePrefixOffset: 0,
          lanePrefixCount: 2,
        },
      ],
      maxPrimitiveSpanBp: 80,
      tileSpanBp: 100,
      nominalStartBp: 0,
      nominalEndBpExclusive: 100,
      firstLaneRow: 0,
      sourceLaneRowCount: 1,
      tilePhysicalWidthPx: 8,
      guardPx: 0,
      dpr: 1,
      laneRowStridePx: 8,
      laneRowTailGutterPx: 0,
    });
    expect(result.wrotePixel).toBe(true);
    const pixels = rasterizer.pixels();
    const expected = pixels.slice();
    expect(expected.some((byte) => byte > 0)).toBe(true);

    const largeConcurrent = new WasmBroadRasterizerV1(new Uint8Array(4 * 1024 * 1024), 8, 8);
    largeConcurrent.dispose();
    rasterizer.dispose();

    expect(pixels.byteLength).toBe(8 * 8 * 4);
    expect(Array.from(pixels)).toEqual(Array.from(expected));
  });
});
