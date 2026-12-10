import { gunzipSync } from 'node:zlib';

export function decodeIngestionEvents(request) {
  const record = decodeProtocolRequest({ category: 'ingestion', headers: {}, search: '', ...request });
  if (record.decodeError) throw new Error(`PostHog ingestion body could not be decoded: ${record.decodeError}`);
  return extractEvents(record.parsed);
}

export function decodeProtocolRequest(request) {
  const record = {
    ...request,
    transportDecoded: Buffer.alloc(0),
    parsed: null,
    events: [],
    nestedReplay: [],
    decodeError: '',
  };

  try {
    const contentEncoding = headerValue(request.headers['content-encoding']);
    const hasGzipMagic = request.raw[0] === 0x1f && request.raw[1] === 0x8b;
    let decoded = request.raw;
    if (contentEncoding === 'gzip' || hasGzipMagic || request.search.includes('compression=gzip-js')) {
      decoded = gunzipSync(request.raw);
    } else if (request.search.includes('compression=base64')) {
      decoded = Buffer.from(request.raw.toString('utf8'), 'base64');
    }

    const contentType = headerValue(request.headers['content-type']);
    if (contentType.includes('application/x-www-form-urlencoded')) {
      const params = new URLSearchParams(decoded.toString('utf8'));
      const data = params.get('data');
      if (data === null) {
        if (request.category === 'flags') {
          record.transportDecoded = decoded;
          return record;
        }
        throw new Error('form body is missing data');
      }
      decoded = decodeFormData(data);
    }

    record.transportDecoded = decoded;
    if (decoded.byteLength > 0) record.parsed = JSON.parse(decoded.toString('utf8'));
  } catch (error) {
    record.decodeError = error instanceof Error ? error.message : String(error);
  }

  return record;
}

function decodeFormData(data) {
  const direct = Buffer.from(data, 'utf8');
  try {
    JSON.parse(direct.toString('utf8'));
    return direct;
  } catch {
    const decoded = Buffer.from(data, 'base64');
    JSON.parse(decoded.toString('utf8'));
    return decoded;
  }
}

export function extractEvents(parsed) {
  if (Array.isArray(parsed)) return parsed.flatMap(extractEvents);
  if (!isRecord(parsed)) return [];
  if (Array.isArray(parsed.batch)) return parsed.batch.flatMap(extractEvents);
  if (typeof parsed.event === 'string' && isRecord(parsed.properties)) return [parsed];
  return [];
}

export function headerValue(value) {
  return Array.isArray(value) ? value[0] ?? '' : value ?? '';
}

export function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
