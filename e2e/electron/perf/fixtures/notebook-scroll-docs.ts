function cell(value: string): { type: 'text'; value: string } {
  return { type: 'text', value };
}

function makeTable(id: string, rows: number, cols: number, colWidth: number) {
  const cells = Array.from({ length: rows }, (_, r) =>
    Array.from({ length: cols }, (_, c) => cell(`r${r}c${c}`))
  );
  const columnWidths: Record<string, number> = {};
  for (let c = 0; c < cols; c++) columnWidths[String(c)] = colWidth;

  return {
    type: 'embed',
    attrs: {
      type: 'table',
      refId: id,
      data: {
        id,
        name: id,
        rows,
        cols,
        cells,
        columnWidths,
        columnLabels: Array.from({ length: cols }, (_, i) => `Col${i}`),
      },
    },
  };
}

function paragraph(text: string) {
  return {
    type: 'paragraph',
    attrs: { indent: 0 },
    content: [{ type: 'text', text }],
  };
}

function heading(text: string, level = 2) {
  return {
    type: 'heading',
    attrs: { level },
    content: [{ type: 'text', text }],
  };
}

const filler =
  'Notebook scroll stress paragraph. Restriction digest, ligation, transformation, ' +
  'colony PCR, sequencing confirmation, and miniprep quantification. '.repeat(4);

export function buildNotebookScrollHeavyDoc(): { type: 'doc'; content: unknown[] } {
  const content: unknown[] = [
    heading('Notebook scroll stress fixture', 1),
    paragraph(
      'Interleaved wide tables force Chromium nested scrollports. Prose between ' +
        'tables ensures the notebook overflow-auto pane is the intended scroll target.'
    ),
  ];

  for (let i = 0; i < 8; i++) {
    content.push(heading(`Section ${i + 1}`));
    content.push(paragraph(filler));
    content.push(makeTable(`scroll-table-${i}`, 6, 10, 180));
    content.push(paragraph(filler));
  }

  content.push(paragraph('End of fixture.'));
  return { type: 'doc', content };
}

export function buildNotebookScrollWithStructureDoc(): { type: 'doc'; content: unknown[] } {
  const base = buildNotebookScrollHeavyDoc();
  (base.content as unknown[]).splice(6, 0, {
    type: 'embed',
    attrs: {
      type: 'structure3d',
      refId: 'structure3d-scroll-stress-1',
      data: {
        _fresh: false,
        source: 'pdb',
        sourceId: '4OO8',
        label: '4OO8',
        title: 'Cas9 scroll stress',
        representation: 'cartoon',
        colorMode: 'chainid',
        showWater: false,
        spin: false,
        enableOutlines: false,
        enableAO: false,
        showSurfaceOverlay: false,
      },
    },
  });
  return base;
}
