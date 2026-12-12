function requestRenderer(url, method, params, timeoutMs, closeResponse = 'wait') {
  return new Promise((resolve, reject) => {
    let socket;
    let settled = false;
    let timer;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket?.close();
      } catch {}
      if (error) reject(error);
      else resolve(value);
    };
    const startDeadline = () =>
      setTimeout(() => finish(new Error('Renderer debugger deadline exceeded')), timeoutMs);
    timer =
      closeResponse === 'reject'
        ? setTimeout(() => finish(new Error('Timed out connecting to CDP')), 10000)
        : startDeadline();
    try {
      const DebuggerSocket = globalThis.WebSocket ?? require('ws');
      socket = new DebuggerSocket(url.href);
      if (closeResponse === 'empty') socket.addEventListener('close', () => finish(null, null));
      else if (closeResponse === 'reject')
        socket.addEventListener('close', () =>
          finish(new Error('CDP socket closed before the probe completed.'))
        );
      socket.addEventListener('error', () => finish(new Error('Renderer debugger disconnected')));
      socket.addEventListener('open', () => {
        if (closeResponse === 'reject') {
          clearTimeout(timer);
          timer = startDeadline();
        }
        socket.send(JSON.stringify({ id: 1, method, params }));
      });
      socket.addEventListener('message', (event) => {
        try {
          const message = JSON.parse(String(event.data));
          if (message.id === 1) finish(null, message);
        } catch (error) {
          finish(error);
        }
      });
    } catch (error) {
      finish(error);
    }
  });
}

module.exports = { requestRenderer };
