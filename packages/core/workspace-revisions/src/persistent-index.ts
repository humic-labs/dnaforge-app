import { bytesToHex } from '@noble/hashes/utils';
import { getOrUndefined } from 'effect/Option';
import * as Order from 'effect/Order';
import * as SortedMap from 'effect/SortedMap';

import { parseRadixKey } from './radix-key';

export class PersistentIndex<Key extends string, Value> {
  constructor(
    private readonly identity: (value: Value) => string,
    private readonly records = SortedMap.empty<string, Value>(Order.string)
  ) {
    Object.freeze(this);
  }

  get size(): number {
    return SortedMap.size(this.records);
  }

  get(key: Key): Value | undefined {
    return getOrUndefined(SortedMap.get(this.records, bytesToHex(parseRadixKey(key))));
  }

  has(key: Key): boolean {
    return this.get(key) !== undefined;
  }

  some(predicate: (value: Value) => boolean): boolean {
    for (const value of this.values()) if (predicate(value)) return true;
    return false;
  }

  values(): IterableIterator<Value> {
    return SortedMap.values(this.records);
  }

  set(key: Key, value: Value): PersistentIndex<Key, Value> {
    const encodedKey = bytesToHex(parseRadixKey(key));
    const previous = getOrUndefined(SortedMap.get(this.records, encodedKey));
    if (previous !== undefined && this.identity(previous) === this.identity(value)) return this;
    return new PersistentIndex(this.identity, SortedMap.set(this.records, encodedKey, value));
  }
}

export function withEntries<Key extends string, Value>(
  index: PersistentIndex<Key, Value>,
  entries: Iterable<readonly [Key, Value]>
): PersistentIndex<Key, Value> {
  for (const [key, value] of entries) index = index.set(key, value);
  return index;
}
