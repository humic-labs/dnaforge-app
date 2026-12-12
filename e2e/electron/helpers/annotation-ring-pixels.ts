import sharp from 'sharp';

export type GenomeCircle = { center: { x: number; y: number }; radius: number };

export async function measureAnnotationRings(
  image: Buffer,
  circle: GenomeCircle,
  cssWidth: number
) {
  const { data, info } = await sharp(image)
    .resize({ width: Math.round(cssWidth) })
    .removeAlpha()
    .raw()
    .toBuffer({ resolveWithObject: true });
  const sectors = Array.from({ length: 16 }, (): number[] => []);
  const rulerPixels = sectors.map(() => 0);
  for (let y = 0; y < info.height; y++) {
    for (let x = 0; x < info.width; x++) {
      const i = (y * info.width + x) * info.channels;
      const red = data[i];
      const green = data[i + 1];
      const blue = data[i + 2];
      const annotation = blue - red > 45 && blue - green > 18;
      const neutral = red < 190 && Math.abs(blue - red) <= 25 && Math.abs(green - red) <= 20;
      if (!annotation && !neutral) continue;
      const dx = x - circle.center.x;
      const dy = y - circle.center.y;
      const radius = Math.hypot(dx, dy);
      if (!annotation && Math.abs(radius - circle.radius) > 3) continue;
      const angle = Math.atan2(dy, dx) + Math.PI;
      const sector = Math.floor((angle / (2 * Math.PI)) * sectors.length) % sectors.length;
      if (annotation) sectors[sector].push(radius);
      else rulerPixels[sector]++;
    }
  }
  const samples = sectors.map((distances) => {
    distances.sort((a, b) => a - b);
    return {
      pixels: distances.length,
      inner: distances[Math.floor(distances.length * 0.1)] ?? 0,
      median: distances[Math.floor(distances.length * 0.5)] ?? 0,
      outer: distances[Math.floor(distances.length * 0.9)] ?? 0,
    };
  });
  return {
    circle,
    samples,
    minimumRulerSectorPixels: Math.min(...rulerPixels),
    minimumSectorPixels: Math.min(...samples.map((s) => s.pixels)),
    minimumInnerRadius: Math.min(...samples.map((s) => s.inner)),
    maximumOuterRadius: Math.max(...samples.map((s) => s.outer)),
    radialSpread:
      Math.max(...samples.map((s) => s.median)) - Math.min(...samples.map((s) => s.median)),
  };
}
