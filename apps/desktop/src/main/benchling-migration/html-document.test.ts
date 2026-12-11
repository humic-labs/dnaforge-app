import { describe, expect, it } from 'vitest';

import type { SourceObject } from '../../shared/benchling-migration';
import { buildSyntheticNativeExportZip } from './__fixtures__/native-export-zip-fixture';
import { buildNotebookHtmlProjection } from './notebook-html-projection';
import {
  decodeBenchlingNativeExport,
  decodeSyntheticReplayBytes,
  relationshipsFromStandaloneBenchlingHtml,
} from './native-export-decoder';

function projectNotebook(html: string) {
  const source: SourceObject = {
    id: 'etr_HtmlParserTest1',
    stableId: 'etr_HtmlParserTest1',
    sourceType: 'notebook_entry',
    name: 'HTML parser test',
    aliases: [],
    sourceUrl: 'https://benchling.com/example/etr_HtmlParserTest1',
    attachmentHashes: [],
    memberships: [],
    metadata: {},
    relationships: [],
    content: { html },
  };
  return buildNotebookHtmlProjection(source, {
    capturedAt: '2026-08-30T00:00:00.000Z',
    converterVersion: 'test',
    attachments: [
      {
        sourceRef: 'images/gel-1.png',
        hash: `sha256:${'1'.repeat(64)}`,
        workspacePath: 'attachments/gel-1.png',
        fileName: 'gel-1.png',
        mediaType: 'image/png',
      },
      {
        sourceRef: 'images/gel-2.png',
        hash: `sha256:${'2'.repeat(64)}`,
        workspacePath: 'attachments/gel-2.png',
        fileName: 'gel-2.png',
        mediaType: 'image/png',
      },
    ],
    supportedFormulaNames: [],
  });
}

async function decodeZipEntries(
  entries: Array<{ path: string; bytes: string }>,
  replayRegistrySchema = false
) {
  const fixture = buildSyntheticNativeExportZip(entries);
  const input = {
    source: {
      kind: 'bytes' as const,
      logicalFilename: 'parser-test.zip',
      bytes: fixture.bytes,
      expectedSha256: fixture.sha256,
      expectedSizeBytes: fixture.sizeBytes,
      duplicateSupportEntryPolicy: 'identical_root_benchling_css' as const,
    },
    context: {
      snapshotId: 'html-parser-test',
      capturedAt: '2026-08-30T00:00:00.000Z',
      archivePartId: 'local-export:html-parser-test',
      sourceUrlPrefix: null,
      localBundleAuthority: {
        schema: 'dnaforge.benchling.local-native-export-authority.v1' as const,
        logicalFilename: 'parser-test.zip',
        sha256: fixture.sha256,
      },
    },
  };
  return replayRegistrySchema
    ? decodeSyntheticReplayBytes(input)
    : decodeBenchlingNativeExport({ ...input, controlMetadata: { source: 'none' } });
}

