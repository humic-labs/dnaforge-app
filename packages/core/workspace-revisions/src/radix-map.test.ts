import { describe, expect, it } from 'vitest';

import type { Result } from './identity';
import {
  decodeRadixNode,
  emptyMerkleRadixMap,
  getRadixValue,
  setRadixValue,
  type RadixDecodeError,
  type RadixDomain,
} from './radix-map';

interface TestValue {
  readonly value: string;
}

const DOMAIN: RadixDomain<TestValue> = Object.freeze({
  name: 'test',
  hashDomain: 'dnaforge:test-radix:v1\0',
  idPrefix: 'trn',
  encodeValue: (value: TestValue) => ({ value: value.value }),
  decodeValue: (value: unknown): Result<TestValue, RadixDecodeError> => {
    const decodedValue =
      typeof value === 'object' && value !== null && !Array.isArray(value)
        ? Reflect.get(value, 'value')
        : undefined;
    if (typeof decodedValue !== 'string') {
      return { ok: false, error: { kind: 'invalid-node-value' } };
    }
    return { ok: true, value: Object.freeze({ value: decodedValue }) };
  },
});

function item(value: string): TestValue {
  return Object.freeze({ value });
}

describe('Merkle radix map budgets', () => {
  it('path-copies only the changed key path and reuses unchanged values', () => {
    let map = emptyMerkleRadixMap<TestValue>();
    for (let index = 0; index < 1_000; index += 1) {
      map = setRadixValue(
        map,
        `resource-${index.toString().padStart(4, '0')}`,
        item(`${index}`),
        DOMAIN
      ).map;
    }

    const mutation = setRadixValue(map, 'resource-0500', item('changed'), DOMAIN);
    expect(mutation.changed).toBe(true);
    expect(mutation.writes.length).toBeLessThan(32);
    expect(mutation.map.size).toBe(1_000);
    expect(getRadixValue(mutation.map, 'resource-0499')).toEqual(item('499'));
    expect(getRadixValue(mutation.map, 'resource-0500')).toEqual(item('changed'));
  });

  it('rejects oversized records above the node byte budget', () => {
    const mutation = setRadixValue(emptyMerkleRadixMap<TestValue>(), 'abc', item('A'), DOMAIN);
    const write = mutation.writes.at(-1);
    expect(write).toBeDefined();
    if (!write) return;

    expect(decodeRadixNode(write.id, `"${'x'.repeat(300_000)}"`, DOMAIN)).toEqual({
      ok: false,
      error: { kind: 'record-too-large' },
    });
  });
});
