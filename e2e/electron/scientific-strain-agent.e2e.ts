// @electron-lane linux
import { copyFileSync, readFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import type { Page } from '@playwright/test';
import { parseGenBankFull } from '@waypoint/sequence-utils';
import { parseWorkspaceIdentity } from '../../packages/core/domain-services/src/scientific-documents';
import { workspaceScopeKey } from '../../apps/desktop/src/shared/workspace-scoped-identity';
import { scientificIdentityPath } from '../../packages/core/scientific-objects/src/workspace';
import { test, expect } from './electron-fixtures';
import { getApiUrl } from './helpers/accepted-assembly-mcp';
import { expandLimsRegistry, openLimsRegistry } from './lims-shared';
import { waitForPackagedSequence } from './helpers/workspace-file-tree-readiness';

const agentIdentity = 'e2e3243-scientific-strain-agent';
const capabilities = 'read-workspace,create-entity,read-sequences,modify-tabs,edit-primers';
const originalIdentity = process.env.DNAFORGE_MCP_AGENT_IDENTITY;
const originalCapabilities = process.env.DNAFORGE_MCP_GRANT_CAPABILITIES;
test.beforeAll(() => {
  process.env.DNAFORGE_MCP_AGENT_IDENTITY = agentIdentity;
  process.env.DNAFORGE_MCP_GRANT_CAPABILITIES = capabilities;
});
test.afterAll(() => {
  if (originalIdentity === undefined) delete process.env.DNAFORGE_MCP_AGENT_IDENTITY;
  else process.env.DNAFORGE_MCP_AGENT_IDENTITY = originalIdentity;
  if (originalCapabilities === undefined) delete process.env.DNAFORGE_MCP_GRANT_CAPABILITIES;
  else process.env.DNAFORGE_MCP_GRANT_CAPABILITIES = originalCapabilities;
});

function mcpCaller(page: Page) {
  const headers = {
    'Content-Type': 'application/json',
    'X-DNAForge-Agent-Identity': agentIdentity,
    'X-DNAForge-Agent-Capabilities': capabilities,
  };
  const request = (url: string, init: { method: string; body?: string }) =>
    page.evaluate(
      async ({ url, init, headers }) => {
        const response = await fetch(url, { ...init, headers });
        return { status: response.status, body: await response.json() };
      },
      { url, init, headers }
    );
  return async function call(
    name: string,
    args: Record<string, unknown>,
    expectedErrorCode?: string
  ) {
    const api = await getApiUrl(page);
    await expect
      .poll(() =>
        page.evaluate(async (url) => {
          try {
            return (await fetch(url)).ok;
          } catch {
            return false;
          }
        }, `${api}/health`)
      )
      .toBe(true);
    const response = await request(`${api}/mcp/call`, {
      method: 'POST',
      body: JSON.stringify({ name, arguments: args }),
    });
    let body = response.body;
    if (response.status === 202) {
      expect(body, JSON.stringify(body)).toMatchObject({
        ok: true,
        jobId: expect.any(String),
        toolName: name,
      });
      expect(['queued', 'running']).toContain(body.status);
      const jobId: string = body.jobId;
      await expect
        .poll(async () => {
          const job = await request(`${api}/mcp/jobs/${encodeURIComponent(jobId)}`, {
            method: 'GET',
          });
          expect(job.status, JSON.stringify(job.body)).toBe(200);
          expect(job.body).toMatchObject({ ok: true, jobId, toolName: name });
          body = { ...job.body, ok: !['failed', 'canceled'].includes(job.body.status) };
          return body.status;
        })
        .toMatch(/^(?:completed|failed|canceled)$/u);
    } else {
      expect(response.status, JSON.stringify(body)).toBe(200);
    }
    if (expectedErrorCode) {
      expect(body.ok, JSON.stringify(body)).toBe(false);
      expect(body.status, JSON.stringify(body)).toBe('failed');
      expect(body.error?.code, JSON.stringify(body)).toBe(expectedErrorCode);
      return body.error.details;
    }
    expect(body.ok, JSON.stringify(body)).toBe(true);
    return body.result.result;
  };
}

test('an agent saves planned strain ancestry and exact pRS416 carriage through accepted storage and reopens the Registry', async ({
  page,
  workspace,
  relaunchElectron,
}) => {
  const call = mcpCaller(page);
  const errors: string[] = [];
  const observe = (window: typeof page) => {
    window.on('pageerror', (error) => errors.push(error.message));
    window.on('console', (message) => {
      if (message.type() === 'error' && /scientific|strain|reconcile/iu.test(message.text()))
        errors.push(message.text());
    });
  };
  observe(page);
  const fixture = resolve('test-fixtures/scientific-object-standard/yeast-heat-recovery');
  const manifest = JSON.parse(readFileSync(join(fixture, 'manifest.json'), 'utf8'));
  const source = manifest.sources.find((entry: { key: string }) => entry.key === 'pRS416');
  copyFileSync(join(fixture, source.file), join(workspace.dir, source.file));
  workspace.git(`add -- ${source.file}`);
  workspace.git('commit -m "Stage frozen pRS416 source"');
  await page.evaluate((root) => {
    window.dispatchEvent(
      new CustomEvent('waypoint:workspace-files-changed', { detail: { workspaceRoot: root } })
    );
  }, workspace.dir);
  let plasmidId = '';
  await expect
    .poll(async () => {
      const listing = await call('list_files', { path: workspace.dir, recursive: true });
      plasmidId =
        listing.entries.find(
          (entry: { name: string; path?: string; documentId?: string }) =>
            entry.documentId && (entry.path ?? entry.name).includes('pRS416')
        )?.documentId ?? '';
      return plasmidId;
    })
    .not.toBe('');
  const published = await call('get_sequence', { documentId: plasmidId });
  expect(published).toMatchObject({
    exists: true,
    circular: true,
    length: source.basesLength,
  });
  expect(plasmidId).toBeTruthy();
  const plasmidPackage = await waitForPackagedSequence(
    workspace.dir,
    join(workspace.dir, source.file)
  );
  const plasmidProduct = plasmidPackage.product;
  const owner = await page.evaluate(
    async (root) =>
      (
        await window.electronAPI.db.select<{
          id: number;
          repo_uuid: string | null;
        }>('SELECT id, repo_uuid FROM workspaces WHERE path = ?', [root])
      )[0],
    workspace.dir
  );
  const identity = parseWorkspaceIdentity(workspaceScopeKey(owner.repo_uuid, owner.id));
  const emptyEnrollment = await page.evaluate(
    (input) => window.electronAPI.scientificObjects.submit(input),
    {
      workspaceRoot: workspace.dir,
      request: {
        workspace: identity,
        operationId: 'enroll-agent-strain',
        expectedHead: null,
        source: { kind: 'documents' as const, entries: [] },
      },
    }
  );
  expect(emptyEnrollment.delivery).toMatchObject({ kind: 'complete' });
  const enrolled = await page.evaluate(
    (input) => window.electronAPI.scientificObjects.submit(input),
    {
      workspaceRoot: workspace.dir,
      request: {
        workspace: identity,
        operationId: 'accept-agent-strain-plasmid',
        expectedHead: emptyEnrollment.currentHead,
        source: {
          kind: 'native-artifact' as const,
          expectedRevisionId: null,
          entry: {
            resourceId: plasmidId,
            path: relative(workspace.dir, plasmidProduct).split(sep).join('/'),
            representation: {
              format: 'genbank-v1' as const,
              text: readFileSync(plasmidProduct, 'utf8'),
            },
            sequencePackageText: readFileSync(
              join(plasmidPackage.packageRoot, '.forge', 'plasmid.json'),
              'utf8'
            ),
          },
        },
      },
    }
  );
  expect(enrolled.delivery).toMatchObject({ kind: 'complete' });
  const initial = await call('list_scientific_objects', {});
  expect(initial).toMatchObject({ ok: true, enrolled: true });
  const plasmid = initial.objects.find(
    (entry: { resourceId: string }) => entry.resourceId === plasmidId
  );
  expect(plasmid?.revisionId).toBeTruthy();
  const oligo = parseGenBankFull(readFileSync(join(fixture, source.file), 'utf8'))
    .sequence.slice(0, 24)
    .toUpperCase();
  const primer = await call('create_primer', {
    name: 'pRS416 planned verification oligo',
    artifactPath: 'primers/pRS416-verification.primer.json',
    oligo: { vendor: 'idt', orderType: 'dna', notation: oligo },
    notes: 'Planned verification oligo; no physical assay result recorded.',
  });
  const readPrimer = await call('get_primer', { primerId: primer.primerId });
  const bindingInput = {
    primerId: primer.primerId,
    targetDocumentId: plasmidId,
    start: 1,
    end: 24,
    strand: 1,
    expectedArtifactRevision: readPrimer.artifactRevision,
    maxMismatches: 0,
    validationMode: 'confirmed',
  };
  const refused = await call('add_primer_binding', bindingInput, 'PRIMER_BINDING_SITE_NOT_FOUND');
  expect(refused).toMatchObject({
    changed: false,
    code: 'PRIMER_BINDING_SITE_NOT_FOUND',
    coordinateSystem: 'zero_based_half_open',
  });
  const hit = refused.availableHits.find(
    (entry: { start: number; end: number; strand: number }) =>
      entry.start === 0 && entry.end === 24 && entry.strand === 1
  );
  expect(hit).toBeTruthy();
  await call('add_primer_binding', {
    ...bindingInput,
    start: hit.start,
    end: hit.end,
    strand: hit.strand,
  });
  const attached = await call('get_primer', { primerId: primer.primerId });
  expect(attached.bindings).toHaveLength(1);
  expect(attached.bindings[0].coordinates).toMatchObject({ start: 0, end: 24, strand: 1 });
  const genotype = 'MATa his3Δ1 leu2Δ0 met15Δ0 ura3Δ0';
  const parent = await call('create_strain', {
    name: 'BY4741 planned background',
    fields: {
      genotypeCanonical: genotype,
      species: 'Saccharomyces cerevisiae',
      notes:
        'Starting background for planned heat-recovery construction; no physical result recorded.',
    },
  });
  expect(parent).toMatchObject({ ok: true, planned: true, gitCommitted: true });
  expect(parent.acceptedRevision.resourceId).toBe(parent.strainId);
  const assay = await call('create_strain', {
    name: 'BY4741 planned empty pRS416 assay',
    fields: {
      genotypeCanonical: genotype,
      species: 'Saccharomyces cerevisiae',
      markers: ['URA3 on pRS416'],
      notes: 'Planned assay condition; select plasmid carriage on SC minus uracil.',
    },
    relationships: [
      {
        type: 'derives_from',
        targetEntityId: parent.strainId,
        targetRevisionId: parent.acceptedRevision.resourceRevisionId,
        metadata: { construction: 'transform empty pRS416' },
      },
      {
        type: 'carried_by',
        targetEntityId: plasmidId,
        targetRevisionId: plasmid.revisionId,
        metadata: { selection: 'SC minus uracil' },
      },
    ],
  });
  expect(assay).toMatchObject({ ok: true, planned: true, gitCommitted: true });
  const accepted = await page.evaluate(
    (input) => window.electronAPI.scientificObjects.list(input),
    {
      workspaceRoot: workspace.dir,
      request: { workspace: identity },
    }
  );
  const ancestry = accepted.entries.find((entry) => entry.document.kind === 'strain-descent');
  const carriage = accepted.entries.find((entry) => entry.document.kind === 'strain-sequence');
  expect(ancestry?.document).toMatchObject({
    kind: 'strain-descent',
    strainId: assay.strainId,
    assertion: 'planned',
    evidence: [],
    parent: { resourceId: parent.strainId, revisionId: parent.acceptedRevision.resourceRevisionId },
  });
  expect(carriage?.document).toMatchObject({
    kind: 'strain-sequence',
    strainId: assay.strainId,
    assertion: 'planned',
    evidence: [],
    sequence: { resourceId: plasmidId, revisionId: plasmid.revisionId },
  });
  const path = join(workspace.dir, assay.artifactPath);
  const bytes = readFileSync(path, 'utf8');
  const snapshot = await page.evaluate(
    (input) => window.electronAPI.scientificObjects.read(input),
    {
      workspaceRoot: workspace.dir,
      request: {
        workspace: identity,
        resourceId: assay.strainId,
        revisionId: assay.acceptedRevision.resourceRevisionId,
      },
    }
  );
  expect(snapshot?.representation?.text).toBe(bytes);
  expect(JSON.parse(bytes)).toMatchObject({
    id: assay.strainId,
    kind: 'strain',
    domainStatus: 'planned',
    fields: { genotypeCanonical: genotype },
    relationships: assay.relationships,
  });
  expect(workspace.git(`log -1 --format=%s -- ${scientificIdentityPath}`)).toBe(
    `Add strain ${assay.name}`
  );
  expect(workspace.git('status --porcelain')).toBe('');
  const reopened = await relaunchElectron();
  observe(reopened);
  await openLimsRegistry(reopened);
  await expandLimsRegistry(reopened);
  await reopened.getByTestId('lims-registry-search').fill(assay.name);
  const row = reopened.getByTestId(`lims-registry-row-${assay.strainId}`);
  await expect(row).toContainText(assay.name);
  const preview = await mcpCaller(reopened)('lims_get_registry_preview', {
    entityId: assay.strainId,
  });
  expect(preview.entity).toMatchObject({
    id: assay.strainId,
    domainStatus: 'planned',
    fields: { genotypeCanonical: genotype },
  });
  expect(readFileSync(path, 'utf8')).toBe(bytes);
  expect(errors).toEqual([]);
});
