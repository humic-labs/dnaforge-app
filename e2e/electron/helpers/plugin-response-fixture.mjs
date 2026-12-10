import { createServer } from 'node:http';

export async function startPluginResponseFixture() {
  if (process.platform !== 'linux') throw new Error('Plugin native fixture requires remote Linux');
  const records = [];
  const server = createServer((request, response) => {
    const record = {
      mode: '',
      acceptEncoding: request.headers['accept-encoding'],
      bytesSent: 0,
      closed: false,
      finished: false,
      closeDeadlineExceeded: false,
      error: null,
    };
    records.push(record);
    response.on('close', () => {
      record.closed = true;
    });
    response.on('error', (error) => {
      record.error = String(error);
    });
    const startCloseDeadline = () => {
      const timeout = setTimeout(() => {
        record.closeDeadlineExceeded = true;
        response.destroy();
      }, 20_000);
      response.once('close', () => clearTimeout(timeout));
    };
    void (async () => {
      if (request.method !== 'POST' || request.url !== '/execute') {
        response.writeHead(404).end();
        return;
      }
      let body = '';
      for await (const chunk of request) {
        if (body.length + chunk.length > 4096) throw new Error('Fixture request is too large');
        body += chunk.toString('utf8');
      }
      const parsed = JSON.parse(body);
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        !['oversize', 'encoded', 'healthy'].includes(parsed.mode)
      )
        throw new Error('Unknown plugin fixture mode');
      record.mode = parsed.mode;
      if (parsed.mode === 'encoded') {
        response.writeHead(200, { 'Content-Encoding': 'gzip', 'Content-Type': 'application/json' });
        response.flushHeaders();
        startCloseDeadline();
        return;
      }
      response.writeHead(200, { 'Content-Type': 'application/json' });
      if (parsed.mode === 'healthy') {
        const payload = Buffer.from('{"healthy":true}');
        record.bytesSent = payload.length;
        record.finished = true;
        response.end(payload);
        return;
      }
      const chunk = Buffer.alloc(64 * 1024, 'x');
      const overflow = 16 * 1024 * 1024;
      startCloseDeadline();
      const write = () => {
        if (response.destroyed || record.bytesSent > overflow) return;
        record.bytesSent += chunk.length;
        if (response.write(chunk)) setImmediate(write);
        else response.once('drain', write);
      };
      write();
    })().catch((error) => {
      record.error = String(error);
      if (!response.headersSent) response.writeHead(500);
      response.end();
    });
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Fixture address is unavailable');
  return {
    url: `http://127.0.0.1:${address.port}`,
    records,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        server.closeAllConnections();
      }),
  };
}
