import { createHash } from 'node:crypto';

export function serializeTurnRecord(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(serializeTurnRecord).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, entryValue]) => entryValue !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
  return `{${entries.map(([key, entryValue]) => `${JSON.stringify(key)}:${serializeTurnRecord(entryValue)}`).join(',')}}`;
}

export function turnRecordSha256(serialized: string): string {
  return createHash('sha256').update(serialized, 'utf8').digest('hex');
}
