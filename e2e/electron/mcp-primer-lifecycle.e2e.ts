// @electron-lane linux
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { basename, join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import type { ElectronApplication, Page } from '@playwright/test';
import { test, expect, fileTreeItemByName, resolveSequenceDocumentId } from './electron-fixtures';
import { createMcpTestClient, useStdioClient } from './helpers/mcp-client-lifecycle';
import {
  createDevMcpStdioTransport,
  createElectronMcpStdioTransport,
} from './helpers/mcp-stdio-launch';
import { listAllTools } from './helpers/mcp-tool-list';

const MCP_AGENT_IDENTITY = 'e2e2049-primer-lifecycle-e2e';
const FULL_CAPABILITIES = [
  'read-workspace',
  'read-sequences',
  'create-entity',
  'edit-primers',
  'modify-settings',
];

type DesignCandidate = {
  candidateId: string;
  pbsSequence: string;
  binding: { start: number; end: number; strand: 1 | -1 };
  tm: {
    model: { kind: 'local'; algorithm: 'santalucia98' | 'santalucia-owczarzy' };
    source: 'call-override' | 'reaction' | 'user-setting' | 'default';
    valueC: number;
    status: 'verified' | 'local' | 'fallback';
    provider: { source: string; verified: boolean };
  };
};

type DesignResult = {
  designed: true;
  designId: string;
  target: { sequenceId: number; fileContentHash: string; normalizedSequenceHash: string };
  pairs: Array<{ forward: DesignCandidate; reverse: DesignCandidate }>;
};

type SaveResult = {
  saved: true;
  primerId: string;
  artifactRevision: number;
  artifactPath: string;
  artifactChecksum: string;
  registryEntityId: string;
  gitCommitted: boolean;
  candidateId: string;
  bindingCount: number;
};

type BindingMutationResult = {
  changed: boolean;
  status: 'created' | 'duplicate' | 'updated';
  primerId: string;
  bindingId: string;
  artifactRevision: number;
  gitCommitted: boolean;
  binding: {
    id: string;
    coordinates: { start: number; end: number; strand: 1 | -1 };
    alignment: { identity: number; editDistance: number; mismatchPositions: number[] };
  };
};

type PrimerReadback = {
  found: true;
  primerId: string;
  artifactRevision: number;
  sequence: { bases: string; contentHash: string };
  designProvenance: {
    designId: string;
    candidateId: string;
    pbsSequence: string;
    target: { fileContentHash: string; normalizedSequenceHash: string };
    tm: { provider: { source: string; verified: boolean; conc_nM: number } };
  };
  artifact: { path: string; checksum: string; schema: string; schemaVersion: number };
  bindings: Array<{
    id: string;
    sequenceId: number;
    coordinates: { start: number; end: number; strand: 1 | -1 };
    alignment: { identity: number; editDistance: number; mismatchPositions: number[] };
  }>;
  registry: {
    limsEntity: { id: string; kind: string; registrationStatus: string };
    catalogFile: {
      entityId: string;
      relativePath: string;
      fileKind: string;
      contentHash: string;
    };
  };
  oligo?: {
    vendor: string;
    orderType?: 'dna' | 'rna';
    notation: string;
    modifications: Array<{ vendorCode: string; placement: string }>;
  } | null;
  idtNotation: string;
};

type PrimerContentMutation = {
  changed: true;
  primerId: string;
  artifactRevision: number;
  name: string;
  sequence: { bases: string };
  oligo: { vendor: string; orderType?: 'dna' | 'rna'; notation: string } | null;
  idtNotation: string;
  artifactPath: string;
  registryEntityId: string;
  bindingCount: number;
  gitCommitted: boolean;
};

type OligoModificationList = {
  vendor: 'idt';
  orderType: 'dna' | 'rna';
  count: number;
  constraints: Array<{
    id: string;
    kind: string;
    enforcement: string;
    sourceUrl: string;
    maximum?: number;
    maximumDocumented?: number;
  }>;
  modifications: Array<{
    code: string;
    token: string;
    placement: string;
    behavior: string;
    supportedOrderTypes: Array<'dna' | 'rna'>;
    productUrl: string | null;
  }>;
};

test.describe('primer lifecycle over real MCP', () => {
  test('@tripwire designs, persists, binds, updates, reads, and refreshes one visible primer pair', async ({
    page,
    electronApp,
    workspace,
  }, testInfo) => {
    test.setTimeout(180_000);
    const pageErrors: string[] = [];
    const relevantConsoleErrors: string[] = [];
    const relevantResponseFailures: string[] = [];
    page.on('pageerror', (error) => pageErrors.push(error.message));
    page.on('console', (message) => {
      const text = message.text();
      if (message.type() === 'error' && /primer|artifact|mcp/i.test(text)) {
        relevantConsoleErrors.push(text);
      }
    });
    page.on('response', (response) => {
      if (response.status() >= 400 && /\/api\/tools\/primers\//.test(response.url())) {
        relevantResponseFailures.push(`${response.status()} ${response.url()}`);
      }
    });

    const connection = await sidecarConnection(page, electronApp);
    await waitForSidecar(connection.apiUrl);
    await fileTreeItemByName(page, basename(workspace.gbFile)).first().dblclick();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible({ timeout: 20_000 });
    const targetDocumentId = await resolveSequenceDocumentId(page, workspace.gbFile, 'registered');
    await page.getByTestId('toolbar-primers').click();
    await expect(page.getByTestId('primers-drawer')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByTestId('primers-empty-state')).toBeVisible();

    const defaultClient = createMcpTestClient({
      name: 'e2e2049-default-companion',
      version: '0.0.0',
    });
    const fullClient = createMcpTestClient({ name: 'e2e2049-full-companion', version: '0.0.0' });
    const narrowClient = createMcpTestClient({
      name: 'e2e2049-narrow-companion',
      version: '0.0.0',
    });
    const defaultTransport = await createElectronMcpStdioTransport(page);
    const fullTransport = createDevMcpStdioTransport({
      apiUrl: connection.apiUrl,
      sessionToken: connection.sessionToken,
      agentIdentity: MCP_AGENT_IDENTITY,
      capabilities: FULL_CAPABILITIES,
    });
    const narrowTransport = createDevMcpStdioTransport({
      apiUrl: connection.apiUrl,
      sessionToken: connection.sessionToken,
      agentIdentity: `${MCP_AGENT_IDENTITY}-narrow`,
      capabilities: ['read-workspace', 'read-sequences'],
    });
    const companions = [
      { label: 'default-companion', client: defaultClient, transport: defaultTransport },
      { label: 'full-companion', client: fullClient, transport: fullTransport },
      { label: 'narrow-companion', client: narrowClient, transport: narrowTransport },
    ] as const;
    let primaryPresent = false;
    let primary: unknown;
    const secondaryFailures: Array<{ stage: string; error: unknown }> = [];
    const recordFailure = (stage: string, error: unknown): void => {
      if (!primaryPresent) {
        primaryPresent = true;
        primary = error;
      } else if (
        !Object.is(error, primary) &&
        secondaryFailures.length < 8 &&
        !secondaryFailures.some((failure) => Object.is(failure.error, error))
      ) {
        secondaryFailures.push({ stage, error });
      }
    };
    let finishStartup!: (ready: boolean) => void;
    const startupComplete = new Promise<boolean>((resolve) => {
      finishStartup = resolve;
    });
    let connected = 0;
    for (const { client, label } of companions) {
      const connect = client.connect.bind(client);
      client.connect = async (transport, options) => {
        try {
          await connect(transport, options);
          connected++;
          if (connected === companions.length) finishStartup(true);
        } catch (error) {
          recordFailure(label + '-connect', error);

          finishStartup(false);
          throw error;
        }
      };
    }

    const runBody = async (): Promise<void> => {
      const lifecycleTools = [
        'design_primers',
        'list_oligo_modifications',
        'create_primer',
        'save_designed_primer',
        'update_primer',
        'add_primer_binding',
        'update_primer_binding',
        'get_primer',
      ];
      const defaultTools = (await listAllTools(defaultClient)).tools.map((entry) => entry.name);
      expect(defaultTools).toEqual(expect.arrayContaining(lifecycleTools));
      const fullTools = (await listAllTools(fullClient)).tools.map((entry) => entry.name);
      expect(fullTools).toEqual(expect.arrayContaining(['configure_primer_tm', ...lifecycleTools]));
      // A client lists only the tools its grant can run; the read-only grant sees no writes.
      const narrowTools = (await listAllTools(narrowClient)).tools.map((entry) => entry.name);
      expect(narrowTools).toEqual(
        expect.arrayContaining(['design_primers', 'list_oligo_modifications', 'get_primer'])
      );
      for (const writeTool of [
        'configure_primer_tm',
        'create_primer',
        'save_designed_primer',
        'update_primer',
        'add_primer_binding',
        'update_primer_binding',
      ]) {
        expect(narrowTools).not.toContain(writeTool);
      }

      const sequenceUri = `waypoint://sequence/${encodeURIComponent(targetDocumentId)}`;
      const sequenceResource = await fullClient.readResource({ uri: sequenceUri });
      const sequenceContent = sequenceResource.contents[0];
      if (
        !sequenceContent ||
        !('text' in sequenceContent) ||
        typeof sequenceContent.text !== 'string'
      ) {
        throw new Error('MCP sequence resource did not return JSON text');
      }
      expect(sequenceContent.uri).toBe(sequenceUri);
      expect(JSON.parse(sequenceContent.text)).toMatchObject({
        ok: true,
        exists: true,
        documentId: targetDocumentId,
        resourceUri: sequenceUri,
        length: 2686,
        sequenceIncluded: true,
      });

      const deniedSave = await narrowClient.callTool({
        name: 'save_designed_primer',
        arguments: {
          designId: `sha256:${'0'.repeat(64)}`,
          candidateId: 'denied',
          name: 'denied',
          artifactPath: 'primers/denied.primer.json',
        },
      });
      expect(deniedSave.isError).toBe(true);
      expect(JSON.stringify(deniedSave)).toMatch(/INSUFFICIENT_SCOPE/);

      const configured = await callStdioTool<{
        configured: true;
        modelId: string;
        model: { kind: string; algorithm: string };
      }>(fullClient, 'configure_primer_tm', { model: 'owczarzy' });
      expect(configured).toMatchObject({
        configured: true,
        modelId: 'owczarzy',
        model: { kind: 'local', algorithm: 'santalucia-owczarzy' },
      });

      const design = await callStdioTool<DesignResult>(fullClient, 'design_primers', {
        documentId: targetDocumentId,
        target: { start: 500, end: 700 },
        application: 'pcr',
        numReturn: 1,
      });
      expect(design.designed).toBe(true);
      expect(design.designId).toMatch(/^sha256:[a-f0-9]{64}$/);
      expect(design.pairs).toHaveLength(1);
      const pair = design.pairs[0];
      expect(pair.forward.tm).toMatchObject({
        model: { kind: 'local', algorithm: 'santalucia-owczarzy' },
        source: 'user-setting',
        status: 'local',
        provider: { source: 'local' },
      });
      expect(pair.reverse.tm).toMatchObject({
        model: { kind: 'local', algorithm: 'santalucia-owczarzy' },
        source: 'user-setting',
        status: 'local',
        provider: { source: 'local' },
      });

      const originAdjacentDesign = await callStdioTool<DesignResult>(fullClient, 'design_primers', {
        documentId: targetDocumentId,
        target: { start: 2500, end: 2650 },
        application: 'pcr',
        numReturn: 1,
      });
      expect(originAdjacentDesign.designed).toBe(true);
      expect(originAdjacentDesign.pairs).toHaveLength(1);

      const savedForward = await saveCandidate(
        fullClient,
        design,
        pair.forward,
        'pUC19_E2E2049_F',
        'primers/pUC19_E2E2049_F.primer.json'
      );
      const savedReverse = await saveCandidate(
        fullClient,
        design,
        pair.reverse,
        'pUC19_E2E2049_R',
        'primers/pUC19_E2E2049_R.primer.json'
      );
      expect(savedForward.registryEntityId).toBe(savedForward.primerId);
      expect(savedReverse.registryEntityId).toBe(savedReverse.primerId);
      expect(savedForward.gitCommitted).toBe(true);
      expect(savedReverse.gitCommitted).toBe(true);
      assertArtifactOnDisk(workspace.dir, savedForward);
      assertArtifactOnDisk(workspace.dir, savedReverse);

      const forwardAdded = await addBinding(
        fullClient,
        savedForward,
        pair.forward,
        targetDocumentId
      );
      const reverseAdded = await addBinding(
        fullClient,
        savedReverse,
        pair.reverse,
        targetDocumentId
      );
      expect(forwardAdded).toMatchObject({ changed: true, status: 'created', artifactRevision: 2 });
      expect(reverseAdded).toMatchObject({ changed: true, status: 'created', artifactRevision: 2 });
      expect(forwardAdded.binding.alignment).toMatchObject({ identity: 1, editDistance: 0 });
      expect(reverseAdded.binding.alignment).toMatchObject({ identity: 1, editDistance: 0 });

      await expect(
        page.getByTestId('primers-list').locator(':scope > [data-testid^="primer-row-"]')
      ).toHaveCount(2, { timeout: 15_000 });
      await expect(page.getByText('pUC19_E2E2049_F', { exact: true })).toBeVisible();
      await expect(page.getByText('pUC19_E2E2049_R', { exact: true })).toBeVisible();

      const duplicate = await callStdioTool<BindingMutationResult>(
        fullClient,
        'add_primer_binding',
        bindingArguments(
          savedForward.primerId,
          forwardAdded.artifactRevision,
          pair.forward,
          targetDocumentId
        )
      );
      expect(duplicate).toMatchObject({
        changed: false,
        status: 'duplicate',
        bindingId: forwardAdded.bindingId,
        artifactRevision: 2,
      });

      const updatedForwardResponse = await fullClient.callTool({
        name: 'update_primer_binding',
        arguments: {
          ...bindingArguments(
            savedForward.primerId,
            duplicate.artifactRevision,
            pair.forward,
            targetDocumentId
          ),
          bindingId: forwardAdded.bindingId,
          maxMismatches: 1,
        },
      });
      const updatedForward = readSuccessfulResult<BindingMutationResult>(updatedForwardResponse);
      expect(updatedForward).toMatchObject({
        changed: true,
        status: 'updated',
        primerId: savedForward.primerId,
        bindingId: forwardAdded.bindingId,
        artifactRevision: 3,
      });
      const updateActionId = actionIdFromMcpResponse(updatedForwardResponse);
      expect(updateActionId).toEqual(expect.any(String));
      const updateAction = await readActionResource(connection, updateActionId!);
      expect(updateAction?.resource.action).toMatchObject({ toolName: 'update_primer_binding' });
      expect(updateAction?.resource.auditRecords).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            actorKind: 'renderer',
            capabilityCheck: expect.objectContaining({ satisfied: true }),
          }),
        ])
      );

      const stale = await fullClient.callTool({
        name: 'add_primer_binding',
        arguments: {
          ...bindingArguments(
            savedForward.primerId,
            duplicate.artifactRevision,
            pair.forward,
            targetDocumentId
          ),
        },
      });
      expect(stale.isError, JSON.stringify(stale)).toBe(true);
      const staleText = stale.content.find((block) => block.type === 'text');
      expect(staleText?.type).toBe('text');
      expect(JSON.parse(staleText?.type === 'text' ? staleText.text : '{}')).toMatchObject({
        ok: false,
        error: {
          code: 'PRIMER_ARTIFACT_REVISION_STALE',
          details: {
            changed: false,
            expectedArtifactRevision: 2,
            actualArtifactRevision: 3,
            stateChanged: false,
          },
        },
      });

      const forwardRead = await callStdioTool<PrimerReadback>(fullClient, 'get_primer', {
        primerId: savedForward.primerId,
      });
      const reverseRead = await callStdioTool<PrimerReadback>(fullClient, 'get_primer', {
        primerId: savedReverse.primerId,
      });
      assertReadback(forwardRead, savedForward, design, pair.forward, forwardAdded.bindingId, 3);
      assertReadback(reverseRead, savedReverse, design, pair.reverse, reverseAdded.bindingId, 2);

      const projectionCounts = await page.evaluate(
        async ({ forwardId, reverseId }) => {
          const db = window.electronAPI?.db;
          if (!db) throw new Error('SQLite bridge unavailable.');
          const ids = [forwardId, reverseId];
          const placeholders = ids.map(() => '?').join(',');
          const primers = await db.select(
            `SELECT id FROM primers WHERE id IN (${placeholders}) ORDER BY id`,
            ids
          );
          const bindings = await db.select(
            `SELECT id, primer_id FROM primer_bindings WHERE primer_id IN (${placeholders}) ORDER BY primer_id`,
            ids
          );
          const entities = (
            await Promise.all(ids.map((id) => window.electronAPI.lims.queryEntities({ id })))
          ).flat();
          const files = await db.select(
            `SELECT entity_id FROM catalog_entity_files WHERE entity_id IN (${placeholders}) ORDER BY entity_id`,
            ids
          );
          return {
            primers: primers.length,
            bindings: bindings.length,
            entities: entities.length,
            files: files.length,
          };
        },
        { forwardId: savedForward.primerId, reverseId: savedReverse.primerId }
      );
      expect(projectionCounts).toEqual({ primers: 2, bindings: 2, entities: 2, files: 2 });
      expect(workspace.git('status --porcelain')).toBe('');
      const subjects = workspace.git('log --format=%s -8');
      expect(subjects).toContain('Add primer pUC19_E2E2049_F');
      expect(subjects).toContain('Add primer pUC19_E2E2049_R');
      expect(subjects).toContain('Update primer pUC19_E2E2049_F');

      const internalSpacers = await callStdioTool<OligoModificationList>(
        fullClient,
        'list_oligo_modifications',
        { vendor: 'idt', placement: 'internal', query: 'spacer' }
      );
      expect(internalSpacers).toMatchObject({ vendor: 'idt' });
      expect(internalSpacers.constraints).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            id: 'idt-dtpa-documented-adjacent-series',
            enforcement: 'informational',
            maximumDocumented: 3,
            sourceUrl: expect.stringContaining('idtdna.com'),
          }),
          expect.objectContaining({
            id: 'idt-terminal-biotin-spacer18-max-consecutive',
            enforcement: 'hard',
            maximum: 3,
            sourceUrl: expect.stringContaining('idtdna.com'),
          }),
        ])
      );
      expect(internalSpacers.modifications).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            code: 'iSp18',
            placement: 'internal',
            productUrl: expect.stringContaining('/1393'),
          }),
          expect.objectContaining({ code: 'iSpC3', placement: 'internal' }),
        ])
      );
      expect(internalSpacers.modifications).not.toEqual(
        expect.arrayContaining([expect.objectContaining({ code: '3SpC3' })])
      );

      const dnaOnlyAvailability = await callStdioTool<OligoModificationList>(
        fullClient,
        'list_oligo_modifications',
        { vendor: 'idt', orderType: 'dna', query: '55HydMe-dC' }
      );
      const excludedFromRna = await callStdioTool<OligoModificationList>(
        fullClient,
        'list_oligo_modifications',
        { vendor: 'idt', orderType: 'rna', query: '55HydMe-dC' }
      );
      expect(dnaOnlyAvailability).toMatchObject({
        orderType: 'dna',
        count: 1,
        modifications: [
          expect.objectContaining({
            code: '55HydMe-dC',
            supportedOrderTypes: ['dna'],
          }),
        ],
      });
      expect(excludedFromRna).toMatchObject({
        orderType: 'rna',
        count: 0,
        modifications: [],
      });

      const deniedCreate = await narrowClient.callTool({
        name: 'create_primer',
        arguments: {
          name: 'Denied modified primer',
          artifactPath: 'primers/denied-modified.primer.json',
          oligo: { vendor: 'idt', notation: '/5Phos/ACGTACGTACGT' },
        },
      });
      expect(deniedCreate.isError).toBe(true);
      expect(JSON.stringify(deniedCreate)).toMatch(/INSUFFICIENT_SCOPE/);
      expect(existsSync(join(workspace.dir, 'primers/denied-modified.primer.json'))).toBe(false);

      const invalidPlacement = await fullClient.callTool({
        name: 'create_primer',
        arguments: {
          name: 'Invalid modified primer',
          artifactPath: 'primers/invalid-modified.primer.json',
          oligo: { vendor: 'idt', notation: 'ACGTACGTACGT/5Phos/' },
        },
      });
      expect(invalidPlacement.isError, JSON.stringify(invalidPlacement)).toBe(true);
      const invalidText = invalidPlacement.content.find((block) => block.type === 'text');
      expect(invalidText?.type).toBe('text');
      expect(JSON.parse(invalidText?.type === 'text' ? invalidText.text : '{}')).toMatchObject({
        ok: false,
        error: {
          code: 'PRIMER_MUTATION_FAILED',
          message: expect.stringContaining('can only be used at the 5′ end'),
          details: { changed: false },
        },
      });
      expect(existsSync(join(workspace.dir, 'primers/invalid-modified.primer.json'))).toBe(false);

      const createdNotation = '/5Phos/AC+GTAC/iSp18/GTACGT/3SpC3/';
      const createdModified = await callStdioTool<PrimerContentMutation>(
        fullClient,
        'create_primer',
        {
          name: 'MCP modified primer',
          artifactPath: 'primers/mcp-modified.primer.json',
          oligo: { vendor: 'idt', notation: createdNotation },
        }
      );
      expect(createdModified).toMatchObject({
        changed: true,
        artifactRevision: 1,
        sequence: { bases: 'ACGTACGTACGT' },
        idtNotation: createdNotation,
        bindingCount: 0,
        gitCommitted: true,
      });
      const createdReadback = await callStdioTool<PrimerReadback>(fullClient, 'get_primer', {
        primerId: createdModified.primerId,
      });
      expect(createdReadback).toMatchObject({
        found: true,
        primerId: createdModified.primerId,
        artifactRevision: 1,
        sequence: { bases: 'ACGTACGTACGT' },
        idtNotation: createdNotation,
        oligo: {
          vendor: 'idt',
          notation: createdNotation,
          modifications: expect.arrayContaining([
            expect.objectContaining({ vendorCode: '5Phos', placement: 'five-prime' }),
            expect.objectContaining({ vendorCode: '+G', placement: 'internal' }),
            expect.objectContaining({ vendorCode: 'iSp18', placement: 'internal' }),
            expect.objectContaining({ vendorCode: '3SpC3', placement: 'three-prime' }),
          ]),
        },
      });

      const updatedNotation = '/5Phos/ACGTAC/iSpC3/GTACGT/3Sp18/';
      const updatedModified = await callStdioTool<PrimerContentMutation>(
        fullClient,
        'update_primer',
        {
          primerId: createdModified.primerId,
          expectedArtifactRevision: createdModified.artifactRevision,
          oligo: { vendor: 'idt', notation: updatedNotation },
        }
      );
      expect(updatedModified).toMatchObject({
        changed: true,
        primerId: createdModified.primerId,
        artifactRevision: 2,
        sequence: { bases: 'ACGTACGTACGT' },
        idtNotation: updatedNotation,
        bindingCount: 0,
        gitCommitted: true,
      });
      const modifiedArtifact = JSON.parse(
        readFileSync(join(workspace.dir, 'primers/mcp-modified.primer.json'), 'utf8')
      ) as {
        id: string;
        artifactRevision: number;
        sequence: { bases: string };
        oligo?: { notation: string };
        metadata: { actor: string };
      };
      expect(modifiedArtifact).toMatchObject({
        id: createdModified.primerId,
        artifactRevision: 2,
        sequence: { bases: 'ACGTACGTACGT' },
        oligo: { notation: updatedNotation },
        metadata: { actor: 'agent' },
      });
      expect(workspace.git('status --porcelain')).toBe('');
      expect(workspace.git('log -1 --format=%s -- primers/mcp-modified.primer.json')).toBe(
        'Update primer MCP modified primer'
      );

      const rnaNotation = '/5Phos/rArUmCrGrArUrCrGrArUrCrG/3SpC3/';
      const createdRna = await callStdioTool<PrimerContentMutation>(fullClient, 'create_primer', {
        name: 'MCP RNA oligo',
        artifactPath: 'primers/mcp-rna.primer.json',
        oligo: { vendor: 'idt', orderType: 'rna', notation: rnaNotation },
      });
      expect(createdRna).toMatchObject({
        changed: true,
        artifactRevision: 1,
        sequence: { bases: 'AUCGAUCGAUCG' },
        oligo: { vendor: 'idt', orderType: 'rna', notation: rnaNotation },
        idtNotation: rnaNotation,
        bindingCount: 0,
        gitCommitted: true,
      });
      const rnaReadback = await callStdioTool<PrimerReadback>(fullClient, 'get_primer', {
        primerId: createdRna.primerId,
      });
      expect(rnaReadback).toMatchObject({
        found: true,
        primerId: createdRna.primerId,
        sequence: { bases: 'AUCGAUCGAUCG' },
        oligo: { vendor: 'idt', orderType: 'rna', notation: rnaNotation },
        idtNotation: rnaNotation,
        bindings: [],
      });
      const rnaArtifact = JSON.parse(
        readFileSync(join(workspace.dir, 'primers/mcp-rna.primer.json'), 'utf8')
      ) as {
        sequence: { bases: string };
        oligo?: { orderType?: string; notation: string };
        computed: { tmC: number | null; tmCalculation?: unknown };
      };
      expect(rnaArtifact).toMatchObject({
        sequence: { bases: 'AUCGAUCGAUCG' },
        oligo: { orderType: 'rna', notation: rnaNotation },
        computed: { tmC: null },
      });
      expect(rnaArtifact.computed.tmCalculation).toBeUndefined();
      expect(pageErrors).toEqual([]);
      expect(relevantConsoleErrors).toEqual([]);
      expect(relevantResponseFailures).toEqual([]);
    };
    const useCompleted = (async () => {
      if (!(await startupComplete)) return;
      try {
        await runBody();
      } catch (error) {
        recordFailure('primer-body', error);
        throw error;
      }
    })();
    void useCompleted.catch(() => undefined);

    await Promise.all(
      companions.map(({ client, transport, label }) =>
        useStdioClient(client, transport, () => useCompleted, {
          label,
          observe: (observation) =>
            testInfo.attach(label + '-' + observation.phase, {
              body: Buffer.from(JSON.stringify(observation)),
              contentType: 'application/json',
            }),
        }).catch((error: unknown) => {
          recordFailure(label + '-lifetime', error);

          finishStartup(false);
        })
      )
    );
    try {
      await testInfo.attach('primer-companion-outcome', {
        body: Buffer.from(
          JSON.stringify({
            primaryPresent,
            secondaryFailureCount: secondaryFailures.length,
            secondaryStages: secondaryFailures.map((failure) => failure.stage),
          })
        ),
        contentType: 'application/json',
      });
    } catch (error) {
      recordFailure('primer-outcome-observation', error);
    }
    if (primaryPresent) throw primary;
  });
});