describe('Benchling HTML, CSV, and FASTA parsing', () => {
  it('preserves notebook body after script and style blocks containing quotes, comparisons, and nested tag literals', () => {
    const html = [
      '<!doctype html><html><head>',
      '<title>Entry &amp; 37&deg;C</title>',
      `<script>if (a < b) { const msg = "don't swallow"; const nested = "<script>"; }</script>`,
      `<style>.note::before { content: "<style> don't"; }</style>`,
      '</head><body>',
      '<p>Incubate 10&mu;L at 37&deg;C &plusmn; 0.5&deg;C with &alpha;/&beta; primer (2&times; buffer &ndash; user&rsquo;s mix).</p>',
      '</body></html>',
    ].join('');

    const projected = projectNotebook(html);
    const serialized = JSON.stringify(projected.document.content);
    expect(serialized).toContain(
      'Incubate 10μL at 37°C ± 0.5°C with α/β primer (2× buffer – user’s mix).'
    );
    expect(serialized).not.toContain('&mu;');
    expect(serialized).not.toContain('&deg;');
    expect(serialized).not.toContain('&plusmn;');
    expect(serialized).not.toContain("don't swallow");
  });

  it('preserves all images, captions, and surrounding text inside figures', () => {
    const html = [
      '<figure>',
      '<img src="images/gel-1.png" alt="Gel lane A" />',
      '<img src="images/gel-2.png" alt="Gel lane B" />',
      '<figcaption>Figure 1: 10&mu;L digest</figcaption>',
      '<p>Additional densitometry notes.</p>',
      '</figure>',
    ].join('');

    const projected = projectNotebook(html);
    const nodes = projected.document.content.content ?? [];
    const imageNodes = nodes.filter(
      (node) => node.type === 'embed' && node.attrs?.type === 'image'
    );
    expect(imageNodes).toHaveLength(2);
    expect(imageNodes.map((node) => node.attrs?.data?.alt)).toEqual(['Gel lane A', 'Gel lane B']);
    const serialized = JSON.stringify(projected.document.content);
    expect(serialized).toContain('Figure 1: 10μL digest');
    expect(serialized).toContain('Additional densitometry notes.');
  });

  it('keeps single-image figure captions while preserving trailing figure text', () => {
    const html = [
      '<figure>',
      '<img src="images/gel-1.png" alt="Single gel" />',
      '<figcaption>Primary caption</figcaption>',
      '<p>Footnote preserved</p>',
      '</figure>',
    ].join('');

    const projected = projectNotebook(html);
    const nodes = projected.document.content.content ?? [];
    const imageNode = nodes.find((node) => node.type === 'embed' && node.attrs?.type === 'image');
    expect(imageNode?.attrs?.data).toMatchObject({
      alt: 'Single gel',
      caption: 'Primary caption',
    });
    expect(JSON.stringify(projected.document.content)).toContain('Footnote preserved');
  });

  it('extracts protocol overview and steps with nested sections and greater-than signs in attributes', async () => {
    const protocolHtml = [
      '<!doctype html><html><body>',
      '<section data-benchling-overview data-note="pH > 7.2"><p>Overview</p><section class="sub"><p>Nested overview details</p></section></section>',
      '<section data-benchling-step-id="step-alpha" data-rule="temp > 37"><h2>37&deg;C &alpha; Incubation</h2><section class="nested"><p>Sub-step body</p></section><p>After nested section</p></section>',
      '</body></html>',
    ].join('');

    const decoded = await decodeZipEntries([
      { path: 'Protocols/Incubation (prt_STEPNEST1).html', bytes: protocolHtml },
    ]);
    const protocol = decoded.sourceObjects.find((object) => object.stableId === 'prt_STEPNEST1');
    expect(protocol?.sourceType).toBe('protocol');
    const content = protocol?.content as {
      overviewHtml: string;
      steps: Array<{ sourceStepId: string; title: string; html: string }>;
    };
    expect(content.overviewHtml).toContain('Nested overview details');
    expect(content.steps).toHaveLength(1);
    expect(content.steps[0].sourceStepId).toBe('step-alpha');
    expect(content.steps[0].title).toBe('37°C α Incubation');
    expect(content.steps[0].html).toContain('Sub-step body');
    expect(content.steps[0].html).toContain('After nested section');
  });

  it('extracts embedded entry card relationships from non-div tags and decodes scientific entities', () => {
    const html = [
      '<section class="note-entry" data-test-component="NoteDropTarget" data-test-element="noteLinkedFilePreview">',
      '<span data-test-element="previewItemName">Buffer 10&mu;L &ndash; 37&deg;C</span>',
      '</section>',
      '<article class="note-entry" data-test-component="NoteDropTarget" data-test-element="noteLinkedFilePreview">',
      '<p class="note-itemName">Plasmid &alpha;&nbsp;stock</p>',
      '</article>',
    ].join('');

    const relationships = relationshipsFromStandaloneBenchlingHtml(
      'etr_SOURCE1',
      html,
      'Corpus/Source (etr_SOURCE1).html'
    );
    expect(relationships.map((rel) => rel.evidence[0]?.value)).toEqual([
      'Buffer 10μL – 37°C',
      'Plasmid α stock',
    ]);
  });

  it('preserves CR-only rows, duplicate headers, and extra columns in delimited registry tables', async () => {
    const schemaJson = JSON.stringify({
      schema: 'benchling.registry-schema.v1',
      sourceSchemaId: 'ts_TESTSCHEMA',
      sourceRevisionId: 'ts_TESTSCHEMA_v1',
      name: 'reagent',
      displayName: 'Reagent',
      recordPaths: ['Registry/Reagents.csv'],
      fields: [
        {
          sourceFieldId: 'notes',
          definition: { key: 'notes', label: 'Notes', type: 'text' },
        },
      ],
    });
    const csv =
      'id,Name,Notes,Notes\rbfi_ROW001,Alpha,Primary note,Secondary note,Extra trailing value';

    const decoded = await decodeZipEntries(
      [
        { path: 'Registry/reagents.schema.json', bytes: schemaJson },
        { path: 'Registry/Reagents.csv', bytes: csv },
      ],
      true
    );
    const record = decoded.sourceObjects.find((object) => object.stableId === 'bfi_ROW001');
    expect(record?.sourceType).toBe('registry_record');
    const content = record?.content as { originalRow: Record<string, unknown> };
    expect(content.originalRow).toMatchObject({
      id: 'bfi_ROW001',
      Name: 'Alpha',
      Notes: 'Primary note',
      'Notes (2)': 'Secondary note',
      'Column 5': 'Extra trailing value',
    });
  });

  it('records gap provenance and warning when aligned FASTA sequences contain gap characters', async () => {
    const fasta = '>seq_ALIGN01 Aligned plasmid\nATG--CGT..AA\n';
    const decoded = await decodeZipEntries([
      { path: 'Sequences/Aligned (seq_ALIGN01).fasta', bytes: fasta },
    ]);
    const sequence = decoded.sourceObjects.find((object) => object.stableId === 'seq_ALIGN01');
    expect(sequence?.sourceType).toBe('dna_sequence');
    expect((sequence?.content as { bases: string }).bases).toBe('ATGCGTAA');
    expect(sequence?.metadata).toMatchObject({
      fastaGapCharactersStripped: 4,
      alignedSequence: 'ATG--CGT..AA',
    });
    expect(sequence?.metadata.warnings).toEqual([
      expect.stringContaining('4 alignment gap character(s)'),
    ]);
  });
});
