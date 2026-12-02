export function readableTrackIdPart(label: string): string {
  const normalized = label.replace(/[^a-zA-Z0-9._-]+/gu, '-');
  let end = normalized.length;
  while (end > 0 && normalized[end - 1] === '-') end -= 1;
  return normalized.slice(0, end).replace(/^-+/u, '');
}
