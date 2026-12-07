export function readVariantMark(scale: number, detail: number, lane: 'alignment' | 'sanger') {
  const overviewAlpha = 0.32 * (1 - detail);
  return {
    width: Math.max(1.5, scale),
    substitutionAlpha: overviewAlpha + (lane === 'sanger' ? 0.16 : 0.20) * detail,
    gapAlpha: overviewAlpha + (lane === 'sanger' ? 0.22 : 0.20) * detail,
  };
}
