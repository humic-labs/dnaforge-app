import { sha256 } from '@noble/hashes/sha256';
import { bytesToHex, concatBytes, utf8ToBytes } from '@noble/hashes/utils';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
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
    arbitrary: fc.stringOf(fc.constantFrom('a', 'b', 'c', '/', '-'), { minLength: 1, maxLength: 8 }),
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

describe('Merkle radix map properties', () => {
  it('produces byte-identical canonical rootId, writes, and sorted entries regardless of insertion order', () => {
    fc.assert(
      fc.property(
        entryListArb.chain((entries) =>
          fc.record({
            entries: fc.constant(entries),
            permuted: fc.shuffledSubarray(entries, {
              minLength: entries.length,
              maxLength: entries.length,
            }),
          })
        ),
        ({ entries, permuted }) => {
          const a = buildMap(entries);
          const b = buildMap(permuted);

          expect(a.rootId).toBe(b.rootId);
          expect(a.size).toBe(entries.length);
          expect(b.size).toBe(entries.length);
          expect(inspectRadixWrites(a)).toEqual(inspectRadixWrites(b));
          expect(listRadixEntries(a)).toEqual(listRadixEntries(b));

          for (const [key, value] of entries) {
            expect(getRadixValue(a, key)).toEqual(item(value));
            expect(getRadixValue(b, key)).toEqual(item(value));
          }
        }
      )
    );
  });

  it('behaves identically to a reference Map across arbitrary set and delete sequences and collapses back to canonical form', () => {
    const opArb = fc.oneof(
      fc.record({
        kind: fc.constant<'set'>('set'),
        key: radixKeyArb,
        value: fc.string({ maxLength: 10 }),
      }),
      fc.record({
        kind: fc.constant<'delete'>('delete'),
        key: radixKeyArb,
      })
    );

    fc.assert(
      fc.property(fc.array(opArb, { minLength: 1, maxLength: 40 }), (ops) => {
        const ref = new Map<string, string>();
        let map = emptyMerkleRadixMap<TestValue>();

        for (const op of ops) {
          const prev = map;
          if (op.kind === 'set') {
            const existedSame = ref.get(op.key) === op.value;
            const mutation = setRadixValue(map, op.key, item(op.value), DOMAIN);
            expect(mutation.changed).toBe(!existedSame);
            if (!mutation.changed) {
              expect(mutation.map).toBe(prev);
              expect(mutation.writes).toEqual([]);
            }
            ref.set(op.key, op.value);
            map = mutation.map;
          } else {
            const existed = ref.has(op.key);
            const mutation = deleteRadixValue(map, op.key, DOMAIN);
            expect(mutation.changed).toBe(existed);
            ref.delete(op.key);
            map = mutation.map;
          }

          expect(map.size).toBe(ref.size);
          expect(map.rootId === null).toBe(ref.size === 0);
          const diff = diffRadixWrites(prev, map);
          const nextWriteIds = new Set(inspectRadixWrites(map).map((w) => w.id));
          for (const w of diff) expect(nextWriteIds.has(w.id)).toBe(true);
        }

        const fresh = buildMap([...ref.entries()]);
        expect(map.rootId).toBe(fresh.rootId);
        expect(inspectRadixWrites(map)).toEqual(inspectRadixWrites(fresh));

        for (const [k, v] of ref.entries()) {
          const noop = setRadixValue(map, k, item(v), DOMAIN);
          expect(noop.changed).toBe(false);
          expect(noop.map).toBe(map);
          expect(noop.writes).toEqual([]);
        }
        expect(getRadixValue(map, '___absent___')).toBeUndefined();

        let drained = map;
        for (const k of ref.keys()) {
          const del = deleteRadixValue(drained, k, DOMAIN);
          expect(del.changed).toBe(true);
          drained = del.map;
        }
        expect(drained.rootId).toBeNull();
        expect(drained.size).toBe(0);
        expect(listRadixEntries(drained)).toEqual([]);
      })
    );
  });

  it('round-trips through inspectRadixWrites and importMerkleRadixMap even when records are shuffled', () => {
    fc.assert(
      fc.property(
        entryListArb.chain((entries) => {
          const map = buildMap(entries);
          const writes = inspectRadixWrites(map);
          return fc.record({
            entries: fc.constant(entries),
            map: fc.constant(map),
            shuffledWrites: fc.shuffledSubarray([...writes], {
              minLength: writes.length,
              maxLength: writes.length,
            }),
          });
        }),
        ({ entries, map, shuffledWrites }) => {
          for (const write of shuffledWrites) {
            expect(decodeRadixNode(write.id, write.canonicalJson, DOMAIN)).toEqual({
              ok: true,
              value: write,
            });
          }
          const imported = importMerkleRadixMap({
            rootId: map.rootId,
            size: map.size,
            records: shuffledWrites,
            domain: DOMAIN,
          });
          expect(imported.ok).toBe(true);
          if (!imported.ok) return;
          expect(imported.value.rootId).toBe(map.rootId);
          expect(imported.value.size).toBe(map.size);
          expect(listRadixEntries(imported.value)).toEqual(listRadixEntries(map));
          for (const [key, value] of entries) {
            expect(getRadixValue(imported.value, key)).toEqual(item(value));
          }
        }
      )
    );
  });

  it('rejects tampered JSON, mismatched IDs, missing records, and wrong entry counts', () => {
    fc.assert(
      fc.property(
        entryListArb.filter((entries) => entries.length >= 1),
        fc.integer({ min: 0, max: 100 }),
        (entries, pickIndex) => {
          const map = buildMap(entries);
          const writes = [...inspectRadixWrites(map)];
          const targetIdx = pickIndex % writes.length;
          const target = writes[targetIdx];
          if (!target) return;

          const trailingSpace: RadixNodeWrite[] = writes.map((w, i) =>
            i === targetIdx
              ? { ...w, canonicalJson: `${w.canonicalJson} ` as RadixNodeWrite['canonicalJson'] }
              : w
          );
          expect(
            importMerkleRadixMap({
              rootId: map.rootId,
              size: map.size,
              records: trailingSpace,
              domain: DOMAIN,
            })
          ).toEqual({ ok: false, error: { kind: 'invalid-canonical-json' } });

          const wrongId = writes.map((w, i) =>
            i === targetIdx
              ? {
                  ...w,
                  id: `${DOMAIN.idPrefix}_${target.id.endsWith('0') ? '1' : '0'}${'a'.repeat(63)}` as RadixNodeId,
                }
              : w
          );
          expect(
            importMerkleRadixMap({
              rootId: map.rootId,
              size: map.size,
              records: wrongId,
              domain: DOMAIN,
            })
          ).toEqual({ ok: false, error: { kind: 'record-id-mismatch' } });

          const dropped = writes.filter((_, i) => i !== targetIdx);
          expect(
            importMerkleRadixMap({
              rootId: map.rootId,
              size: map.size,
              records: dropped,
              domain: DOMAIN,
            })
          ).toEqual({ ok: false, error: { kind: 'missing-node' } });

          expect(
            importMerkleRadixMap({
              rootId: map.rootId,
              size: map.size + 1,
              records: writes,
              domain: DOMAIN,
            })
          ).toEqual({ ok: false, error: { kind: 'entry-count-mismatch' } });
        }
      )
    );
  });

  it('rejects non-canonical empty or unary root nodes during import', () => {
    const hexPrefixArb = fc
      .uint8Array({ minLength: 0, maxLength: 4 })
      .map((bytes) => bytesToHex(bytes));

    fc.assert(
      fc.property(
        hexPrefixArb,
        hexPrefixArb,
        fc.integer({ min: 0, max: 255 }),
        fc.string({ maxLength: 12 }),
        (rootPrefix, leafPrefix, edgeByte, leafValue) => {
          const emptyRoot = makeSignedRecord({
            formatVersion: 1,
            prefixHex: rootPrefix,
            value: null,
            children: [],
          });
          expect(
            importMerkleRadixMap({
              rootId: emptyRoot.id,
              size: 0,
              records: [emptyRoot],
              domain: DOMAIN,
            })
          ).toEqual({ ok: false, error: { kind: 'noncanonical-node-structure' } });

          const leaf = makeSignedRecord({
            formatVersion: 1,
            prefixHex: leafPrefix,
            value: { value: leafValue },
            children: [],
          });
          const unaryRoot = makeSignedRecord({
            formatVersion: 1,
            prefixHex: rootPrefix,
            value: null,
            children: [{ edgeByte, nodeId: leaf.id }],
          });
          expect(
            importMerkleRadixMap({
              rootId: unaryRoot.id,
              size: 1,
              records: [leaf, unaryRoot],
              domain: DOMAIN,
            })
          ).toEqual({ ok: false, error: { kind: 'noncanonical-node-structure' } });
        }
      )
    );
  });
});
