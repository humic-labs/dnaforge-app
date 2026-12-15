import sharp from 'sharp';

export type NativeSelectionGreenStats = {
  width: number;
  height: number;
  count: number;
  bounds: { minX: number; minY: number; maxX: number; maxY: number } | null;
  dominantColors: Array<{ rgb: string; count: number }>;
};

export async function nativeSelectionGreenPixelStats(
  png: Buffer
): Promise<NativeSelectionGreenStats> {
  const { data, info } = await sharp(png).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  let count = 0;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  const colors = new Map<string, number>();
  for (let offset = 0; offset < data.length; offset += 4) {
    const r = data[offset] ?? 0;
    const g = data[offset + 1] ?? 0;
    const b = data[offset + 2] ?? 0;
    const a = data[offset + 3] ?? 0;
    if (a <= 8 || r > 32 || g < 180 || b > 32 || g - r < 140 || g - b < 140) continue;
    const pixelIndex = offset / 4;
    const x = pixelIndex % info.width;
    const y = Math.floor(pixelIndex / info.width);
    count += 1;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
    const rgb = `${r},${g},${b}`;
    colors.set(rgb, (colors.get(rgb) ?? 0) + 1);
  }
  return {
    width: info.width,
    height: info.height,
    count,
    bounds: count > 0 ? { minX, minY, maxX, maxY } : null,
    dominantColors: [...colors.entries()]
      .sort((left, right) => right[1] - left[1])
      .slice(0, 8)
      .map(([rgb, colorCount]) => ({ rgb, count: colorCount })),
  };
}
