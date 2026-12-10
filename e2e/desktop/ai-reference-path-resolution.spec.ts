import {
  test,
  expect,
  createMockToolResponse,
  sendAIMessage,
  expandAIPanel,
  getReferencesFromDB,
} from './fixtures';
import { seedSequenceDocument } from './helpers/sequence-documents';
import { PUC19_GENBANK } from './helpers/sequence-fixtures';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

test.describe('Layer 5: Path Resolution', () => {
  test.beforeEach(async ({ desktopPage, canvas }) => {
    await canvas.assertCleanState();

    await desktopPage.evaluate((content) => {
      (window as unknown as DesktopTestWindow).__mockUtils.setFileTree(
        '/mock/test/workspace/data',
        [{ name: 'variants', isDirectory: true }]
      );
      (window as unknown as DesktopTestWindow).__mockUtils.setFileTree(
        '/mock/test/workspace/data/variants',
        [{ name: 'mutant-A.gb', isDirectory: false, content }]
      );
    }, PUC19_GENBANK);
  });

  test('list_files in subdirectory returns stable sequence identity for reference creation', async ({
    desktopPage,
    mockLLM,
    canvas,
  }) => {
    const documentId = await seedSequenceDocument(
      desktopPage,
      '/mock/test/workspace/data/variants/mutant-A.gb'
    );
    void canvas;
    const apiRequestBodies: unknown[] = [];
    desktopPage.on('request', (request) => {
      if (request.url().includes('api.anthropic.com') && request.method() === 'POST') {
        try {
          apiRequestBodies.push(JSON.parse(request.postData() || '{}'));
        } catch {}
      }
    });

    mockLLM.setNextResponses([
      createMockToolResponse([{ name: 'list_files', input: { path: 'workspace/data/variants' } }]),
      createMockToolResponse(
        [
          {
            name: 'create_reference',
            input: {
              entityType: 'sequence',
              displayLabel: 'mutant-A',
              documentId,
            },
          },
        ],
        'Found the file, creating reference...'
      ),
    ]);

    await expandAIPanel(desktopPage);
    await sendAIMessage(desktopPage, 'List files in data/variants and create a reference');
    await mockLLM.waitForIdle();

    expect(apiRequestBodies.length).toBeGreaterThanOrEqual(2);

    let toolResultContent: string | null = null;
    for (const body of apiRequestBodies) {
      const messages = (body as any)?.messages;
      if (!Array.isArray(messages)) continue;

      for (const msg of messages) {
        if (msg.role !== 'user' || !Array.isArray(msg.content)) continue;
        for (const block of msg.content) {
          if (block.type === 'tool_result') {
            const content =
              typeof block.content === 'string'
                ? block.content
                : Array.isArray(block.content)
                  ? block.content
                      .map((c: any) => (typeof c === 'string' ? c : c.text || ''))
                      .join('')
                  : JSON.stringify(block.content);
            if (content.includes('entries')) {
              toolResultContent = content;
            }
          }
        }
      }
    }

    expect(toolResultContent).toBeTruthy();

    const result = JSON.parse(toolResultContent!);
    const files = result.entries?.filter((e: any) => e.type === 'sequence-document') || [];
    expect(files.length).toBeGreaterThan(0);

    expect(files[0].documentId).toBe(documentId);
    expect(files[0]).not.toHaveProperty('path');

    const refs = await getReferencesFromDB(desktopPage);
    const ref = refs.find((r) => r.locator === documentId);
    expect(ref).toBeTruthy();
    expect(ref!.locator).toBe(documentId);
  });
});
