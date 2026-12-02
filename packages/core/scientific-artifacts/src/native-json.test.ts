import { describe, expect, it } from 'vitest';
import { nativeRecord, parseNativeJson, withoutNativeKeys } from './native-json';
import { scientificNativeCodecs } from './native-codecs';

describe('scientific-artifacts native codecs and json helpers', () => {
  it('parses unique native JSON objects and rejects duplicates or primitives', () => {
    expect(parseNativeJson('{"id":"abc","value":42}')).toEqual({ id: 'abc', value: 42 });
    expect(() => parseNativeJson('{"id":"a","id":"b"}')).toThrow('duplicated');
    expect(() => parseNativeJson('[1,2,3]')).toThrow('JSON object');
    expect(() => nativeRecord(null)).toThrow('JSON object');
    expect(withoutNativeKeys({ a: 1, b: 2, c: 3 }, ['b'])).toEqual({ a: 1, c: 3 });
  });

  it('exposes the registered native scientific codecs with unique formats', () => {
    const formats = scientificNativeCodecs.map((codec) => codec.format);
    expect(new Set(formats).size).toBe(formats.length);
    expect(formats).toContain('work-task-v1');
    expect(formats).toContain('primer-v2');
  });
});
