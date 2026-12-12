import { serialize } from 'node:v8';
import { describe, expect, it } from 'vitest';

import { PersistentIndex } from './persistent-index';

function newStorage(root: object, seen: WeakSet<object>) {
  let bytes = 0;
  let objects = 0;
  function visit(value: object) {
    if (seen.has(value)) return;
    seen.add(value);
    objects++;
    const fields = value instanceof Map ? [...value.entries()] : Object.entries(value);
    const shallow = fields.map(([key, child]) => {
      if (typeof child === 'object' && child !== null) {
        visit(child);
        return [key, null];
      }
      return [key, typeof child === 'function' ? null : child];
    });
    bytes += serialize(shallow).byteLength;
  }
  visit(root);
  return { bytes, objects };
}

describe('persistent graph history index', () => {
  it('path-copies bounded storage across a long immutable history', () => {
    type Record = Readonly<{ id: string; sequence: number }>;
    let index = new PersistentIndex<string, Record>((value) => value.id);
    const checkpoints: (typeof index)[] = [];
    const seen = new WeakSet<object>();
    for (let sequence = 0; sequence < 10_000; sequence++) {
      if (sequence % 2_500 === 0) checkpoints.push(index);
      const id = `wv_${sequence.toString(16).padStart(64, '0')}`;
      index = index.set(id, Object.freeze({ id, sequence }));
      const { bytes, objects } = newStorage(index, seen);
      expect(bytes).toBeLessThan(128 * 1_024);
      expect(objects).toBeLessThanOrEqual(70);
    }
    expect(index.size).toBe(10_000);
    expect(index.get(`wv_${(9_999).toString(16).padStart(64, '0')}`)?.sequence).toBe(9_999);
    expect(checkpoints.map((checkpoint) => checkpoint.size)).toEqual([0, 2_500, 5_000, 7_500]);
  });

  it('retains the first record when its immutable identity is replayed', () => {
    const index = new PersistentIndex<string, Readonly<{ id: string; trace: string }>>(
      (value) => value.id
    );
    const first = index.set('operation-1', { id: 'receipt-1', trace: 'first caller object' });
    const replay = first.set('operation-1', { id: 'receipt-1', trace: 'second caller object' });
    expect(replay).toBe(first);
    expect(replay.get('operation-1')?.trace).toBe('first caller object');
  });
});
