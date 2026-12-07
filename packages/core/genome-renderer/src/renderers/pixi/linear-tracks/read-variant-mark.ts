export function readVariantMark(scale: number, detail: number) {
  return {
    width: 4 + (Math.max(4, scale - 1) - 4) * detail,
    height: 14 - 12 * detail,
  };
}
