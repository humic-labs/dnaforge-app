const fs = require('node:fs');
const http = require('node:http');
const crypto = require('node:crypto');
const vm = require('node:vm');
const { execFileSync } = require('node:child_process');
const [role, configFile] = process.argv.slice(2);
const config = () => JSON.parse(fs.readFileSync(configFile, 'utf8'));
const initial = config();
const { serveDebugger } = require('./debugger-socket.cjs');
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
function handleMessage(message, reply) {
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
    .then((result) => reply({ id: message.id, result }))
    .catch((error) =>
      reply({ id: message.id, result: { exceptionDetails: { text: error.message } } })
    );
}
const closeDebugger = role === 'main' ? serveDebugger(server, handleMessage) : undefined;
const port = role === 'main' ? initial.ports.debug : initial.ports[role];
server.listen(port, '127.0.0.1', () =>
  write(initial.records[role], { pid: process.pid, cwd: process.cwd(), role, port })
);
process.on('SIGTERM', () => {
  closeDebugger?.();
  server.closeAllConnections();
  server.close(() => process.exit(0));
});
