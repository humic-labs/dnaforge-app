import { AsyncLocalStorage } from 'node:async_hooks';
import { once } from 'node:events';
import { createRequire } from 'node:module';

export function pileupWheelProtocolSession(session) {
  const protocol = session._connection?.toImpl?.(session);
  return typeof protocol?.send === 'function' ? protocol : session;
}

function observeSocketBytes(webSocket) {
  const socket = webSocket._socket;
  const receiver = webSocket._receiver;
  if (!socket || typeof receiver?.consume !== 'function' || receiver._bufferedBytes !== 0) {
    return null;
  }

  const chunks = [];
  const originalConsume = receiver.consume;
  let receivedBytes = 0;
  let consumedBytes = 0;
  let receivedMs = null;

  function onData(buffer) {
    receivedBytes += buffer.length;
    chunks.push({ end: receivedBytes, receivedMs: performance.now() });
  }

  function consume(size) {
    const buffer = originalConsume.call(this, size);
    if (size > 0) {
      consumedBytes += size;
      while (chunks[0] && chunks[0].end < consumedBytes) chunks.shift();
      const chunk = chunks[0];
      receivedMs = chunk?.receivedMs ?? null;
      if (chunk?.end === consumedBytes) chunks.shift();
    }
    return buffer;
  }

  socket.prependListener('data', onData);
  receiver.consume = consume;
  return {
    receivedMs: () => receivedMs,
    close() {
      socket.off('data', onData);
      if (receiver.consume === consume) receiver.consume = originalConsume;
      chunks.length = 0;
    },
  };
}

export function observePileupWheelReplies(browser) {
  const transport = browser._connection?.toImpl?.(browser)?._connection?._transport;
  const socket = transport?._ws;
  if (
    typeof socket?.prependListener !== 'function' ||
    typeof transport.send !== 'function' ||
    typeof transport.onmessage !== 'function'
  ) {
    return null;
  }

  const activeDispatch = new AsyncLocalStorage();
  let socketBytes = null;
  const pending = new Map();
  const originalSend = transport.send;
  const originalReceive = transport.onmessage;

  function send(message) {
    const capture = activeDispatch.getStore();
    const wheel =
      capture?.wheel &&
      message.method === 'Input.dispatchMouseEvent' &&
      message.params?.type === 'mouseWheel';
    const viewport =
      capture?.viewport &&
      (message.method === 'Runtime.evaluate' || message.method === 'Runtime.callFunctionOn');
    if (wheel || viewport) {
      socketBytes ??= observeSocketBytes(socket);
      const protocol = {
        id: message.id,
        socketSendMs: performance.now(),
        socketDataMs: null,
        socketReceiveMs: null,
        playwrightReceiveMs: null,
      };
      if (wheel) capture.wheel.protocol = protocol;
      else capture.viewport.push(Object.assign(protocol, { method: message.method }));
      pending.set(message.id, protocol);
    }
    return originalSend.call(this, message);
  }

  function socketMessage(data) {
    if (pending.size === 0) return;
    const receivedMs = performance.now();
    const prefix = typeof data === 'string' ? data.slice(0, 64) : data.toString('utf8', 0, 64);
    const match = /^\s*\{\s*"id"\s*:\s*(\d+)\s*[,}]/u.exec(prefix);
    const protocol = match && pending.get(Number(match[1]));
    if (protocol) {
      protocol.socketDataMs = socketBytes?.receivedMs() ?? null;
      protocol.socketReceiveMs = receivedMs;
    }
  }

  function receive(message) {
    const protocol = pending.get(message.id);
    if (protocol) {
      protocol.playwrightReceiveMs = performance.now();
      pending.delete(message.id);
    }
    return originalReceive.call(this, message);
  }

  socket.prependListener('message', socketMessage);
  transport.send = send;
  transport.onmessage = receive;

  return {
    get socketBytesAttached() {
      return socketBytes !== null;
    },
    dispatch(session, params, receipt) {
      return activeDispatch.run({ wheel: receipt }, () =>
        session.send('Input.dispatchMouseEvent', params)
      );
    },
    readViewport(evaluation, read, input, page) {
      evaluation.protocolCalls = [];
      return activeDispatch.run({ viewport: evaluation.protocolCalls }, () =>
        page.evaluate(read, input)
      );
    },
    close() {
      socket.off('message', socketMessage);
      if (transport.send === send) transport.send = originalSend;
      if (transport.onmessage === receive) transport.onmessage = originalReceive;
      socketBytes?.close();
      pending.clear();
    },
  };
}

export async function openStockWheelConnection(endpoint) {
  const url = new URL(endpoint);
  if (url.protocol !== 'ws:' || url.hostname !== '127.0.0.1') {
    throw new Error('The wheel connection requires the local renderer debug endpoint.');
  }
  const require = createRequire(import.meta.url);
  const requirePlaywright = createRequire(require.resolve('playwright/package.json'));
  const { ws: WebSocket } = requirePlaywright('playwright-core/lib/utilsBundle');
  const socket = new WebSocket(url, { perMessageDeflate: false, handshakeTimeout: 5000 });
  const pending = new Map();
  let nextId = 0;
  let socketBytes = null;

  function rejectPending(error) {
    for (const { reject } of pending.values()) reject(error);
    pending.clear();
  }

  socket.on('error', rejectPending);
  socket.on('close', () => rejectPending(new Error('The renderer closed the wheel connection.')));
  socket.on('message', (data) => {
    const receivedMs = performance.now();
    let response;
    try {
      response = JSON.parse(data.toString());
    } catch (error) {
      rejectPending(error);
      socket.close();
      return;
    }
    const request = pending.get(response?.id);
    if (!request) return;
    pending.delete(response.id);
    request.protocol.socketDataMs = socketBytes?.receivedMs() ?? null;
    request.protocol.socketReceiveMs = receivedMs;
    if (response.error) request.reject(new Error(response.error.message));
    else request.resolve(response.result);
  });

  function send(method, params, protocol) {
    if (socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error('The stock renderer connection is closed.'));
    }
    socketBytes ??= observeSocketBytes(socket);
    const id = ++nextId;
    Object.assign(protocol, {
      id,
      transport: 'direct-cdp',
      socketSendMs: performance.now(),
      socketDataMs: null,
      socketReceiveMs: null,
    });
    return new Promise((resolve, reject) => {
      pending.set(id, { protocol, resolve, reject });
      socket.send(JSON.stringify({ id, method, params }), (error) => {
        if (error && pending.delete(id)) reject(error);
      });
    });
  }

  await once(socket, 'open');
  return {
    get socketBytesAttached() {
      return socketBytes !== null;
    },
    dispatch(params, receipt) {
      const protocol = {};
      receipt.protocol = protocol;
      return send('Input.dispatchMouseEvent', params, protocol);
    },
    async readViewport(receipt, read, input) {
      const method = 'Runtime.evaluate';
      const protocol = { method };
      receipt.protocolCalls = [protocol];
      const response = await send(
        method,
        {
          expression: `(${read})(${JSON.stringify(input)})`,
          returnByValue: true,
          awaitPromise: true,
        },
        protocol
      );
      if (response.exceptionDetails) {
        throw new Error(
          response.exceptionDetails.exception?.description ?? response.exceptionDetails.text
        );
      }
      return response.result.value;
    },
    close() {
      socketBytes?.close();
      socket.close();
    },
  };
}
