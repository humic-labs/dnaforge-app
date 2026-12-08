/**
 * @vitest-environment jsdom
 */
import { Editor } from '@tiptap/core';
import { afterEach, expect, it, vi } from 'vitest';

import {
  __resetBenchlingLinkDestinationCacheForTests,
  BenchlingExternalLinkMarkerExtension,
  refreshBenchlingExternalLinkDecorations,
} from './benchling-external-link-marker';
import { getNotebookBaseExtensions } from './extensions/notebook-model-extensions';
import { resolveImportedProviderReferenceDestination } from './native-entity-links';

vi.mock('./native-entity-links', () => ({ resolveImportedProviderReferenceDestination: vi.fn() }));

const href = 'https://benchling.com/examplelab/f/lib_DemoLib1-registry/seq_DemoSeq1-pdemo666/edit';
const resolver = vi.mocked(resolveImportedProviderReferenceDestination);
const identity = 'data-provider-stable-id="seq_DemoSeq1" data-provider-object-class="sequence"';
let editor: Editor;

afterEach(() => {
  editor?.destroy();
  __resetBenchlingLinkDestinationCacheForTests();
  resolver.mockReset();
});

async function openLink(url: string, attributes = '') {
  editor = new Editor({
    extensions: [...getNotebookBaseExtensions(), BenchlingExternalLinkMarkerExtension],
    content: `<p><a href="${url}" ${attributes}>pDEMO666</a></p>`,
  });
  await refreshBenchlingExternalLinkDecorations({
    editor,
    owningRoot: '/lab/caspian',
    generation: 0,
  });
  return editor.view.dom;
}

it.each([['imported identity', identity], ['identity from the URL', '']])(
  'marks links that open in Benchling using %s',
  async (_source, attributes) => {
    resolver.mockResolvedValue({ kind: 'benchling', url: href });
    const prose = await openLink(href, attributes);
    expect(resolver).toHaveBeenCalledWith({
      href,
      label: 'pDEMO666',
      objectClass: 'sequence',
      owningRoot: '/lab/caspian',
      stableObjectId: 'seq_DemoSeq1',
    });
    const marker = prose.querySelector('[data-benchling-link-marker]');
    expect(marker?.getAttribute('data-benchling-link-destination')).toBe('external');
    expect(marker?.textContent).toBe('B↗');
    expect(marker?.getAttribute('title')).toBe('Opens in Benchling');
    expect(marker?.getAttribute('aria-label')).toBe('pDEMO666, opens in Benchling');
  }
);

it('leaves links that open inside DNAForge unmarked', async () => {
  resolver.mockResolvedValue({
    kind: 'native',
    detail: {
      entityId: 'caspian::sequence-pdemo666',
      label: 'pDEMO666',
      owningRoot: '/lab/caspian',
    },
  });
  const prose = await openLink(href, identity);
  expect(resolver).toHaveBeenCalledOnce();
  expect(prose.querySelector('a')?.getAttribute('href')).toBe(href);
  expect(prose.querySelector('[data-benchling-link-marker]')).toBeNull();
});

it('ignores links to other providers', async () => {
  const url = 'https://www.ncbi.nlm.nih.gov/nuccore/NC_001133';
  const prose = await openLink(url);
  expect(resolver).not.toHaveBeenCalled();
  expect(prose.querySelector('a')?.getAttribute('href')).toBe(url);
  expect(prose.querySelector('[data-benchling-link-marker]')).toBeNull();
});