async function saveCandidate(
  client: Client,
  design: DesignResult,
  candidate: DesignCandidate,
  name: string,
  artifactPath: string
): Promise<SaveResult> {
  const saved = await callStdioTool<SaveResult>(client, 'save_designed_primer', {
    designId: design.designId,
    candidateId: candidate.candidateId,
    name,
    artifactPath,
  });
  expect(saved).toMatchObject({
    saved: true,
    artifactRevision: 1,
    candidateId: candidate.candidateId,
    bindingCount: 0,
  });
  expect(saved.artifactChecksum).toMatch(/^sha256:[a-f0-9]{64}$/);
  return saved;
}

async function addBinding(
  client: Client,
  saved: SaveResult,
  candidate: DesignCandidate,
  targetDocumentId: string
): Promise<BindingMutationResult> {
  return callStdioTool<BindingMutationResult>(
    client,
    'add_primer_binding',
    bindingArguments(saved.primerId, saved.artifactRevision, candidate, targetDocumentId)
  );
}

function bindingArguments(
  primerId: string,
  expectedArtifactRevision: number,
  candidate: DesignCandidate,
  targetDocumentId: string
): Record<string, unknown> {
  return {
    primerId,
    targetDocumentId,
    start: candidate.binding.start,
    end: candidate.binding.end,
    strand: candidate.binding.strand,
    expectedArtifactRevision,
    maxMismatches: 0,
  };
}

