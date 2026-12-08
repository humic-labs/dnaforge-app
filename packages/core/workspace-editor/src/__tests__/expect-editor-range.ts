import { expect } from 'vitest';

export function expectEditorRange(
  range: { start: number; end: number } | null | undefined,
  start: number,
  end: number
): void {
  expect(range).not.toBeNull();
  expect(range!.start).toBe(start);
  expect(range!.end).toBe(end);
}
