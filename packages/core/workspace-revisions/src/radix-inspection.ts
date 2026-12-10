import { bytesToUtf8, concatBytes, hexToBytes } from '@noble/hashes/utils';

import { parseRadixKey, sharedPrefixLength } from './radix-key';
import { requireRadixStore } from './radix-store';
import type {
  MerkleRadixMap,
  RadixAccessCounter,
  RadixChild,
  RadixNode,
  RadixNodeId,
  RadixNodeWrite,
} from './radix-types';

export function listRadixEntries<Value>(
  map: MerkleRadixMap<Value>
): readonly (readonly [string, Value])[] {
  if (map.rootId === null) return Object.freeze([]);
  const store = requireRadixStore(map);
  const entries: Array<readonly [string, Value]> = [];
  if (!store.root) throw new Error('Nonempty Merkle radix map has no root node.');
  walkNode(store.root, new Uint8Array(), entries);
  return Object.freeze(entries);
}

export function firstRadixEntryWithPrefix<Value>(
  map: MerkleRadixMap<Value>,
  prefix: string,
  access?: RadixAccessCounter
): readonly [string, Value] | undefined {
  const prefixBytes = parseRadixKey(prefix);
  const root = requireRadixStore(map).root;
  return root ? findFirstWithPrefix(root, new Uint8Array(), prefixBytes, access) : undefined;
}

export function diffRadixWrites<Value>(
  before: MerkleRadixMap<Value>,
  after: MerkleRadixMap<Value>
): readonly RadixNodeWrite[] {
  const seen = new Set<RadixNodeId>();
  collectReachableWrites(requireRadixStore(before).root, seen);
  return inspectRadixWrites(after, seen);
}

export function inspectRadixWrites<Value>(
  map: MerkleRadixMap<Value>,
  seen = new Set<RadixNodeId>()
): readonly RadixNodeWrite[] {
  const writes: RadixNodeWrite[] = [];
  collectReachableWrites(requireRadixStore(map).root, seen, writes);
  return Object.freeze(writes.sort((left, right) => compareText(left.id, right.id)));
}

function walkNode<Value>(
  node: RadixNode<Value>,
  preceding: Uint8Array,
  output: Array<readonly [string, Value]>
): void {
  const key = concatBytes(preceding, hexToBytes(node.prefixHex));
  if (node.value !== null) output.push(Object.freeze([bytesToUtf8(key), node.value]));
  for (const entry of node.children) {
    walkNode(entry.node, concatBytes(key, Uint8Array.of(entry.edgeByte)), output);
  }
}

function collectReachableWrites<Value>(
  node: RadixNode<Value> | null,
  seen: Set<RadixNodeId>,
  writes?: RadixNodeWrite[]
): void {
  if (!node || seen.has(node.id)) return;
  seen.add(node.id);
  writes?.push(Object.freeze({ id: node.id, canonicalJson: node.canonicalJson }));
  for (const entry of node.children) collectReachableWrites(entry.node, seen, writes);
}

function findFirstWithPrefix<Value>(
  node: RadixNode<Value>,
  preceding: Uint8Array,
  prefix: Uint8Array,
  access?: RadixAccessCounter
): readonly [string, Value] | undefined {
  if (access) access.nodeReads += 1;
  const nodeKey = concatBytes(preceding, hexToBytes(node.prefixHex));
  const shared = sharedPrefixLength(nodeKey, prefix);
  if (shared < Math.min(nodeKey.length, prefix.length)) return undefined;
  if (prefix.length <= nodeKey.length) return firstEntry(node, preceding);
  const edgeByte = prefix[nodeKey.length];
  const next = findChild(node.children, edgeByte);
  return next
    ? findFirstWithPrefix(
        next.node,
        concatBytes(nodeKey, Uint8Array.of(next.edgeByte)),
        prefix,
        access
      )
    : undefined;
}

function firstEntry<Value>(
  node: RadixNode<Value>,
  preceding: Uint8Array
): readonly [string, Value] | undefined {
  const key = concatBytes(preceding, hexToBytes(node.prefixHex));
  if (node.value !== null) return Object.freeze([bytesToUtf8(key), node.value]);
  const next = node.children[0];
  return next ? firstEntry(next.node, concatBytes(key, Uint8Array.of(next.edgeByte))) : undefined;
}

function findChild<Value>(
  children: readonly RadixChild<Value>[],
  edgeByte: number | undefined
): RadixChild<Value> | undefined {
  return edgeByte === undefined
    ? undefined
    : children.find((candidate) => candidate.edgeByte === edgeByte);
}

function compareText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}
