const fs = require('node:fs');
const http = require('node:http');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const [role, configFile] = process.argv.slice(2);
const config = () => JSON.parse(fs.readFileSync(configFile, 'utf8'));
const initial = config();
const sockets = new Set();
const write = (file, value) => {
  fs.writeFileSync(file + '.tmp', JSON.stringify(value));
  fs.renameSync(file + '.tmp', file);
};
let loadId = 'old-native-load';
let sourceCommit = initial.compiledSourceCommit;
let sourceFingerprint = initial.initialRendererFingerprint;
let reloads = 0;
const nativeProvenance = () => ({
  kind: 'electron-main',
  pid: process.pid,
  sidecarPid: config().apiPid,
  cwd: initial.appDir,
  appPath: initial.appDir,
  projectRoot: initial.repoRoot,
  execPath: process.execPath,
  desktopDevPort: String(initial.ports.renderer),
  desktopHmrPort: String(initial.ports.hmr),
  apiUrl: `http://127.0.0.1:${initial.ports.api}`,
  buildSourceFingerprint: initial.nativeFingerprint,
  sidecarSourceFingerprint:
    initial.publicHealth && initial.mode === 'authenticated-mismatch'
      ? '0'.repeat(64)
      : initial.sidecarFingerprint,
});
const window = {};
Object.defineProperty(window, '__WAYPOINT_RENDERER_BUILD__', {
  get: () => ({ appVersion: 'fixture', mode: 'development', sourceCommit, sourceFingerprint }),
});
window.electronAPI = {
  startup: { getState: () => ({ loadId, pageLoaded: true, shellReady: true }) },
  runtime: { getProvenance: nativeProvenance },
};
const context = vm.createContext({
  window,
  location: { origin: `http://127.0.0.1:${initial.ports.renderer}` },
  JSON,
  Date,
});
function send(socket, value) {
  if (socket.destroyed || !socket.writable || socket.writableEnded) return;
  const payload = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(payload.length < 126 ? 2 : 4);
  header[0] = 0x81;
  if (payload.length < 126) header[1] = payload.length;
  else {
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
  }
  socket.write(Buffer.concat([header, payload]));
}
const server = http.createServer((request, response) => {
  response.setHeader('Content-Type', 'application/json');
  if (role === 'main')
    response.end(
      JSON.stringify([
        {
          id: 'native-product-window',
          type: 'page',
          url: `http://127.0.0.1:${initial.ports.renderer}/`,
          webSocketDebuggerUrl: `ws://127.0.0.1:${initial.ports.debug}/devtools/page/native-product-window`,
        },
      ])
    );
  else if (initial.publicHealth)
    response.end(
      JSON.stringify(
        role === 'api' ? { status: 'healthy', service: 'molbio-api' } : { role, pid: process.pid }
      )
    );
  else
    response.end(
      JSON.stringify({
        role,
        pid: process.pid,
        sidecar_source_fingerprint: initial.sidecarFingerprint,
        status: 'ok',
      })
    );
});
if (role === 'main')
  server.on('upgrade', (request, socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
    socket.on('error', (error) => {
      if (!['ECONNRESET', 'EPIPE', 'ERR_STREAM_WRITE_AFTER_END'].includes(error.code)) throw error;
      socket.destroy();
    });
    const accept = crypto
      .createHash('sha1')
      .update(request.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    let pending = Buffer.alloc(0);
    socket.on('data', (bytes) => {
      pending = Buffer.concat([pending, bytes]);
      while (pending.length >= 2) {
        const opcode = pending[0] & 0x0f;
        const masked = Boolean(pending[1] & 0x80);
        let length = pending[1] & 0x7f,
          offset = 2;
        if (length === 126) {
          if (pending.length < 4) return;
          length = pending.readUInt16BE(2);
          offset = 4;
        } else if (length === 127) {
          socket.destroy();
          return;
        }
        if (pending.length < offset + (masked ? 4 : 0) + length) return;
        const mask = masked ? pending.subarray(offset, offset + 4) : null;
        if (masked) offset += 4;
        const payload = Buffer.from(pending.subarray(offset, offset + length));
        pending = pending.subarray(offset + length);
        if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i % 4];
        if (opcode === 8) {
          socket.end(Buffer.from([0x88, 0]));
          return;
        }
        if (opcode !== 1) continue;
        const message = JSON.parse(payload.toString('utf8'));
        fs.appendFileSync(initial.requestsFile, JSON.stringify(message) + '\n');
        const handle = async () => {
          if (message.method === 'Page.reload' || message.method === 'Page.navigate') {
            const response = await fetch(`http://127.0.0.1:${initial.ports.renderer}/`);
            if (!response.ok) throw Error('Replacement renderer is not serving');
            const latest = config();
            reloads++;
            if (latest.mode !== 'stale-load') loadId = `new-native-load-${reloads}`;
            if (latest.mode !== 'stale-source') {
              sourceCommit = execFileSync(
                '/usr/bin/git',
                ['-C', initial.repoRoot, 'rev-parse', 'HEAD'],
                { encoding: 'utf8' }
              ).trim();
              sourceFingerprint = crypto
                .createHash('sha256')
                .update(fs.readFileSync(initial.rendererFile))
                .digest('hex');
            }
            write(initial.reloadFile, {
              pid: process.pid,
              loadId,
              sourceCommit,
              sourceFingerprint,
              reloads,
            });
            return {};
          }
          if (message.method === 'Runtime.evaluate') {
            const value = await vm.runInContext(message.params.expression, context);
            return { result: { type: value === null ? 'object' : typeof value, value } };
          }
          return {};
        };
        handle()
          .then((result) => send(socket, { id: message.id, result }))
          .catch((error) =>
            send(socket, { id: message.id, result: { exceptionDetails: { text: error.message } } })
          );
      }
    });
  });
const port = role === 'main' ? initial.ports.debug : initial.ports[role];
server.listen(port, '127.0.0.1', () =>
  write(initial.records[role], { pid: process.pid, cwd: process.cwd(), role, port })
);
process.on('SIGTERM', () => {
  for (const socket of sockets) socket.destroy();
  server.closeAllConnections();
  server.close(() => process.exit(0));
});
