import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { chromium } from 'playwright';
import {
  observePileupWheelReplies,
  openStockWheelConnection,
  pileupWheelProtocolSession,
} from './pileup-wheel-reply-trace.mjs';

const require = createRequire(import.meta.url);
const requirePlaywright = createRequire(require.resolve('playwright/package.json'));
const { wsServer } = requirePlaywright('playwright-core/lib/utilsBundle');

test('pairs overlapping wheel replies with their own calls on the Playwright socket', async () => {
  const server = new wsServer({ host: '127.0.0.1', port: 0, perMessageDeflate: true });
  await once(server, 'listening');
  const wheelIds = [];
  server.on('connection', (socket) => {
    let heldReply;
    socket.on('message', (data) => {
      const { id, method, params, sessionId } = JSON.parse(data);
      let result = {};
      if (method === 'Browser.getVersion') {
        result = { product: 'Chrome/156.0.0.0', userAgent: 'Chrome/156.0.0.0' };
      } else if (method === 'Target.attachToBrowserTarget') {
        result = { sessionId: 'wheel-test' };
      }
      const reply = { id, result, sessionId };
      if (method === 'Input.dispatchMouseEvent') {
        wheelIds.push(id);
        if (params.deltaY === 1) {
          heldReply = reply;
          return;
        }
      }
      socket.send(JSON.stringify(reply));
      if (method === 'Input.dispatchMouseEvent' && heldReply) {
        socket.send(JSON.stringify({ method: 'Network.loadingFinished', params: { id } }));
        const payload = JSON.stringify(heldReply);
        socket.send(payload.slice(0, 8), { fin: false, compress: true });
        socket.send(payload.slice(8), { compress: true });
        heldReply = undefined;
      }
    });
  });

  let browser;
  try {
    browser = await chromium.connectOverCDP(`ws://127.0.0.1:${server.address().port}`, {
      timeout: 5_000,
    });
    const session = await browser.newBrowserCDPSession();
    const receiver = browser._connection.toImpl(browser)._connection._transport._ws._receiver;
    const bufferedBytes = receiver._bufferedBytes;
    receiver._bufferedBytes += 1;
    let observer;
    try {
      observer = observePileupWheelReplies(browser);
    } finally {
      receiver._bufferedBytes = bufferedBytes;
    }
    assert.ok(observer, 'The pinned Playwright driver exposes its CDP socket.');
    const wheelSession = pileupWheelProtocolSession(session);
    const records = [{}, {}];
    const completionOrder = [];
    const replies = records.map((record, index) =>
      observer
        .dispatch(wheelSession, { type: 'mouseWheel', deltaY: index + 1 }, record)
        .then(() => {
          record.callbackMs = performance.now();
          completionOrder.push(index);
        })
    );
    const sentBeforeYield = records.every(({ protocol }) =>
      Number.isFinite(protocol?.socketSendMs)
    );
    const viewport = {};
    const read = observer.evaluate(viewport, undefined, undefined, {
      evaluate: () => session.send('Runtime.callFunctionOn', {}),
    });
    await Promise.all([...replies, read]);

    assert.ok(sentBeforeYield, 'Wheel commands reach the existing socket in the sending turn.');
    assert.deepEqual(completionOrder, [1, 0]);
    assert.deepEqual(
      records.map(({ protocol }) => protocol.id),
      wheelIds
    );
    assert.equal(viewport.protocolCalls.length, 1);
    const [viewportCall] = viewport.protocolCalls;
    assert.equal(viewportCall.method, 'Runtime.callFunctionOn');
    assert.ok(!wheelIds.includes(viewportCall.id));
    assert.ok(Number.isFinite(viewportCall.socketDataMs));
    assert.ok(viewportCall.socketSendMs <= viewportCall.socketDataMs);
    assert.ok(viewportCall.socketDataMs <= viewportCall.socketReceiveMs);
    assert.ok(viewportCall.socketReceiveMs <= viewportCall.playwrightReceiveMs);
    for (const { protocol, callbackMs } of records) {
      assert.ok(Number.isFinite(protocol.socketDataMs));
      assert.ok(Number.isFinite(protocol.socketReceiveMs));
      assert.ok(Number.isFinite(protocol.playwrightReceiveMs));
      assert.ok(protocol.socketSendMs <= protocol.socketDataMs);
      assert.ok(protocol.socketDataMs <= protocol.socketReceiveMs);
      assert.ok(protocol.socketReceiveMs <= protocol.playwrightReceiveMs);
      assert.ok(protocol.playwrightReceiveMs <= callbackMs);
    }

    observer.close();
    const afterClose = {};
    await observer.dispatch(session, { type: 'mouseWheel', deltaY: 2 }, afterClose);
    assert.deepEqual(afterClose, {});
  } finally {
    await browser?.close();
    for (const socket of server.clients) socket.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('degrades to an unavailable record for a connection without a CDP socket', () => {
  assert.equal(observePileupWheelReplies({}), null);
});

test('stock wheel commands use an uncompressed page connection and pair out-of-order replies', async () => {
  const server = new wsServer({ host: '127.0.0.1', port: 0, perMessageDeflate: true });
  await once(server, 'listening');
  const requests = [];
  let extension;
  server.on('connection', (socket, request) => {
    extension = request.headers['sec-websocket-extensions'];
    socket.on('message', (data) => {
      requests.push(JSON.parse(data));
      if (requests.length === 2) {
        for (const { id } of requests.toReversed()) socket.send(JSON.stringify({ id, result: {} }));
      }
      if (requests.length === 3) {
        socket.send(JSON.stringify({ id: requests[2].id, error: { message: 'Input rejected' } }));
      }
    });
  });
  let connection;
  try {
    connection = await openStockWheelConnection(
      `ws://127.0.0.1:${server.address().port}/devtools/page/stock-wheel-test`
    );
    const params = { type: 'mouseWheel', x: 500, y: 300, deltaX: 0, deltaY: 25, modifiers: 2 };
    const records = [{}, {}];
    const completed = [];
    await Promise.all(
      records.map((record, index) =>
        connection.dispatch(params, record).then(() => completed.push(index))
      )
    );

    assert.equal(extension, undefined);
    assert.deepEqual(completed, [1, 0]);
    assert.deepEqual(
      requests,
      records.map(({ protocol }) => ({
        id: protocol.id,
        method: 'Input.dispatchMouseEvent',
        params,
      }))
    );
    assert.equal(connection.socketBytesAttached, true);
    for (const { protocol } of records) {
      assert.equal(protocol.transport, 'direct-cdp');
      assert.ok(protocol.socketSendMs <= protocol.socketDataMs);
      assert.ok(protocol.socketDataMs <= protocol.socketReceiveMs);
    }

    await assert.rejects(connection.dispatch(params, {}), /Input rejected/);
  } finally {
    connection?.close();
    for (const socket of server.clients) socket.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
});

test('stock viewport reads run the same snapshot on the uncompressed renderer connection', async () => {
  const server = new wsServer({ host: '127.0.0.1', port: 0, perMessageDeflate: true });
  await once(server, 'listening');
  server.on('connection', (socket) => {
    socket.on('message', async (data) => {
      const { id, method, params } = JSON.parse(data);
      assert.equal(method, 'Runtime.evaluate');
      assert.equal(params.returnByValue, true);
      assert.equal(params.awaitPromise, true);
      let result;
      try {
        result = { result: { value: await runInNewContext(params.expression) } };
      } catch (error) {
        result = { exceptionDetails: { text: error.message } };
      }
      socket.send(JSON.stringify({ id, result }));
    });
  });
  let connection;
  try {
    connection = await openStockWheelConnection(
      `ws://127.0.0.1:${server.address().port}/devtools/page/stock-viewport-test`
    );
    const receipt = {};
    const input = { lane: { trackId: 'lane-"1"', generationKey: 'source-1' }, readLengthBp: 150 };
    const result = await connection.evaluate(
      receipt,
      async ({ lane, readLengthBp }) => ({
        observed: { lane, readLengthBp, complete: false, pendingTiles: 0 },
        rendererTiming: { clock: 'rendererMonotonicMs', startMs: 100, endMs: 101 },
      }),
      input
    );
    assert.deepEqual(result, {
      observed: { ...input, complete: false, pendingTiles: 0 },
      rendererTiming: { clock: 'rendererMonotonicMs', startMs: 100, endMs: 101 },
    });
    assert.equal(receipt.protocolCalls.length, 1);
    const [protocol] = receipt.protocolCalls;
    assert.equal(protocol.transport, 'direct-cdp');
    assert.equal(protocol.method, 'Runtime.evaluate');
    assert.ok(protocol.socketSendMs <= protocol.socketDataMs);
    assert.ok(protocol.socketDataMs <= protocol.socketReceiveMs);
    await assert.rejects(
      connection.evaluate(
        {},
        () => {
          throw new Error('Viewport read failed');
        },
        input
      ),
      /Viewport read failed/
    );
  } finally {
    connection?.close();
    for (const socket of server.clients) socket.terminate();
    await new Promise((resolve) => server.close(resolve));
  }
});
