import { createHash } from 'node:crypto';

export function bundleContentSha256(content: string | Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

export function stringifyBundleHashInput(
  value: unknown,
  properties: 'values' | 'data-only'
): string {
  const seen = new WeakSet<object>();
  function sorted(value: unknown): unknown {
    if (value === null || typeof value !== 'object') return value;
    if (seen.has(value)) throw new TypeError('Cannot canonicalize circular JSON value');
    seen.add(value);
    let result: unknown;
    if (Array.isArray(value)) {
      result = value.map(sorted);
    } else {
      const record = value as Record<string, unknown>;
      const fields: Record<string, unknown> = {};
      for (const key of Object.keys(record).sort()) {
        const child =
          properties === 'data-only'
            ? Object.getOwnPropertyDescriptor(record, key)?.value
            : record[key];
        if (child !== undefined && typeof child !== 'function' && typeof child !== 'symbol')
          fields[key] = sorted(child);
      }
      result = fields;
    }
    seen.delete(value);
    return result;
  }
  return JSON.stringify(sorted(value));
}
