import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { expect } from '@playwright/test';
import { mockMessageStream } from '../../../e2e/helpers/mock-message-stream.mts';
import { reloadNativePage } from '../../../apps/desktop/scripts/lib/native-journey-readiness.mjs';
import { runRecordedSession } from '../../../apps/desktop/scripts/lib/recorded-native-session.mjs';

const model = 'claude-sonnet-4-6';
const message = { type: 'message', role: 'assistant', model, stop_sequence: null };

export function respond(response, text) {
  response.setHeader('content-type', 'text/event-stream');
  response.end(mockMessageStream({ messageId: 'fixture-message', model, textChunks: [text], inputTokens: 10, outputTokens: 10 }));
}

function chatProvider(endpoint, requests, held) {
  return createServer(async (request, response) => {
    try {
      const chunks = [];
      for await (const chunk of request) chunks.push(chunk);
      const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
      requests.push({ url: new URL(request.url, endpoint).href, stream: body.stream, messages: body.messages });
      if (!body.stream) {
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ ...message, id: 'fixture-title', stop_reason: 'end_turn',
          content: [{ type: 'text', text: 'Lifecycle fixture' }], usage: { input_tokens: 1, output_tokens: 1 } }));
      } else if (JSON.stringify(body.messages).includes('User request:')) {
        respond(response, 'Lifecycle fixture');
      } else {
        held.push(response);
      }
    } catch (error) {
      response.destroy(error);
    }
  });
}

export async function runChatJourney(root, drive, { terminalFault = false } = {}) {
  const options = { out: { type: 'string' } };
  if (terminalFault) options.database = { type: 'string' };
  const { values } = parseArgs({ options });
  assert.ok(values.out, 'Provide --out /absolute/external/evidence');
  if (terminalFault) assert.ok(values.database, 'Provide --database for this owned preview');
  const out = resolve(values.out);
  assert.ok(!out.startsWith(root + '/'));
  const endpoint = new URL(process.env.ANTHROPIC_BASE_URL);
  assert.ok(endpoint.protocol === 'http:' && endpoint.hostname === '127.0.0.1' && endpoint.port,
    'Use a loopback ANTHROPIC_BASE_URL with a port for this owned preview');
  mkdirSync(out, { recursive: false });
  mkdirSync(join(out, 'frames'));
  const sourceCommit = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const receipt = { sourceCommit, steps: [], requests: [], frames: [], errors: [] };
  const held = [];
  const server = chatProvider(endpoint, receipt.requests, held);
  await new Promise((done, reject) => {
    server.once('error', reject);
    server.listen(Number(endpoint.port), '127.0.0.1', done);
  });
  try {
    await runRecordedSession({ appDir: join(root, 'apps/desktop'), directory: out, receipt, video: 'journey.mp4', failureKey: 'failure' }, run);
  } finally {
    server.closeAllConnections();
    await new Promise((done) => server.close(done));
  }
  console.log(JSON.stringify({ out, passed: receipt.passed, failure: receipt.failure }));

  async function run(page, startRecording) {
    receipt.renderer = page.url();
    const database = values.database && resolve(values.database);
    if (database) {
      const { userDataPath } = await page.evaluate(() => window.electronAPI.runtime.getProvenance());
      assert.equal(realpathSync(database), realpathSync(join(userDataPath, 'dnaforge.db')),
        'Database must belong to this exact owned development profile');
      receipt.database = database;
    }
    await page.route('https://api.anthropic.com/**', async (route) => {
      const { pathname, search } = new URL(route.request().url());
      await route.fulfill({ response: await route.fetch({ url: new URL(pathname + search, endpoint).href }) });
    });
    await page.evaluate(async (model) => {
      const route = { kind: 'provider', provider: 'anthropic', model };
      const settings = { ai_provider: 'anthropic', ai_model: model, ai_assistant_route: JSON.stringify(route) };
      for (const [key, value] of Object.entries(settings)) {
        await window.electronAPI.db.execute('INSERT OR REPLACE INTO settings (key,value,updated_at) VALUES (?,?,?)', [key, value, Date.now()]);
      }
    }, model);
    if (terminalFault) await page.reload();
    else {
      receipt.startupObservations = [];
      await reloadNativePage(page, { observe: (observation) => receipt.startupObservations.push(observation) });
    }
    page.on('pageerror', (error) => receipt.errors.push(error.message));
    await startRecording();
    const rows = () => page.evaluate(async () => ({
      turns: await window.electronAPI.db.select('SELECT id,conversation_id,status,terminal_reason FROM chat_turns ORDER BY started_at'),
      messages: await window.electronAPI.db.select('SELECT id,conversation_id,turn_id,role,content FROM messages ORDER BY created_at'),
    }));
    async function step(name) {
      const file = `${receipt.steps.length + 1}.png`;
      await page.screenshot({ path: join(out, file) });
      receipt.steps.push({ name, file, at: new Date().toISOString(), rows: await rows() });
    }
    if (await page.getByText('DEV SCENARIOS', { exact: true }).isVisible()) await page.keyboard.press('Meta+Shift+L');
    await page.getByRole('button', { name: 'Ask AI', exact: true }).click();
    const input = page.getByTestId('ai-input').last();
    if (!await input.isVisible()) await page.getByRole('button', { name: /AI|Chat/ }).first().click();
    const newChat = page.getByTestId('ai-new-conversation-button');
    if (await newChat.isVisible()) await newChat.click();
    await expect(input).toBeVisible();
    const marker = `Lifecycle ${Date.now()}`;
    await input.fill(`${marker} first`);
    await input.press('Enter');
    await expect.poll(() => held.length).toBe(1);
    await step('first request active');
    await drive({ page, input, marker, rows, step, held, receipt, database });
    receipt.passed = true;
  }
}
