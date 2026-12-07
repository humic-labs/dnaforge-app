import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

function getWebSocketImpl() {
  if (globalThis.WebSocket) return globalThis.WebSocket;
  try {
    return require('ws');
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

export async function findPageTarget(cdpUrl) {
  const targets = await fetchJson(`${cdpUrl.replace(/\/$/, '')}/json/list`);
  const page = targets.find(
    (target) =>
      target.type === 'page' &&
      target.webSocketDebuggerUrl &&
      String(target.url ?? '').includes('localhost:')
  );
  if (!page) throw new Error(`No Electron page target found at ${cdpUrl}/json/list`);
  return page;
}

export class CdpClient {
  constructor(webSocketUrl) {
    this.webSocketUrl = webSocketUrl;
    this.nextId = 1;
    this.pending = new Map();
    this.socket = null;
  }

  async connect() {
    const WebSocketImpl = getWebSocketImpl();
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
    if (!this.socket || this.socket.readyState !== 1) {
      throw new Error('CDP socket is not open');
    }
    const id = this.nextId++;
    const promise = new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
    });
    this.socket.send(JSON.stringify({ id, method, params }));
    return promise;
  }

  close() {
    this.socket?.close();
  }
}
