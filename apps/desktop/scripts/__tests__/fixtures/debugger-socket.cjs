const { WebSocket, WebSocketServer } = require('ws');

function serveDebugger(httpServer, handle) {
  const server = new WebSocketServer({ server: httpServer });
  server.on('connection', (socket) => {
    socket.on('message', (bytes, binary) => {
      if (binary) return;
      handle(JSON.parse(bytes.toString('utf8')), (response) => {
        if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify(response));
      });
    });
  });
  return () => {
    for (const socket of server.clients) socket.terminate();
    server.close();
  };
}

module.exports = { serveDebugger };
