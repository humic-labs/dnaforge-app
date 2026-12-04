import { AsyncLocalStorage } from 'node:async_hooks';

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
  const pending = new Map();
  const originalSend = transport.send;
  const originalReceive = transport.onmessage;

  function send(message) {
    const dispatch = activeDispatch.getStore();
    if (
      dispatch &&
      message.method === 'Input.dispatchMouseEvent' &&
      message.params?.type === 'mouseWheel'
    ) {
      dispatch.protocol = {
        id: message.id,
        socketSendMs: performance.now(),
        socketReceiveMs: null,
        playwrightReceiveMs: null,
      };
      pending.set(message.id, dispatch.protocol);
    }
    return originalSend.call(this, message);
  }

  function socketMessage(data) {
    if (pending.size === 0) return;
    const receivedMs = performance.now();
    const prefix = typeof data === 'string' ? data.slice(0, 64) : data.toString('utf8', 0, 64);
    const match = /^\s*\{\s*"id"\s*:\s*(\d+)\s*[,}]/u.exec(prefix);
    const protocol = match && pending.get(Number(match[1]));
    if (protocol) protocol.socketReceiveMs = receivedMs;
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
    dispatch(session, params, receipt) {
      return activeDispatch.run(receipt, () => session.send('Input.dispatchMouseEvent', params));
    },
    close() {
      socket.off('message', socketMessage);
      if (transport.send === send) transport.send = originalSend;
      if (transport.onmessage === receive) transport.onmessage = originalReceive;
      pending.clear();
    },
  };
}
