import { createServer, request as httpRequest, type IncomingHttpHeaders } from 'node:http';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export interface ObservedWorkflowEvent {
  event?: string;
  timestamp?: string;
  properties?: Record<string, unknown>;
  [key: string]: unknown;
}

interface Observer {
  url: string;
  cursor(): number;
  rateLimitNext(count: number): void;
  eventsSince(cursor: number): ObservedWorkflowEvent[];
  waitForEvent(
    predicate: (event: ObservedWorkflowEvent) => boolean,
    options: { after: number; timeoutMs: number }
  ): Promise<ObservedWorkflowEvent>;
  close(): Promise<void>;
}

export interface OutageRequest {
  offline: boolean;
  forwarded: boolean;
  responseStatus: number;
  events: ObservedWorkflowEvent[];
}

export async function startPackagedIngestionOutage(
  upstreamUrl: string,
  apiKey: string,
  ledgerPath: string
) {
  const upstreamOrigin = new URL(upstreamUrl);
  if (
    upstreamOrigin.protocol !== 'http:' ||
    upstreamOrigin.hostname !== '127.0.0.1' ||
    upstreamOrigin.username ||
    upstreamOrigin.password ||
    upstreamOrigin.pathname !== '/' ||
    upstreamOrigin.search ||
    upstreamOrigin.hash
  ) {
    throw new Error('Owned outage upstream must be a loopback origin');
  }
  const load = new Function('url', 'return import(url)') as (url: string) => Promise<{
    startPostHogTestCollector(options: { apiKey: string }): Promise<Observer>;
  }>;
  const { startPostHogTestCollector } = await load(
    pathToFileURL(join(__dirname, '../../../tools/devops/analytics/posthog-test-collector.mjs'))
      .href
  );
  const observer = await startPostHogTestCollector({ apiKey });
  const records: OutageRequest[] = [];
  const errors: string[] = [];
  const sockets = new Set<import('node:net').Socket>();
  const state = { offline: false };
  let observationTail = Promise.resolve();
  const paths = new Set(['/e/', '/i/v0/e/', '/batch/']);
  const forward = (url: URL, method: string, headers: IncomingHttpHeaders, body: Buffer) =>
    new Promise<{
      status: number;
      headers: IncomingHttpHeaders;
      body: Buffer;
    }>((resolve, reject) => {
      const outgoing = httpRequest(
        url,
        { method, headers: { ...headers, host: url.host } },
        (response) => {
          const chunks: Buffer[] = [];
          response.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
          response.on('end', () =>
            resolve({
              status: response.statusCode ?? 502,
              headers: response.headers,
              body: Buffer.concat(chunks),
            })
          );
          response.on('error', reject);
        }
      );
      outgoing.setTimeout(20_000, () =>
        outgoing.destroy(new Error('Owned ingestion forward timed out'))
      );
      outgoing.on('error', reject);
      outgoing.end(body);
    });
  const server = createServer((request, response) => {
    void (async () => {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request) {
        size += Buffer.byteLength(chunk);
        if (size > 2 * 1024 * 1024) throw new Error('Owned ingestion body exceeds 2 MiB');
        chunks.push(Buffer.from(chunk));
      }
      const body = Buffer.concat(chunks);
      const target = new URL(request.url ?? '/', upstreamUrl);
      if (target.origin !== upstreamOrigin.origin)
        throw new Error('Owned outage request cannot change upstream');
      let record: OutageRequest | undefined;
      if (request.method === 'POST' && paths.has(target.pathname)) {
        const offline = state.offline;
        const previous = observationTail;
        let release!: () => void;
        observationTail = new Promise<void>((resolve) => {
          release = resolve;
        });
        await previous;
        try {
          const cursor = observer.cursor();
          if (offline) observer.rateLimitNext(1);
          const headers: IncomingHttpHeaders = {};
          for (const name of ['content-type', 'content-encoding']) {
            if (request.headers[name]) headers[name] = request.headers[name];
          }
          await forward(
            new URL(`${target.pathname}${target.search}`, observer.url),
            'POST',
            headers,
            body
          );
          record = {
            offline,
            forwarded: false,
            responseStatus: 0,
            events: observer.eventsSince(cursor),
          };
        } finally {
          release();
        }
        records.push(record);
        if (offline) {
          appendFileSync(ledgerPath, JSON.stringify(record) + '\n');
          response.destroy();
          return;
        }
      }
      const upstream = await forward(target, request.method ?? 'GET', request.headers, body);
      if (record) {
        record.forwarded = true;
        record.responseStatus = upstream.status;
        appendFileSync(ledgerPath, JSON.stringify(record) + '\n');
      }
      response.writeHead(upstream.status, upstream.headers);
      response.end(upstream.body);
    })().catch((error) => {
      errors.push(String(error));
      response.destroy(error instanceof Error ? error : undefined);
    });
  });
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  try {
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
  } catch (error) {
    await observer.close();
    throw error;
  }
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Owned outage listener did not bind');
  return {
    url: `http://127.0.0.1:${address.port}`,
    state,
    records,
    errors,
    cursor: () => observer.cursor(),
    waitForEvent: (
      predicate: (event: ObservedWorkflowEvent) => boolean,
      options: { after: number; timeoutMs: number }
    ) => observer.waitForEvent(predicate, options),
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        for (const socket of sockets) socket.destroy();
      });
      await observer.close();
    },
  };
}
