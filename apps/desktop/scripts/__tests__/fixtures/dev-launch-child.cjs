#!/usr/bin/env node

const fs = require('node:fs');
const http = require('node:http');
const { serveDebugger } = require('./debugger-socket.cjs');
const path = require('node:path');

const appDir = process.cwd();
const controlPath = path.join(appDir, 'launch-control.json');
const recordPath = path.join(appDir, 'launch-child.json');
const rendererPort = Number(process.env.DESKTOP_DEV_PORT);
const debugPort = Number(process.env.DESKTOP_DEBUG_PORT);
const control = () => JSON.parse(fs.readFileSync(controlPath, 'utf8'));
const rendererUrl = `http://127.0.0.1:${rendererPort}/`;
const renderer = http.createServer((_req, res) => {
  res.setHeader('Content-Type', 'text/html');
  res.end('<!doctype html><title>DNAForge</title><div id="root"></div>');
});
const debug = http.createServer((req, res) => {
  res.setHeader('Content-Type', 'application/json');
  if (req.url !== '/json/list') {
    res.statusCode = 404;
    res.end('{}');
    return;
  }
  res.end(
    JSON.stringify([
      {
        id: 'dev-stack-product-window',
        type: 'page',
        url: rendererUrl,
        webSocketDebuggerUrl: `ws://127.0.0.1:${debugPort}/devtools/page/dev-stack-product-window`,
      },
    ])
  );
});
const closeDebugger = serveDebugger(debug, (message, reply) => {
  const current = control();
  fs.appendFileSync(path.join(appDir, 'cdp-requests.jsonl'), JSON.stringify(message) + '\n');
  if (message.method === 'Runtime.evaluate') {
    if (
      !message.params?.expression?.includes('startup') ||
      !message.params.expression.includes('getState')
    ) {
      reply({
        id: message.id,
        result: { exceptionDetails: { text: 'Missing startup.getState probe' } },
      });
      return;
    }
    reply({
      id: message.id,
      result: {
        result: {
          type: 'object',
          value: {
            loadId: current.loadId ?? 'dev-stack-current-load',
            pageLoaded: Boolean(current.pageLoaded),
            shellReady: Boolean(current.shellReady),
          },
        },
      },
    });
  } else reply({ id: message.id, result: {} });
});

Promise.all([
  new Promise((resolve) => renderer.listen(rendererPort, '127.0.0.1', resolve)),
  new Promise((resolve) => debug.listen(debugPort, '127.0.0.1', resolve)),
]).then(() => {
  const cache = path.join(appDir, 'node_modules/.vite/deps/cache-sentinel.js');
  fs.writeFileSync(
    `${recordPath}.tmp`,
    JSON.stringify({
      pid: process.pid,
      args: process.argv.slice(2),
      cache: fs.existsSync(cache) ? fs.readFileSync(cache, 'utf8') : null,
    })
  );
  fs.renameSync(`${recordPath}.tmp`, recordPath);
  if (control().exitCode) process.exit(control().exitCode);
});

process.on('SIGTERM', () => {
  closeDebugger();
  renderer.close();
  debug.close(() => process.exit(0));
});
