import { describe, expect, it } from 'vitest';
import { parseUniqueJson } from './unique-json';

describe('parseUniqueJson', () => {
  it('parses numbers with sticky matching across large numeric arrays without quadratic slicing', () => {
    const count = 20_000;
    const values = Array.from({ length: count }, (_, index) =>
      index % 3 === 0 ? -index : index % 3 === 1 ? index + 0.25 : index * 1e-2
    );
    const parsed = parseUniqueJson(JSON.stringify(values)) as number[];
    expect(parsed).toHaveLength(count);
    expect(parsed[0]).toBe(0);
    expect(parsed[1]).toBe(1.25);
    expect(parsed[count - 1]).toBe(values[count - 1]);
  });

  it('rejects duplicate object keys and malformed numbers', () => {
    expect(() => parseUniqueJson('{"a":1,"a":2}')).toThrow('duplicated');
    expect(() => parseUniqueJson('01')).toThrow('Invalid JSON');
    expect(() => parseUniqueJson('1e')).toThrow('Invalid JSON');
    expect(() => parseUniqueJson('1e9999')).toThrow('Invalid JSON');
  });
});
