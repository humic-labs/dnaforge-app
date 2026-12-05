import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, utf8ToBytes } from '@noble/hashes/utils';
import fc from 'fast-check';
import { Buffer } from 'node:buffer';
import { expect, it } from 'vitest';
import { canonicalize } from './canonical-json';
import type { Result } from './identity';
import {
  decodeRadixNode,
  deleteRadixValue,
  diffRadixWrites,
  emptyMerkleRadixMap,
  getRadixValue,
  importMerkleRadixMap,
  inspectRadixWrites,
  listRadixEntries,
  setRadixValue,
  type RadixDecodeError,
  type RadixDomain,
  type RadixNodeId,
  type RadixNodeWrite,
} from './radix-map';

interface TestValue {
  readonly value: string;
}

const DOMAIN: RadixDomain<TestValue> = Object.freeze({
  name: 'property-test',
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

const item = (value: string): TestValue => Object.freeze({ value });

function makeSignedRecord(body: Record<string, unknown>): RadixNodeWrite {
  const encoded = canonicalize(body);
  if (!encoded.ok) throw new Error('failed canonicalization');
  const digest = bytesToHex(
    sha256(concatBytes(utf8ToBytes(DOMAIN.hashDomain), utf8ToBytes(encoded.value)))
  );
  return Object.freeze({
    id: `${DOMAIN.idPrefix}_${digest}` as RadixNodeId,
    canonicalJson: encoded.value,
  });
}

const radixKeyArb = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.stringOf(fc.constantFrom('a', 'b', 'c', '/', '-'), {
      minLength: 1,
      maxLength: 8,
    }),
  },
  {
    weight: 2,
    arbitrary: fc.stringOf(fc.constantFrom('a', 'b', 'é', 'Ω', '0', '1'), {
      minLength: 1,
      maxLength: 6,
    }),
  }
);

const entryListArb = fc.uniqueArray(fc.tuple(radixKeyArb, fc.string({ maxLength: 16 })), {
  minLength: 0,
  maxLength: 24,
  selector: ([key]) => key,
});

function buildMap(entries: ReadonlyArray<readonly [string, string]>) {
  let map = emptyMerkleRadixMap<TestValue>();
  for (const [key, value] of entries) {
    map = setRadixValue(map, key, item(value), DOMAIN).map;
  }
  return map;
}

function shuffled<T>(values: readonly T[]) {
  return fc.shuffledSubarray([...values], { minLength: values.length, maxLength: values.length });
}

function readMap(map: { rootId: string | null; size: number }, records: readonly RadixNodeWrite[]) {
  return importMerkleRadixMap({ rootId: map.rootId, size: map.size, records, domain: DOMAIN });
}

function failure(kind: RadixDecodeError['kind']) {
  return { ok: false, error: { kind } };
}

it('keeps canonical bytes and entries across arbitrary insertion and wire-record order', () => {
  const history = entryListArb.chain((entries) => {
    const order = inspectRadixWrites(buildMap(entries)).map((_, index) => index);
    return fc.tuple(fc.constant(entries), shuffled(entries), shuffled(order));
  });
  fc.assert(
    fc.property(history, ([entries, permutation, order]) => {
      const original = buildMap(entries);
      const reordered = buildMap(permutation);
      const canonicalWrites = inspectRadixWrites(original);
      const records = order.map((index) => canonicalWrites[index]!);
      for (const record of records) {
        expect(decodeRadixNode(record.id, record.canonicalJson, DOMAIN)).toEqual({
          ok: true,
          value: record,
        });
      }
      const imported = readMap(original, records);
      if (!imported.ok) throw new Error(imported.error.kind);
      const sortedEntries = [...entries].sort(([a], [b]) =>
        Buffer.compare(Buffer.from(a), Buffer.from(b))
      );
      for (const map of [original, reordered, imported.value]) {
        expect(map.rootId).toBe(original.rootId);
        expect(map.size).toBe(entries.length);
        expect(inspectRadixWrites(map)).toEqual(canonicalWrites);
        expect(listRadixEntries(map)).toEqual(
          sortedEntries.map(([key, value]) => [key, item(value)])
        );
        for (const [key, value] of entries) expect(getRadixValue(map, key)).toEqual(item(value));
      }
    })
  );
});

