import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { assertCdsComparisonPerimeter, assertFinalCdsMarkup } from './cds-comparison-pixels.mjs';

export async function verifyFinalCdsGallery(page, fixture, { onCase } = {}) {
  const errors = [];
  page.on('pageerror', (error) => errors.push(String(error)));
  page.on('response', (response) => {
    if (response.status() >= 400 && /alignment|operations|sequence/.test(response.url()))
      errors.push(`${response.status()} ${response.url()}`);
  });
  page.on('console', (message) => {
    if (message.type() === 'error' && /codon|sequence|renderer|alignment/i.test(message.text()))
      errors.push(message.text());
  });
  assert.equal(
    await page.getByRole('button', { name: 'A · Amino-acid colors', exact: true }).count(),
    0
  );
  assert.equal(
    await page.getByRole('checkbox', { name: 'Old letters inline', exact: true }).count(),
    0
  );
  const menu = page.getByRole('combobox', { name: 'Jump to feature', exact: true });
  await menu.click({ trial: true });
  await page.getByRole('slider', { name: 'Zoom', exact: true }).press('End');
  const snapshot = (name) =>
    page.evaluate((name) => {
      const r = window.__webglRendererByProduct.indexed,
        p = r.getState().sequencePresentation,
        d = r.getRendererDebugSnapshot();
      const source = p.referenceCoding.genome.features.find((f) => f.displayName === name);
      if (!source) throw Error(`Missing source locus ${name}`);
      const feature = r.genome.features.find(
        (f) => f.codingSource === 'query' && f.codingSourceFeatureId === source.id
      );
      const originalStart = p.referenceCoding.bioToColumn(source.start),
        originalEnd = p.referenceCoding.bioToColumn(source.end - 1) + 1;
      return {
        target: feature ? [feature.start, feature.end] : [originalStart, originalEnd],
        query: feature
          ? {
              id: feature.id,
              start: feature.start,
              end: feature.end,
              codons: p.codingFeatures.get(feature.id).codons,
              drawn: d.codonTrack.codingRows.find((row) => row.featureId === feature.id),
              hits: r.codonTrack.hitCache
                .filter((h) => h.featureId === feature.id)
                .map((h) => ({ source: h.codingSource, start: h.start, end: h.end })),
            }
          : null,
        originalFeatures: r.genome.features.filter((f) => f.codingSource === 'reference').length,
        originalRows: d.codonTrack.codingRows.filter((row) => row.source === 'reference').length,
        center: (d.camera.viewStartBp + d.camera.viewEndBp) / 2,
        data: {
          reference: p.referenceCoding.genome.sequence,
          query: p.biologicalGenome.sequence,
          documents: window.__test.getLoadedSequences().sequences.map((doc) => ({
            id: doc.documentId,
            version: doc.version,
            dirty: doc.dirty,
          })),
        },
      };
    }, name);
  const initial = (await snapshot('Missense substitution')).data;
  const hash = (sequence) => createHash('sha256').update(sequence.toUpperCase()).digest('hex');
  assert.equal(hash(initial.reference), fixture.reference.sequenceSha256);
  assert.equal(hash(initial.query), fixture.query.sequenceSha256);
  const protein = (codons) =>
    [...new Map(codons.map((c) => [c.residueIndex, c.aa])).values()].join('');
  const results = [];
  for (const example of fixture.cases.filter((example) => !example.structural)) {
    await menu.selectOption({ label: example.name });
    await page.waitForFunction((name) => {
      const r = window.__webglRendererByProduct.indexed,
        p = r.getState().sequencePresentation,
        c = r.getRendererDebugSnapshot().camera,
        s = p.referenceCoding.genome.features.find((f) => f.displayName === name),
        q = r.genome.features.find(
          (f) => f.codingSource === 'query' && f.codingSourceFeatureId === s.id
        );
      const bounds = q
        ? [q.start, q.end]
        : [p.referenceCoding.bioToColumn(s.start), p.referenceCoding.bioToColumn(s.end - 1) + 1];
      return (
        Math.abs((c.viewStartBp + c.viewEndBp) / 2 - (bounds[0] + bounds[1]) / 2) < 0.1 &&
        (!q ||
          r.codonTrack
            .getDebugSnapshot()
            .codingRows.some((row) => row.featureId === q.id && row.letters.length))
      );
    }, example.name);
    const state = await snapshot(example.name);
    assert.equal(state.originalFeatures, 0);
    assert.equal(state.originalRows, 0);
    assert.deepEqual(state.data, initial);
    if (example.deleted)
      assert.equal(state.query, null, 'An entirely deleted CDS must have no displayed protein');
    else {
      assert(state.query);
      if (example.query.protein)
        assert.equal(
          protein(state.query.codons),
          example.query.protein,
          `${example.name}: only actual final translation may be displayed`
        );
      assert(state.query.codons.every((c) => c.mutation?.kind !== 'deleted'));
      assert(
        state.query.hits.every(
          (h) => h.source === 'query' && h.start >= state.query.start && h.end < state.query.end
        ),
        'Every pointer target must belong to the final CDS bounds'
      );
      if (example.name === 'Premature stop') assert.equal(state.query.end - state.query.start, 15);
      if (example.name === 'Lost stop and extension')
        assert(state.query.codons.some((c) => c.mutation?.stopLost));
    }
    let pixels = null,
      perimeter = null;
    if (
      ['Missense substitution', 'Frameshift insertion +1', 'Premature stop'].includes(example.name)
    )
      pixels = await assertFinalCdsMarkup(page, state.query.id);
    if (example.name === 'Premature stop')
      perimeter = (await assertCdsComparisonPerimeter(page, state.query.id)).evidence;
    const result = { name: example.name, query: state.query, pixels: pixels?.evidence, perimeter };
    results.push(result);
    await onCase?.(result, pixels?.image);
  }
  for (const example of fixture.cases.filter((example) => example.structural))
    await menu.selectOption({ label: example.name });
  const persistence = await page.evaluate(async () => {
    const store = window.__storeRefs.verificationStore,
      id = window.__test.getLoadedSequences().activeDocumentId,
      before = store.getState().getActiveSession(id);
    const ids = store
      .getState()
      .verificationState[id].sessions.map((s) => s.id)
      .sort();
    await store.getState().saveSidecar(id, { throwOnError: true });
    const restored = await store.getState().loadSidecar(id),
      after = store.getState().getActiveSession(id);
    return {
      restored,
      status: after.tracks[0].status,
      preserved:
        before.id === after.id &&
        before.tracks[0].alignment.alignedQuery === after.tracks[0].alignment.alignedQuery &&
        JSON.stringify(ids) ===
          JSON.stringify(
            store
              .getState()
              .verificationState[id].sessions.map((s) => s.id)
              .sort()
          ),
    };
  });
  assert.deepEqual(persistence, { restored: true, status: 'incomplete', preserved: true });
  assert.deepEqual((await snapshot('Missense substitution')).data, initial);
  assert.deepEqual(errors, []);
  assert.equal(await page.getByTestId('shared-sequence-read-error').count(), 0);
  assert.equal(await page.locator('vite-error-overlay').count(), 0);
  return {
    results,
    persistence,
    errors,
    referenceSha256: hash(initial.reference),
    querySha256: hash(initial.query),
  };
}
