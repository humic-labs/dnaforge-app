import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createRequire } from 'node:module';
import test from 'node:test';
import { chromium } from 'playwright';
import {
  observePileupWheelReplies,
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
    const read = observer.readViewport(viewport, () => session.send('Runtime.callFunctionOn', {}));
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
