import { createServer, type ServerResponse } from 'node:http';

interface DiagnosticRequest {
  path: string;
  body: Record<string, unknown>;
  response: ServerResponse;
  forward(): Promise<Response>;
}

export async function startPackagedDiagnosticsProxy(
  handle: (request: DiagnosticRequest) => Promise<void>
) {
  const errors: string[] = [];
  const server = createServer(async (request, response) => {
    try {
      const path = request.url;
      if (
        request.method !== 'POST' ||
        (path !== '/api/diagnostics/upload' && path !== '/api/diagnostics/install-beacon')
      ) {
        response.writeHead(404).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(Buffer.from(chunk));
      const raw = Buffer.concat(chunks);
      const body = JSON.parse(raw.toString('utf8')) as Record<string, unknown>;
      await handle({
        path,
        body,
        response,
        forward: () =>
          fetch(`https://www.dnaforge.com${path}`, {
            method: 'POST',
            redirect: 'error',
            headers: { 'Content-Type': 'application/json' },
            body: raw,
            signal: AbortSignal.timeout(20_000),
          }),
      });
    } catch (error) {
      errors.push(String(error));
      if (!response.headersSent) response.writeHead(502);
      response.end();
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Owned diagnostics proxy is unavailable');
  return {
    url: `http://127.0.0.1:${address.port}`,
    errors,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
