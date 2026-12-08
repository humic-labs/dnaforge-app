export const ASSUMED_READ_LENGTH_BP = 150;
export const READ_HISTOGRAM_MORPH_START_READ_PX = 0.55;
export const READ_HISTOGRAM_MORPH_END_READ_PX = 1.35;
export const READ_LOD_FADE_START_READ_PX = 1.35;
export const READ_LOD_FADE_END_READ_PX = 2.6;
export const READ_DETAIL_PREPARATION_START_READ_PX = 1.0;
export const READ_DETAIL_PREFETCH_START_READ_PX = 0.55;
export const READ_DETAIL_RETAIN_MIN_READ_PX = 0.5;

export function pileupHistogramHeightMorph(pixelsPerBp: number): number {
  if (!Number.isFinite(pixelsPerBp) || pixelsPerBp <= 0) return 0;
  return smoothstep(
    READ_HISTOGRAM_MORPH_START_READ_PX,
    READ_HISTOGRAM_MORPH_END_READ_PX,
    pixelsPerBp * ASSUMED_READ_LENGTH_BP
  );
}

export function pileupExactReadZoomAlpha(pixelsPerBp: number): number {
  if (!Number.isFinite(pixelsPerBp) || pixelsPerBp <= 0) return 0;
  return smoothstep(
    READ_LOD_FADE_START_READ_PX,
    READ_LOD_FADE_END_READ_PX,
    pixelsPerBp * ASSUMED_READ_LENGTH_BP
  );
}

export function pileupExactReadPreparationEligible(pixelsPerBp: number): boolean {
  return (
    Number.isFinite(pixelsPerBp) &&
    pixelsPerBp > 0 &&
    pixelsPerBp * ASSUMED_READ_LENGTH_BP >= READ_DETAIL_PREPARATION_START_READ_PX
  );
}

export function pileupExactReadPrefetchEligible(pixelsPerBp: number): boolean {
  return (
    Number.isFinite(pixelsPerBp) &&
    pixelsPerBp > 0 &&
    pixelsPerBp * ASSUMED_READ_LENGTH_BP >= READ_DETAIL_PREFETCH_START_READ_PX
  );
}

export function pileupExactReadRetainEligible(pixelsPerBp: number): boolean {
  return (
    Number.isFinite(pixelsPerBp) &&
    pixelsPerBp > 0 &&
    pixelsPerBp * ASSUMED_READ_LENGTH_BP >= READ_DETAIL_RETAIN_MIN_READ_PX
  );
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) return x < edge0 ? 0 : 1;
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}