function assertReadback(
  readback: PrimerReadback,
  saved: SaveResult,
  design: DesignResult,
  candidate: DesignCandidate,
  bindingId: string,
  revision: number
): void {
  expect(readback).toMatchObject({
    found: true,
    primerId: saved.primerId,
    artifactRevision: revision,
    designProvenance: {
      designId: design.designId,
      candidateId: candidate.candidateId,
      pbsSequence: candidate.pbsSequence,
      target: {
        fileContentHash: design.target.fileContentHash,
        normalizedSequenceHash: design.target.normalizedSequenceHash,
      },
      tm: { provider: { source: 'local', verified: false, conc_nM: expect.any(Number) } },
    },
    artifact: {
      path: saved.artifactPath,
      checksum: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
      schema: 'dnaforge.primer',
      schemaVersion: 3,
    },
    registry: {
      limsEntity: { id: saved.primerId, kind: 'oligo', registrationStatus: 'registered' },
      catalogFile: {
        entityId: saved.primerId,
        relativePath: saved.artifactPath,
        fileKind: 'primer-artifact',
        contentHash: expect.stringMatching(/^sha256:/),
      },
    },
  });
  expect(readback.artifact.checksum).not.toBe(saved.artifactChecksum);
  expect(readback.bindings).toHaveLength(1);
  expect(readback.bindings[0]).toMatchObject({
    id: bindingId,
    sequenceId: design.target.sequenceId,
    coordinates: {
      start: candidate.binding.start,
      end: candidate.binding.end,
      strand: candidate.binding.strand,
    },
    alignment: { identity: 1, editDistance: 0, mismatchPositions: [] },
  });
}

