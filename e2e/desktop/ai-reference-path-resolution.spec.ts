import { sendReferenceTurn } from './helpers/reference-tool-turn';
import { test, expect, createMockToolResponse, getReferencesFromDB } from './fixtures';
import { seedSequenceDocument } from './helpers/sequence-documents';
import { PUC19_GENBANK } from './helpers/sequence-fixtures';
import { extractToolTraffic } from '../helpers/tool-failure-gate';

test.describe('Layer 5: Path Resolution', () => {
  test.beforeEach(async ({ desktopPage, canvas }) => {
    await canvas.assertCleanState();

    await desktopPage.evaluate((content) => {
      window.__mockUtils!.setFileTree('/mock/test/workspace/data', [
        { name: 'variants', isDirectory: true },
      ]);
      window.__mockUtils!.setFileTree('/mock/test/workspace/data/variants', [
        { name: 'mutant-A.gb', isDirectory: false, content },
      ]);
    }, PUC19_GENBANK);
  });

  test('list_files in subdirectory returns stable sequence identity for reference creation', async ({
    desktopPage,
    mockLLM,
  }) => {
    const documentId = await seedSequenceDocument(
      desktopPage,
      '/mock/test/workspace/data/variants/mutant-A.gb'
    );
    await sendReferenceTurn(
      desktopPage,
      mockLLM,
      {
        prompt: 'List files in data/variants and create a reference',
        reply: 'Found the file, creating reference...',
        reference: {
          entityType: 'sequence',
          displayLabel: 'mutant-A',
          documentId,
        },
      },
      createMockToolResponse([{ name: 'list_files', input: { path: 'workspace/data/variants' } }])
    );

    const requests = mockLLM.getCapturedRequestBodies();
    expect(requests.length).toBeGreaterThanOrEqual(2);
    const traffic = extractToolTraffic(requests);
    const list = traffic.calls.find((call) => call.name === 'list_files');
    expect(list).toBeDefined();
    const result = traffic.results.find((row) => row.toolUseId === list!.id);
    expect(result?.isError).toBe(false);
    const content = JSON.parse(result!.content);
    const payload = Array.isArray(content)
      ? JSON.parse(
          content.map((block) => (typeof block === 'string' ? block : block.text || '')).join('')
        )
      : content;
    const files = payload.entries.filter(
      (entry: { type: string }) => entry.type === 'sequence-document'
    );
    expect(files.length).toBeGreaterThan(0);

    expect(files[0].documentId).toBe(documentId);
    expect(files[0]).not.toHaveProperty('path');

    const refs = await getReferencesFromDB(desktopPage);
    const ref = refs.find((r) => r.locator === documentId);
    expect(ref).toBeTruthy();
    expect(ref!.locator).toBe(documentId);
  });
});
