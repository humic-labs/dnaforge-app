import { isUnknownRecord } from './unknown-record';

export function providerResponseMessage(responseBody: unknown): string | null {
  if (typeof responseBody !== 'string') return null;
  const trimmed = responseBody.trim();
  if (!trimmed) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    if (isUnknownRecord(parsed)) {
      const error = parsed.error;
      if (typeof error === 'string' && error.trim()) return error.trim().slice(0, 1_500);
      if (isUnknownRecord(error)) {
        const nestedMessage = error.message;
        if (typeof nestedMessage === 'string' && nestedMessage.trim()) {
          return nestedMessage.trim().slice(0, 1_500);
        }
      }
      for (const field of ['message', 'detail'] as const) {
        const value = parsed[field];
        if (typeof value === 'string' && value.trim()) return value.trim().slice(0, 1_500);
      }
    }
  } catch {}
  return trimmed.slice(0, 1_500);
}

export function nestedErrorMessage(
  value: unknown,
  seen: Set<object> = new Set(),
  depth = 0
): string {
  if (depth > 4) return '';
  if (typeof value === 'string') return value.trim();
  if (!value || typeof value !== 'object') return '';
  if (seen.has(value)) return '';
  seen.add(value);

  const record = value as Record<string, unknown>;
  if (value instanceof Error && value.message.trim()) return value.message.trim();
  for (const field of ['message', 'detail'] as const) {
    const message = record[field];
    if (typeof message === 'string' && message.trim()) return message.trim();
  }
  for (const field of ['error', 'cause', 'lastError'] as const) {
    const message = nestedErrorMessage(record[field], seen, depth + 1);
    if (message) return message;
  }
  if (Array.isArray(record.errors)) {
    for (const candidate of [...record.errors].reverse()) {
      const message = nestedErrorMessage(candidate, seen, depth + 1);
      if (message) return message;
    }
  }
  if (typeof record.name === 'string' && record.name.trim()) {
    return `Provider request failed (${record.name.trim()}).`;
  }
  return '';
}

export function formatProviderErrorMessage(
  detail: string,
  httpStatusCode: number | null,
  fallback: string
): string {
  if (httpStatusCode === null) return detail || fallback;
  if (!detail) return `HTTP ${httpStatusCode}: Provider request failed.`;
  return new RegExp(`^HTTP\\s+${httpStatusCode}\\b`, 'i').test(detail)
    ? detail
    : `HTTP ${httpStatusCode}: ${detail}`;
}