async function callStdioTool<T>(client: Client, name: string, args: unknown): Promise<T> {
  const response = await client.callTool({ name, arguments: args as Record<string, unknown> });
  return readSuccessfulResult<T>(response);
}

function readSuccessfulResult<T>(response: unknown): T {
  expect((response as { isError?: boolean }).isError, JSON.stringify(response)).not.toBe(true);
  expect(response).toMatchObject({ structuredContent: { ok: true } });
  return (response as { structuredContent: { ok: true; result: T } }).structuredContent.result;
}

async function sidecarConnection(
  page: Page,
  electronApp: ElectronApplication
): Promise<{ apiUrl: string; sessionToken: string }> {
  const apiUrl = await page.evaluate(() => window.electronAPI?.config?.getApiUrl?.());
  const sessionToken = await electronApp.evaluate(() => {
    const bridge = (
      globalThis as typeof globalThis & {
        __waypointTest?: { getSidecarSessionState(): { token: string } };
      }
    ).__waypointTest;
    return bridge?.getSidecarSessionState().token ?? null;
  });
  if (!apiUrl || !sessionToken) throw new Error('E2E-2049 sidecar connection is unavailable.');
  return { apiUrl, sessionToken };
}

async function waitForSidecar(apiUrl: string): Promise<void> {
  await expect
    .poll(
      async () => {
        try {
          const response = await fetch(`${apiUrl.replace(/\/+$/, '')}/health`);
          return response.ok ? 'ok' : `http-${response.status}`;
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      },
      { timeout: 45_000, intervals: [250, 500, 1_000] }
    )
    .toBe('ok');
}

type ActionResource = {
  resource: {
    action: { toolName: string };
    auditRecords: Array<{
      actorKind: string;
      capabilityCheck?: { satisfied?: boolean };
    }>;
  };
};

function actionIdFromMcpResponse(response: unknown): string | null {
  if (typeof response === 'string') {
    try {
      return actionIdFromMcpResponse(JSON.parse(response));
    } catch {
      const match = response.match(/action_id[\\"']*\s*:\s*[\\"']+([^\\"']+)/i);
      return match?.[1] ?? null;
    }
  }
  if (!response || typeof response !== 'object') return null;
  for (const [key, value] of Object.entries(response as Record<string, unknown>)) {
    if (
      (key === 'action_id' || key === 'actionId' || key === 'jobId') &&
      typeof value === 'string'
    ) {
      return value;
    }
    const nested = actionIdFromMcpResponse(value);
    if (nested) return nested;
  }
  return null;
}

async function readActionResource(
  connection: { apiUrl: string; sessionToken: string },
  actionId: string
): Promise<ActionResource | null> {
  const response = await fetch(
    `${connection.apiUrl.replace(/\/+$/, '')}/mcp/actions/${encodeURIComponent(actionId)}`,
    {
      headers: {
        'X-DNAForge-Session': connection.sessionToken,
        'X-DNAForge-Agent-Identity': MCP_AGENT_IDENTITY,
        'X-DNAForge-Agent-Capabilities': 'read-workspace',
      },
    }
  );
  return response.ok ? ((await response.json()) as ActionResource) : null;
}

function assertArtifactOnDisk(workspaceRoot: string, saved: SaveResult): void {
  const path = join(workspaceRoot, saved.artifactPath);
  expect(existsSync(path)).toBe(true);
  expect(JSON.parse(readFileSync(path, 'utf8'))).toMatchObject({ id: saved.primerId });
}
