import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from '@playwright/test';

export async function runGibsonAgentWorkflow({
  page,
  call,
  repo,
  step = async (_name, assertion) => assertion(),
}) {
  await page.waitForFunction(() => Boolean(window.__scenarios?.applyDevScenarioPreset));
  await page.evaluate(async () => {
    await window.__scenarios.applyDevScenarioPreset('agent-scientific-authoring');
    await window.__test.rebindRendererAgentBridgeForTest();
  });
  const folders = await page.evaluate(() => window.__test.getWorkspaceFoldersForTest());
  const project = folders.find((folder) => folder.name === 'Primer development');
  assert.ok(project && folders.filter((folder) => !folder.pinned).length > 1);
  const root = project.path;
  const sourceDirectory = join(root, 'gibson-sources');
  mkdirSync(sourceDirectory, { recursive: true });
  const samples = join(
    repo,
    'apps/desktop/resources/sample-workspaces/standard-samples/workspace/sequences'
  );
  const sources = [
    ['pRS426', 'plasmids/yeast-shuttle/pRS426/pRS426.gb', 2112, 2003, true],
    ['chrV', 'genomes/scerevisiae-s288c/chr05-V/chr05-V.gb', 349347, 351697, false],
  ];
  const ids = [];
  for (const [name, relative] of sources) {
    const sourcePath = join(sourceDirectory, `${name}.gb`);
    copyFileSync(join(samples, relative), sourcePath);
    const imported = await call('import_sequence', {
      source: { kind: 'local_file', path: sourcePath },
      copyWithinProject: true,
      destinationFolder: `${project.name}/imports`,
      name: `E2E4083-${name}`,
    });
    assert.equal(imported.imported, true);
    ids.push(imported.documentId);
  }
  const created = await call('create_design', {
    name: 'E2E4083 pRS426 ScRAD51 native',
    assemblyMethod: 'gibson',
    destinationProject: project.name,
  });
  const designId = created.designId;
  for (let index = 0; index < sources.length; index++) {
    const [, , start, end, wraps] = sources[index];
    await call('add_design_region', { designId, documentId: ids[index], start, end, wraps });
  }
  assert.equal((await call('draft_design_assembly', { designId })).drafted, true);
  let design = await call('get_design', { designId });
  const productSha256 = 'f951b073559ac0e4d77222a8d9c5cf852a1ec159b8f3ede5a0860c9089c8a7b5';
  const productDigest = (value) => createHash('sha256').update(value.toUpperCase()).digest('hex');
  await call('open_tab', { type: 'design', entityId: designId });
  await step('Draft temperature-targeted primers', async () => {
    const current = await call('get_design', { designId });
    assert.equal(current.composedSequenceLength, 7969);
    assert.equal(productDigest(current.composedSequence), productSha256);
    for (const pair of current.primers)
      for (const primer of [pair.forward, pair.reverse]) {
        assert.ok(primer.tm >= 56 && primer.tm <= 62, `${primer.name}: ${primer.tm}`);
      }
    assert.ok(current.primers[1].forward.pbs.length > 35);
    await expect(page.getByTestId('assembly-drawer-toggle')).toBeVisible();
  });
  const editable = await call('assembly_list_editable_fields', { designId });
  const homologyFields = editable.fields.filter(
    (field) => field.kind === 'homologyArm' && !field.disabled
  );
  assert.equal(homologyFields.length, 4);
  for (const field of homologyFields) {
    const current = await call('get_design', { designId });
    await call('assembly_set_editable_field', {
      designId,
      fieldId: field.id,
      value: 30,
      expectedDesignVersion: current.version,
    });
  }
  const lengths = [32, 30, 46, 33];
  for (let index = 0; index < lengths.length; index++) {
    const target = {
      designId,
      fragmentIndex: Math.floor(index / 2),
      direction: index % 2 ? 'reverse' : 'forward',
    };
    await call('set_primer_overhang_length', { ...target, length: 30 });
    await call('set_primer_pbs_length', { ...target, length: lengths[index] });
  }
  const beforeRedraft = await call('get_design', { designId });
  assert.deepEqual(
    beforeRedraft.primers.flatMap((pair) => [pair.forward.pbs.length, pair.reverse.pbs.length]),
    lengths
  );
  assert.equal((await call('draft_design_assembly', { designId })).drafted, true);
  design = await call('get_design', { designId });
  await step('Refine all four primers', async () => {
    const current = await call('get_design', { designId });
    assert.deepEqual(
      current.primers.flatMap((pair) => [pair.forward.pbs.length, pair.reverse.pbs.length]),
      lengths
    );
    for (const pair of current.primers)
      for (const primer of [pair.forward, pair.reverse]) {
        assert.equal(primer.overhang.tailLength, 30);
        assert.equal(primer.overhang.length, 30);
        assert.ok(primer.tm >= 55 && primer.tm <= 65, `${primer.name}: ${primer.tm}`);
      }
    assert.deepEqual(
      current.primers.map((pair) => pair.forward.pbs.start),
      [0, 5618]
    );
    assert.deepEqual(
      current.primers.map((pair) => pair.reverse.pbs.end),
      [5618, 7969]
    );
    assert.equal(productDigest(current.composedSequence), productSha256);
  });
  const preview = await call('preview_finalize_design_assembly', {
    designId,
    expectedDesignVersion: design.version,
  });
  await step('Preview in the saved project', async () => {
    assert.equal(preview.canFinalize, true, JSON.stringify(preview));
    assert.deepEqual(preview.blockers, []);
    assert.match(preview.previewFingerprint, /^sha256:/);
  });
  const finalized = await call('finalize_design_assembly', {
    designId,
    expectedDesignVersion: design.version,
    previewFingerprint: preview.previewFingerprint,
    idempotencyKey: `e2e4083-${designId}`,
  });
  await call('open_tab', { type: 'sequence', entityId: finalized.constructId });
  await step('Finalize and read the saved construction', async () => {
    assert.equal(finalized.status, 'completed', JSON.stringify(finalized));
    const accepted = await call('get_accepted_assembly', {
      constructId: finalized.constructId,
      acceptedAssemblyVersionId: finalized.acceptedAssemblyVersionId,
    });
    assert.equal(accepted.exists, true);
    assert.equal(accepted.immutable, true);
    const rows = await page.evaluate(
      async (id) =>
        window.electronAPI.db.select(
          "SELECT path FROM catalog_entity_files WHERE entity_id = ? AND status = 'current'",
          [id]
        ),
      finalized.constructId
    );
    assert.equal(rows.length, 1);
    assert.ok(rows[0].path.startsWith(root + '/'));
    const metadata = JSON.parse(readFileSync(join(rows[0].path, '.forge/plasmid.json'), 'utf8'));
    const genbank = readFileSync(join(rows[0].path, metadata.product.file), 'utf8');
    const sequence = genbank
      .split(/ORIGIN\r?\n/)[1]
      .split('//')[0]
      .replace(/[^a-zA-Z]/g, '');
    assert.equal(sequence.length, 7969);
    assert.equal(productDigest(sequence), productSha256);
    await expect(
      page.locator(`[data-testid="sequence-loaded"][data-document-id="${finalized.constructId}"]`)
    ).toBeVisible();
  });
  return { designId, productSha256, preview, finalized };
}
