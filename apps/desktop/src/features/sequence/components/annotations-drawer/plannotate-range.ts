export interface WireRange {
  start: number;
  end: number;
}

export function displayRangeToWire(
  startText: string,
  endText: string,
  sequenceLength: number
): WireRange | null {
  if (!/^\d+$/.test(startText) || !/^\d+$/.test(endText)) return null;
  const startNum = Number(startText);
  const endNum = Number(endText);
  if (!Number.isSafeInteger(startNum) || !Number.isSafeInteger(endNum)) return null;
  if (startNum < 1 || endNum < startNum) return null;
  if (endNum > sequenceLength) return null;
  return { start: startNum - 1, end: endNum };
}
