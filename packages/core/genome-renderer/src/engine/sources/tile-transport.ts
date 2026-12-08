import { ALIGNMENT_TILE_BINARY_MIME, decodeBinaryAlignmentTile } from './alignment-tile-binary';

export type TileRouteKind =
  | 'coverage'
  | 'coverage-assembly'
  | 'alignment'
  | 'annotation'
  | 'sequence';

export type TileFetchPurpose =
  | 'critical-handoff'
  | 'current'
  | 'pan-lead'
  | 'adjacent-finer'
  | 'coarser'
  | 'unknown';

export interface TileTransportPriority {
  purpose: TileFetchPurpose;
  epoch: number;
  core: boolean;
  marginDistanceTiles: number;
}

export interface TileTransportRequest {
  readonly kind: TileRouteKind;
  readonly level: number;
  readonly tileIndex: number;
  readonly body: Record<string, unknown>;
  readonly priority?: TileTransportPriority;
  readonly deadlineAtMs?: number;
}

export class TileTransportDeadlineError extends Error {
  constructor() {
    super('Tile request deadline elapsed before dispatch.');
    this.name = 'TileTransportDeadlineError';
  }
}

export interface TileTransportResponse {
  readonly ok: boolean;
  readonly status: number;
  readonly body: unknown;
  readonly bodyByteSize?: number;
}

export type TileTransport = (
  req: TileTransportRequest,
  signal: AbortSignal
) => Promise<TileTransportResponse>;

export function tileRoutePath(req: TileTransportRequest): string {
  if (req.kind === 'coverage-assembly') {
    return `/tiles/coverage-assembly/${req.level}/${req.tileIndex}`;
  }
  return `/tiles/${req.kind}/${req.level}/${req.tileIndex}`;
}

export interface HttpTileTransportOptions {
  readonly baseUrl: string;
  readonly sessionToken?: string;
  readonly fetchImpl?: typeof fetch;
  readonly preferStaticRoutes?: boolean;
}

export const SIDECAR_SESSION_HEADER = 'X-DNAForge-Session';

export function httpTileTransport(opts: HttpTileTransportOptions): TileTransport {
  const fetchImpl = opts.fetchImpl ?? fetch;
  let end = opts.baseUrl.length;
  while (end > 0 && opts.baseUrl[end - 1] === '/') end -= 1;
  const base = opts.baseUrl.slice(0, end);
  return async (req, signal) => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (opts.sessionToken) headers[SIDECAR_SESSION_HEADER] = opts.sessionToken;
    if (req.kind === 'alignment') {
      headers.Accept = `${ALIGNMENT_TILE_BINARY_MIME}, application/json`;
    }
    const useStaticRoute =
      opts.preferStaticRoutes === true &&
      (req.kind === 'alignment' || req.kind === 'coverage-assembly');
    const routePath = useStaticRoute ? `/tiles/${req.kind}` : tileRoutePath(req);
    const requestBody = useStaticRoute
      ? { ...req.body, level: req.level, tileIndex: req.tileIndex }
      : req.body;
    const res = await fetchImpl(`${base}${routePath}`, {
      method: 'POST',
      headers,
      body: JSON.stringify(requestBody),
      signal,
    });
    const contentType = res.headers?.get('Content-Type')?.toLowerCase() ?? '';
    if (res.ok && contentType.startsWith(ALIGNMENT_TILE_BINARY_MIME)) {
      try {
        const buffer = await res.arrayBuffer();
        const decoded = decodeBinaryAlignmentTile(buffer);
        return {
          ok: true,
          status: res.status,
          body: decoded,
          bodyByteSize: buffer.byteLength,
        };
      } catch {
        return {
          ok: false,
          status: 0,
          body: null,
        };
      }
    }
    let body: unknown = null;
    let bodyByteSize: number | undefined;
    let decodeFailed = false;
    try {
      body = await res.json();
      const length = res.headers?.get('Content-Length');
      const encoding = res.headers?.get('Content-Encoding');
      if (
        typeof length === 'string' &&
        /^[0-9]+$/.test(length) &&
        (encoding?.toLowerCase() === 'identity' ||
          (!encoding && (res.type === 'basic' || res.type === 'default')))
      ) {
        const parsedLength = Number(length);
        if (Number.isSafeInteger(parsedLength) && parsedLength > 0) bodyByteSize = parsedLength;
      }
    } catch {
      body = null;
      decodeFailed = true;
    }
    if (res.ok && decodeFailed) {
      return {
        ok: false,
        status: 0,
        body: null,
      };
    }
    return {
      ok: res.ok,
      status: res.status,
      body,
      ...(bodyByteSize === undefined ? {} : { bodyByteSize }),
    };
  };
}
