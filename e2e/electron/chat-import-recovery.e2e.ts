// @electron-lane linux

import { collectPageErrors, expect, test } from './electron-fixtures';
import { setupAIChat } from './helpers/ai-chat-mock';
import { pngAttachment } from '../helpers/test-attachments';
import {
  approveExpectedToolMutations,
  DISCOVER_TOOLS_WIRE_NAME,
} from './helpers/ai-tool-call-mock';

test('a closed sequence import is immediately readable and its explanatory answer survives reload', async ({
  page,
  workspace,
}) => {
  test.setTimeout(180_000);
  const errors = collectPageErrors(page);
  page.on('console', (message) => {
    if (message.text().startsWith('import-recovery-request')) console.log(message.text());
  });
  await setupAIChat(page);
  const script = { sourcePath: workspace.gbFile, discoverName: DISCOVER_TOOLS_WIRE_NAME };
  await page.evaluate(({ sourcePath, discoverName }) => {
    const app = window as typeof window & {
      __importRecovery?: { documentId: string; reads: unknown[]; failure?: string };
    };
    const originalFetch = window.fetch.bind(window);
    let phase = 0;
    let round = 0;
    let discovered = false;
    function objects(value: unknown): Record<string, unknown>[] {
      if (typeof value === 'string') {
        try {
          return objects(JSON.parse(value));
        } catch {
          return [];
        }
      }
      if (Array.isArray(value)) return value.flatMap(objects);
      if (value && typeof value === 'object')
        return [value as Record<string, unknown>, ...Object.values(value).flatMap(objects)];
      return [];
    }
    function response(calls: Array<{ name: string; input: unknown }>, text = '') {
      round += 1;
      const events: Array<[string, unknown]> = [
        [
          'message_start',
          {
            type: 'message_start',
            message: {
              id: `message-${round}`,
              type: 'message',
              role: 'assistant',
              content: [],
              model: 'claude-sonnet-4-20250514',
              stop_reason: null,
              stop_sequence: null,
              usage: { input_tokens: 10, output_tokens: 1 },
            },
          },
        ],
      ];
      const blocks = [
        ...(text ? [{ type: 'text', text }] : []),
        ...calls.map((call, index) => ({
          type: 'tool_use',
          id: `tool-${round}-${index}`,
          ...call,
        })),
      ];
      blocks.forEach((content_block, index) => {
        events.push([
          'content_block_start',
          {
            type: 'content_block_start',
            index,
            content_block:
              content_block.type === 'text'
                ? { type: 'text', text: '' }
                : { ...content_block, input: {} },
          },
        ]);
        events.push([
          'content_block_delta',
          {
            type: 'content_block_delta',
            index,
            delta:
              content_block.type === 'text'
                ? { type: 'text_delta', text: (content_block as { text: string }).text }
                : {
                    type: 'input_json_delta',
                    partial_json: JSON.stringify((content_block as { input: unknown }).input),
                  },
          },
        ]);
        events.push(['content_block_stop', { type: 'content_block_stop', index }]);
      });
      events.push([
        'message_delta',
        {
          type: 'message_delta',
          delta: {
            stop_reason: calls.length ? 'tool_use' : 'end_turn',
            stop_sequence: null,
          },
          usage: { output_tokens: 20 },
        },
      ]);
      events.push(['message_stop', { type: 'message_stop' }]);
      return new Response(
        events
          .map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
          .join(''),
        {
          status: 200,
          headers: { 'Content-Type': 'text/event-stream' },
        }
      );
    }
    window.fetch = async (input, init) => {
      const url =
        typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('api.anthropic.com/v1/models'))
        return new Response(
          JSON.stringify({
            data: [{ id: 'claude-sonnet-4-20250514', display_name: 'Claude Sonnet' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      if (!url.includes('api.anthropic.com/v1/messages')) return originalFetch(input, init);
      const request = JSON.parse(String(init?.body ?? '{}'));
      console.info(
        'import-recovery-request',
        JSON.stringify({
          phase,
          stream: request.stream,
          hasImport: request.tools?.some(
            (tool: { name: string }) => tool.name === 'import_sequence'
          ),
          messages: request.messages?.length,
        })
      );
      if (!request.stream)
        return new Response(
          JSON.stringify({
            id: 'import-recovery-title',
            type: 'message',
            role: 'assistant',
            model: 'claude-sonnet-4-20250514',
            content: [{ type: 'text', text: 'Closed import recovery' }],
            stop_reason: 'end_turn',
            stop_sequence: null,
            usage: { input_tokens: 1, output_tokens: 4 },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        );
      const offers = (name: string) =>
        request.tools?.some((tool: { name: string }) => tool.name === name);
      // Direct API turns offer app tools only after discovery.
      if (!offers('import_sequence') && offers(discoverName) && !discovered) {
        discovered = true;
        return response(
          ['import_sequence', 'get_sequence', 'find_features', 'sequence_document'].map(
            (query) => ({ name: discoverName, input: { query } })
          )
        );
      }
      if (!offers('import_sequence')) return response([], 'Closed import recovery');
      const recorded = objects(request.messages);
      if (phase++ === 0)
        return response([
          {
            name: 'import_sequence',
            input: {
              source: { kind: 'local_file', path: sourcePath },
              copyWithinProject: true,
              destinationFolder: 'imports',
              name: 'Immediate closed import',
              open: false,
            },
          },
        ]);
      if (phase === 2) {
        const imported = recorded.find(
          (item) => item.imported === true && typeof item.documentId === 'string'
        );
        if (!imported)
          throw new Error(
            `The actual import tool returned no document identity: ${JSON.stringify(recorded.slice(-8)).slice(0, 4000)}`
          );
        const documentId = imported.documentId as string;
        app.__importRecovery = { documentId, reads: [] };
        return response([
          { name: 'get_sequence', input: { documentId } },
          { name: 'find_features', input: { documentId } },
          { name: 'sequence_document', input: { documentId, operation: { kind: 'inspect' } } },
        ]);
      }
      app.__importRecovery!.reads = recorded.filter(
        (item) => item.documentId === app.__importRecovery!.documentId
      );
      if (recorded.some((item) => item.ok === false || item.exists === false))
        throw new Error('The actual immediate import readback failed.');
      return response(
        [],
        'I imported the source and read it while its tab stayed closed. The draft remains incomplete. Which target species should I use?'
      );
    };
  }, script);
  const answerText = 'The draft remains incomplete. Which target species should I use?';
  await page
    .getByTestId('ai-input')
    .fill(
      'Import a distinct copy of this fixture, keep it closed and inspect its sequence and features.'
    );
  await test.info().attach('import-request', pngAttachment(await page.screenshot()));
  await page.getByTestId('chat-send-button').click();
  await approveExpectedToolMutations(page, ['import_sequence', 'sequence_document']);
  const answer = page.getByTestId('assistant-message').last();
  await expect(answer).toContainText(answerText, { timeout: 90_000 });
  await expect(answer.locator('[data-testid^="ref-chip-"]')).toHaveCount(1);
  const snapshot = await page.evaluate(async () => {
    const app = window as typeof window & {
      __importRecovery: { documentId: string; reads: Array<Record<string, unknown>> };
    };
    const documentId = app.__importRecovery.documentId;
    const bindings = await window.electronAPI.db.select(
      'SELECT entity_id FROM catalog_entity_files WHERE entity_id = ? AND status = ?',
      [documentId, 'current']
    );
    const tabs = Object.values(window.__test!.getCanvasStore().panels).flatMap(
      (panel) => panel.tabs
    );
    return {
      documentId,
      bindings,
      open: tabs.some((tab) => tab.entityId === documentId),
      reads: app.__importRecovery.reads,
    };
  });
  expect(snapshot.bindings).toEqual([{ entity_id: snapshot.documentId }]);
  expect(snapshot.open).toBe(false);
  expect(snapshot.reads.some((read) => read.exists === true && Number(read.length) > 0)).toBe(true);
  await test.info().attach('immediate-readback', {
    body: Buffer.from(JSON.stringify(snapshot)),
    contentType: 'application/json',
  });
  await test.info().attach('closed-import-answer', pngAttachment(await page.screenshot()));
  await page.reload();
  await expect(page.getByTestId('assistant-message').last()).toContainText(answerText);
  const chip = page.getByTestId('assistant-message').last().locator('[data-testid^="ref-chip-"]');
  await expect(chip).toHaveCount(1);
  await chip.click();
  await expect
    .poll(() =>
      page.evaluate(
        (id) =>
          Object.values(window.__test!.getCanvasStore().panels)
            .flatMap((panel) => panel.tabs)
            .some((tab) => tab.type === 'sequence' && tab.entityId === id),
        snapshot.documentId
      )
    )
    .toBe(true);
  await test.info().attach('reopened-import', pngAttachment(await page.screenshot()));
  expect(errors).toEqual([]);
  await expect(page.getByTestId('ai-error')).toHaveCount(0);
});