it('agrees with a Map through mutations, replay, and deletion of every remaining key', () => {
  const operation = fc.tuple(
    radixKeyArb,
    fc.oneof(fc.constant(null), fc.string({ maxLength: 10 }))
  );
  fc.assert(
    fc.property(fc.array(operation, { minLength: 1, maxLength: 40 }), (commands) => {
      const model = new Map<string, string>();
      let map = emptyMerkleRadixMap<TestValue>();
      function apply(key: string, value: string | null) {
        const previous = map;
        const mutation =
          value === null
            ? deleteRadixValue(map, key, DOMAIN)
            : setRadixValue(map, key, item(value), DOMAIN);
        const changed = value === null ? model.delete(key) : model.get(key) !== value;
        if (value !== null) model.set(key, value);
        expect(mutation.changed).toBe(changed);
        if (!changed) {
          expect(mutation.map).toBe(previous);
          expect(mutation.writes).toEqual([]);
        }
        map = mutation.map;
        expect(map.size).toBe(model.size);
        expect(map.rootId === null).toBe(model.size === 0);
        const priorIds = new Set(inspectRadixWrites(previous).map(({ id }) => id));
        expect(diffRadixWrites(previous, map)).toEqual(
          inspectRadixWrites(map).filter(({ id }) => !priorIds.has(id))
        );
      }
      for (const [key, value] of commands) apply(key, value);
      const fresh = buildMap([...model]);
      expect(map.rootId).toBe(fresh.rootId);
      expect(inspectRadixWrites(map)).toEqual(inspectRadixWrites(fresh));
      for (const [key, value] of model) apply(key, value);
      expect(getRadixValue(map, '___absent___')).toBeUndefined();
      for (const key of [...model.keys()]) apply(key, null);
      expect(listRadixEntries(map)).toEqual([]);
    })
  );
});

it('classifies noncanonical, misidentified, missing, and miscounted records', () => {
  fc.assert(
    fc.property(
      entryListArb.filter((entries) => entries.length > 0),
      fc.integer({ min: 0, max: 100 }),
      (entries, pick) => {
        const map = buildMap(entries);
        const records = [...inspectRadixWrites(map)];
        const at = pick % records.length;
        const target = records[at]!;
        const rest = records.filter((_, index) => index !== at);
        const invalidJson = (target.canonicalJson + ' ') as RadixNodeWrite['canonicalJson'];
        const invalidId = (target.id.slice(0, -1) +
          (target.id.endsWith('0') ? '1' : '0')) as RadixNodeId;
        expect(
          readMap(
            map,
            records.map((r, i) => (i === at ? { ...r, canonicalJson: invalidJson } : r))
          )
        ).toEqual(failure('invalid-canonical-json'));
        expect(
          readMap(
            map,
            records.map((r, i) => (i === at ? { ...r, id: invalidId } : r))
          )
        ).toEqual(failure('record-id-mismatch'));
        expect(readMap(map, rest)).toEqual(failure('missing-node'));
        expect(readMap({ ...map, size: map.size + 1 }, records)).toEqual(
          failure('entry-count-mismatch')
        );
      }
    )
  );
});

it('rejects null-valued nodes with fewer than two children', () => {
  const prefix = fc.uint8Array({ minLength: 0, maxLength: 4 }).map(bytesToHex);
  fc.assert(
    fc.property(
      prefix,
      prefix,
      fc.integer({ min: 0, max: 255 }),
      fc.string({ maxLength: 12 }),
      (root, leaf, edgeByte, text) => {
        const node = (
          prefixHex: string,
          value: TestValue | null,
          children: readonly { edgeByte: number; nodeId: RadixNodeId }[]
        ) => makeSignedRecord({ formatVersion: 1, prefixHex, value, children });
        const child = node(leaf, item(text), []);
        const empty = node(root, null, []);
        const unary = node(root, null, [{ edgeByte, nodeId: child.id }]);
        expect(readMap({ rootId: empty.id, size: 0 }, [empty])).toEqual(
          failure('noncanonical-node-structure')
        );
        expect(readMap({ rootId: unary.id, size: 1 }, [child, unary])).toEqual(
          failure('noncanonical-node-structure')
        );
      }
    )
  );
});

it('bounds writes for one change in a 1,000-key map and preserves its neighbour', () => {
  const entries = Array.from(
    { length: 1000 },
    (_, i) => [`resource-${String(i).padStart(4, '0')}`, String(i)] as const
  );
  const mutation = setRadixValue(buildMap(entries), 'resource-0500', item('changed'), DOMAIN);
  expect(mutation.changed).toBe(true);
  expect(mutation.writes.length).toBeLessThan(32);
  expect(mutation.map.size).toBe(1000);
  expect(getRadixValue(mutation.map, 'resource-0499')).toEqual(item('499'));
  expect(getRadixValue(mutation.map, 'resource-0500')).toEqual(item('changed'));
});

it('applies the record byte budget before validating canonical content', () => {
  const [write] = inspectRadixWrites(buildMap([['abc', 'A']]));
  if (!write) throw new Error('missing record');
  expect(decodeRadixNode(write.id, `"${'x'.repeat(300_000)}"`, DOMAIN)).toEqual(
    failure('record-too-large')
  );
});
