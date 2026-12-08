import type { CanonicalImportError } from './codec-types';
import type { BlobRef } from './hash';
import { parseBlobHash, type Result } from './identity';
import { CANONICAL_RECORD_BYTE_LIMITS } from './record-budgets';
import type { ImmutableRecordKind } from './types';

export function deterministicCompare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function hasExactKeys(
  value: Readonly<Record<string, unknown>>,
  expected: readonly string[]
): boolean {
  const actual = Object.keys(value).sort(deterministicCompare);
  const sortedExpected = [...expected].sort(deterministicCompare);
  return (
    actual.length === sortedExpected.length &&
    actual.every((key, index) => key === sortedExpected[index])
  );
}

export function invalidBody(recordKind: ImmutableRecordKind): Result<never, CanonicalImportError> {
  return { ok: false, error: { kind: 'invalid-record-body', recordKind } };
}

export function isImmutableRecordKind(value: unknown): value is ImmutableRecordKind {
  return typeof value === 'string' && Object.hasOwn(CANONICAL_RECORD_BYTE_LIMITS, value);
}

export function isRecordObject(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  if (!isRecordObject(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

export function decodeBlob(value: unknown, isRecord: typeof isRecordObject): BlobRef | null {
  if (
    !isRecord(value) ||
    !hasExactKeys(value, ['hash', 'byteLength']) ||
    typeof value.hash !== 'string' ||
    typeof value.byteLength !== 'number' ||
    !Number.isSafeInteger(value.byteLength) ||
    value.byteLength < 0
  ) {
    return null;
  }
  const hash = parseBlobHash(value.hash);
  return hash.ok ? Object.freeze({ hash: hash.value, byteLength: value.byteLength }) : null;
}

export function decodeSortedIds<Id extends string>(
  values: readonly unknown[],
  parse: (value: string) => Result<Id, unknown>
): Id[] | null {
  const result: Id[] = [];
  let prior: string | null = null;
  for (const value of values) {
    if (typeof value !== 'string') return null;
    const parsed = parse(value);
    if (!parsed.ok || (prior !== null && deterministicCompare(prior, parsed.value) >= 0)) {
      return null;
    }
    prior = parsed.value;
    result.push(parsed.value);
  }
  return result;
}
