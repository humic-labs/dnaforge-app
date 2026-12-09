import { createRequire } from 'node:module';
import { exit } from 'node:process';

const require = createRequire(import.meta.url);

export function getWebSocketImpl(loadFallback = () => require('ws')) {
  if (globalThis.WebSocket) return globalThis.WebSocket;
  try {
    return loadFallback();
  } catch {
    throw new Error(
      'No WebSocket implementation available. Install ws or run on Node with WebSocket.'
    );
  }
}

function onSocket(socket, event, handler) {
  if (typeof socket.addEventListener === 'function') {
    socket.addEventListener(event, handler);
  } else {
    socket.on(event, handler);
  }
}

async function fetchJson(url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`GET ${url} failed with HTTP ${response.status}`);
  return response.json();
}

export async function findPageTarget(cdpUrl, acceptUrl = (url) => url.includes('localhost:')) {
  const targets = await fetchJson(`${cdpUrl.replace(/\/$/, '')}/json/list`);
  const page = targets.find(
    (target) =>
      target.type === 'page' &&
      target.webSocketDebuggerUrl &&
      acceptUrl(String(target.url ?? ''))
  );
  if (!page) throw new Error(`No Electron page target found at ${cdpUrl}/json/list`);
  return page;
}

export class CdpClient {
  constructor(webSocketUrl, { WebSocketImpl, rejectOnDisconnect = false } = {}) {
    this.WebSocketImpl = WebSocketImpl;
    this.rejectOnDisconnect = rejectOnDisconnect;
    this.webSocketUrl = webSocketUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.socket = null;
  }

  async connect() {
    const WebSocketImpl = this.WebSocketImpl ?? getWebSocketImpl();
    this.socket = new WebSocketImpl(this.webSocketUrl);
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Timed out connecting to CDP')), 10000);
      onSocket(this.socket, 'open', () => {
        clearTimeout(timeout);
        resolve();
      });
      onSocket(this.socket, 'error', (event) => {
        clearTimeout(timeout);
        reject(new Error(`CDP WebSocket error: ${event.message ?? 'unknown'}`));
      });
    });
    if (this.rejectOnDisconnect) {
      const rejectPending = (error) => {
        for (const pending of this.pending.values()) pending.reject(error);
        this.pending.clear();
      };
      onSocket(this.socket, 'close', () => {
        rejectPending(new Error('CDP socket closed before the probe completed.'));
      });
      onSocket(this.socket, 'error', (event) => {
        rejectPending(new Error(`CDP WebSocket error: ${event.message ?? 'unknown'}`));
      });
    }
    onSocket(this.socket, 'message', (message) => {
      const payload = JSON.parse(String(message.data ?? message));
      if (!payload.id) return;
      const pending = this.pending.get(payload.id);
      if (!pending) return;
      this.pending.delete(payload.id);
      if (payload.error) {
        pending.reject(new Error(payload.error.message ?? JSON.stringify(payload.error)));
      } else {
        pending.resolve(payload.result);
      }
    });
  }

  send(method, params = {}) {
    if (!this.socket || this.socket.readyState !== (this.WebSocketImpl?.OPEN ?? 1)) {
      throw new Error('CDP socket is not open');
    }
    const id = this.nextId++;
    const promise = new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
    this.socket.send(JSON.stringify({ id, method, params }));
    return promise;
  }

  async evaluateJson(probe, argument, timeout = 30000) {
    const expression = `(${probe.toString()})(${JSON.stringify(argument) ?? ''})`;
    const result = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true,
      timeout,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.text ?? 'Runtime.evaluate failed');
    }
    if (result.result.type !== 'string') {
      throw new Error(`Unexpected probe result type: ${result.result.type}`);
    }
    return JSON.parse(result.result.value);
  }

  close() {
    this.socket?.close();
  }
}

export async function runLocalPageProbe({ defaultUrl, command, filename, probe, argument }) {
  const fallbackUrl = 'http://127.0.0.1:9230';
  let cdpUrl = defaultUrl ?? fallbackUrl;
  for (let i = 2; i < process.argv.length; i += 1) {
    const arg = process.argv[i];
    if (arg === '--cdp') {
      cdpUrl = process.argv[++i];
    } else if (arg === '--help' || arg === '-h') {
      console.log(`Usage:
  pnpm --dir apps/desktop run ${command}
  node apps/desktop/scripts/${filename} [--cdp ${fallbackUrl}]
`);
      exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  const page = await findPageTarget(cdpUrl);
  const client = new CdpClient(page.webSocketDebuggerUrl);
  await client.connect();
  try {
    await client.send('Runtime.enable');
    const result = await client.evaluateJson(probe, argument?.());
    console.log(JSON.stringify(result, null, 2));
    if (!result.ok) exit(1);
  } finally {
    client.close();
  }
}
