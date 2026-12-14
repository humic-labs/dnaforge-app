// @electron-lane linux
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import type { Page } from '@playwright/test';
import { parseGenBankFull, serializeGenBank } from '@waypoint/sequence-utils';
import {
  parseWorkspaceIdentity,
  type WorkspaceIdentity,
} from '../../packages/core/domain-services/src/scientific-documents';
import type { ScientificWorkspaceSubmission } from '../../packages/core/domain-services/src/scientific-objects';
import {
  parseResourceId,
  parseResourceRevisionId,
  parseWorkspacePath,
  defineBlob,
} from '../../packages/core/workspace-revisions/src/index';
import { test, expect, openSequenceDocument } from './electron-fixtures';
import { standaloneGenBankTest } from './fixtures/standalone-genbank';
import { workspaceScopeKey } from '../../apps/desktop/src/shared/workspace-scoped-identity';
import {
  buildPrimerArtifact,
  parsePrimerArtifact,
  revisePrimerArtifactContent,
  serializePrimerArtifact,
} from '../../apps/desktop/src/features/primers/public/primer-artifact';
import { parseIdtOligoNotation } from '../../packages/core/scientific-artifacts/src/shared/primers/oligo-modifications';
import { serializeEntityArtifact } from '../../packages/core/scientific-artifacts/src/shared/entity-artifact';

async function list(page: Page, root: string, workspace: WorkspaceIdentity) {
  return page.evaluate((input) => window.electronAPI.scientificObjects.list(input), {
    workspaceRoot: root,
    request: { workspace },
  });
}
async function submit(
  page: Page,
  root: string,
  workspace: WorkspaceIdentity,
  request: ScientificWorkspaceSubmission
) {
  return page.evaluate((input) => window.electronAPI.scientificObjects.submit(input), {
    workspaceRoot: root,
    request: { ...request, workspace },
  });
}

async function closedSequenceIdentity(page: Page, root: string, path: string) {
  const readIdentity = () =>
    page.evaluate(
      async ({ root, path }) => {
        const workspace = (
          await window.electronAPI.db.select<{ id: number; repo_uuid: string | null }>(
            'SELECT id, repo_uuid FROM workspaces WHERE path = ?',
            [root]
          )
        )[0];
        const file = (
          await window.electronAPI.db.select<{ entity_id: string }>(
            "SELECT entity_id FROM catalog_entity_files WHERE path = ? AND status = 'current'",
            [path]
          )
        )[0];
        return { ...workspace, documentId: file?.entity_id };
      },
      { root, path }
    );
  await expect.poll(async () => (await readIdentity()).documentId).toBeTruthy();
  return readIdentity();
}

async function viewerBases(page: Page, documentId: string): Promise<string | null> {
  return page.evaluate((id) => {
    const bridge = window.__test as unknown as {
      getSequenceStore(): { sequences: Record<string, { sequence: string }> };
    };
    return bridge.getSequenceStore().sequences[id]?.sequence ?? null;
  }, documentId);
}

standaloneGenBankTest(
  'native planned strain links preserve closed sequence and parent history, reject cycles, and reopen through the ordinary Registry',
  async ({ page, workspace, relaunchElectron }) => {
    const errors: string[] = [];
    const watch = (window: Page) => {
      window.on('pageerror', (error) => errors.push(error.message));
      window.on('console', (message) => {
        if (
          (message.type() === 'error' &&
            /scientific|strain|entity artifact|projection/iu.test(message.text())) ||
          /Failed to reconcile workspace on mount/iu.test(message.text())
        )
          errors.push(message.text());
      });
    };
    watch(page);
    const row = await closedSequenceIdentity(page, workspace.dir, workspace.gbFile);
    if (!row.documentId) throw new Error('Closed sequence has no stable catalog identity.');
    const sequenceId = row.documentId;
    const identity = parseWorkspaceIdentity(workspaceScopeKey(row.repo_uuid, row.id));
    expect(
      await page.evaluate(() =>
        window.__test!.getLoadedSequences().sequences.map((sequence) => sequence.documentId)
      )
    ).not.toContain(sequenceId);
    const source = readFileSync(workspace.gbFile, 'utf8');
    const parent = {
      schema: 'waypoint.entity.v1' as const,
      id: 'native-parent-stock',
      kind: 'strain',
      name: 'BY4741 parent stock',
      fields: {
        genotypeCanonical: 'MATa his3Δ1 leu2Δ0 met15Δ0 ura3Δ0',
        species: 'Saccharomyces cerevisiae',
      },
      registrationStatus: 'tracked' as const,
      domainStatus: 'planned',
      source: { type: 'manual' as const, values: { origin: 'parent stock' } },
      relationships: [],
    };
    const child = {
      ...parent,
      id: 'native-planned-derivative',
      name: 'BY4741 planned derivative',
      fields: { ...parent.fields, selectableMarkers: ['URA3'], customField: { preserve: true } },
      relationships: [
        {
          type: 'derives_from',
          fromEntityId: 'native-planned-derivative',
          toEntityId: parent.id,
          payload: {
            assertion: 'planned',
            method: 'homologous recombination',
            source: { stock: 'BY4741', preserve: [1, 'record'] },
          },
        },
        {
          type: 'carried_by',
          fromEntityId: sequenceId,
          toEntityId: 'native-planned-derivative',
          payload: { assertion: 'planned', marker: 'URA3', purpose: 'recorded carriage proposal' },
        },
      ],
    };
    const parentText = serializeEntityArtifact(parent),
      childText = serializeEntityArtifact(child);
    expect(
      await submit(page, workspace.dir, identity, {
        operationId: 'native-strain-links-import',
        expectedHead: null,
        source: {
          kind: 'documents',
          entries: [
            {
              resourceId: sequenceId,
              path: basename(workspace.gbFile),
              representation: { format: 'genbank-v1', text: source },
            },
            {
              resourceId: parent.id,
              path: 'parent.entity.json',
              representation: { format: 'strain-entity-v1', text: parentText },
            },
            {
              resourceId: child.id,
              path: 'derivative.entity.json',
              representation: { format: 'strain-entity-v1', text: childText },
            },
          ],
        },
      })
    ).toMatchObject({ receipt: { outcome: 'changed' }, delivery: { kind: 'complete' } });
    const initial = await list(page, workspace.dir, identity);
    expect(initial.entries).toHaveLength(5);
    const oldParent = initial.entries.find((entry) => entry.resourceId === parent.id)!;
    const oldSequence = initial.entries.find((entry) => entry.resourceId === sequenceId)!;
    const descent = initial.entries.find((entry) => entry.document.kind === 'strain-descent')!;
    const carriage = initial.entries.find((entry) => entry.document.kind === 'strain-sequence')!;
    expect(descent.document).toMatchObject({
      strainId: child.id,
      parent: { resourceId: parent.id, revisionId: oldParent.revisionId },
      assertion: 'planned',
      evidence: [],
      fields: { nativeRelationshipType: 'derives_from', payload: child.relationships[0].payload },
    });
    expect(carriage.document).toMatchObject({
      strainId: child.id,
      sequence: { resourceId: sequenceId, revisionId: oldSequence.revisionId },
      fields: { nativeRelationshipType: 'carried_by', payload: child.relationships[1].payload },
    });
    expect(readFileSync(join(workspace.dir, 'derivative.entity.json'), 'utf8')).toBe(childText);
    const newerParentText = serializeEntityArtifact({
      ...parent,
      name: 'Renamed BY4741 parent stock',
    });
    const newerSource = source.replace(/(ORIGIN\s*\n\s*\d+\s+)[acgt]/iu, '$1n');
    writeFileSync(join(workspace.dir, 'parent.entity.json'), newerParentText);
    writeFileSync(workspace.gbFile, newerSource);
    expect(
      await submit(page, workspace.dir, identity, {
        operationId: 'native-strain-target-edits',
        expectedHead: initial.head,
        source: { kind: 'working-files' },
      })
    ).toMatchObject({ receipt: { outcome: 'changed' }, delivery: { kind: 'complete' } });
    const edited = await list(page, workspace.dir, identity);
    for (const old of [descent, carriage])
      expect(edited.entries.find((entry) => entry.resourceId === old.resourceId)?.revisionId).toBe(
        old.revisionId
      );
    const newParent = edited.entries.find((entry) => entry.resourceId === parent.id)!;
    const newSequence = edited.entries.find((entry) => entry.resourceId === sequenceId)!;
    expect(newParent.revisionId).not.toBe(oldParent.revisionId);
    expect(newSequence.revisionId).not.toBe(oldSequence.revisionId);
    const pinnedChild = {
      ...child,
      relationships: child.relationships.map((relationship) => ({
        ...relationship,
        payload: {
          ...relationship.payload,
          targetRevisionId:
            relationship.type === 'derives_from' ? newParent.revisionId : newSequence.revisionId,
        },
      })),
    };
    const pinnedChildText = serializeEntityArtifact(pinnedChild);
    writeFileSync(join(workspace.dir, 'derivative.entity.json'), pinnedChildText);
    expect(
      await submit(page, workspace.dir, identity, {
        operationId: 'native-strain-explicit-pins',
        expectedHead: edited.head,
        source: { kind: 'working-files' },
      })
    ).toMatchObject({ receipt: { outcome: 'changed' }, delivery: { kind: 'complete' } });
    const accepted = await list(page, workspace.dir, identity);
    expect(
      accepted.entries.find((entry) => entry.resourceId === descent.resourceId)?.document
    ).toMatchObject({ parent: { resourceId: parent.id, revisionId: newParent.revisionId } });
    expect(
      accepted.entries.find((entry) => entry.resourceId === carriage.resourceId)?.document
    ).toMatchObject({ sequence: { resourceId: sequenceId, revisionId: newSequence.revisionId } });
    const cyclic = serializeEntityArtifact({
      ...parent,
      relationships: [
        {
          type: 'derives_from',
          fromEntityId: parent.id,
          toEntityId: child.id,
          payload: { assertion: 'planned' },
        },
      ],
    });
    writeFileSync(join(workspace.dir, 'parent.entity.json'), cyclic);
    expect(
      await submit(page, workspace.dir, identity, {
        operationId: 'native-strain-cycle',
        expectedHead: accepted.head,
        source: { kind: 'working-files' },
      })
    ).toMatchObject({ receipt: { outcome: 'rejected' }, delivery: null });
    expect((await list(page, workspace.dir, identity)).head).toBe(accepted.head);
    expect(readFileSync(join(workspace.dir, 'parent.entity.json'), 'utf8')).toBe(cyclic);
    expect(readFileSync(join(workspace.dir, 'derivative.entity.json'), 'utf8')).toBe(
      pinnedChildText
    );
    writeFileSync(join(workspace.dir, 'parent.entity.json'), newerParentText);
    const workingChildText = serializeEntityArtifact({
      ...pinnedChild,
      name: 'Unaccepted working derivative',
    });
    writeFileSync(join(workspace.dir, 'derivative.entity.json'), workingChildText);
    const reopened = await relaunchElectron();
    watch(reopened);
    expect((await list(reopened, workspace.dir, identity)).head).toBe(accepted.head);
    expect(readFileSync(join(workspace.dir, 'derivative.entity.json'), 'utf8')).toBe(
      workingChildText
    );
    for (const old of [descent, carriage, oldParent, oldSequence]) {
      const historical = await reopened.evaluate(
        (input) => window.electronAPI.scientificObjects.read(input),
        {
          workspaceRoot: workspace.dir,
          request: { workspace: identity, resourceId: old.resourceId, revisionId: old.revisionId },
        }
      );
      expect(historical?.document).toEqual(old.document);
    }
    await expect
      .poll(() =>
        reopened.evaluate((id) => window.electronAPI.lims.queryEntities({ id }), child.id)
      )
      .toEqual([
        expect.objectContaining({
          name: child.name,
          fields: expect.objectContaining(child.fields),
        }),
      ]);
    const preview = await reopened.evaluate(
      (entityId) => window.electronAPI.lims.getRegistryPreview({ entityId }),
      child.id
    );
    expect(preview.outgoingLinks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          link: expect.objectContaining({
            type: 'derives_from',
            payload: pinnedChild.relationships[0].payload,
          }),
          entity: expect.objectContaining({ id: parent.id }),
        }),
      ])
    );
    expect(preview.incomingLinks).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          link: expect.objectContaining({
            type: 'carried_by',
            payload: pinnedChild.relationships[1].payload,
          }),
          entity: expect.objectContaining({ id: sequenceId }),
        }),
      ])
    );
    await reopened
      .locator(
        `[data-testid="file-tree-item"][data-entry-path="${join(workspace.dir, 'derivative.entity.json')}"]`
      )
      .dblclick();
    const editor = reopened.getByRole('textbox', {
      name: 'Code editor for derivative.entity.json',
    });
    await expect(editor).toBeVisible();
    await expect(editor).toContainText('Unaccepted working derivative');
    await expect(editor).toContainText(child.fields.genotypeCanonical);
    await expect(editor).toHaveAttribute('aria-readonly', 'true');
    await reopened
      .getByTestId('text-editor')
      .locator('.cm-scroller')
      .evaluate((element) => {
        element.scrollTop += 600;
      });
    await expect(editor).toContainText(newParent.revisionId);
    await expect(editor).toContainText(newSequence.revisionId);
    expect((await list(reopened, workspace.dir, identity)).head).toBe(accepted.head);
    expect(readFileSync(join(workspace.dir, 'derivative.entity.json'), 'utf8')).toBe(
      workingChildText
    );
    expect(
      await reopened.evaluate((id) => window.electronAPI.lims.queryEntities({ id }), child.id)
    ).toEqual([
      expect.objectContaining({ name: child.name, fields: expect.objectContaining(child.fields) }),
    ]);
    expect(errors).toEqual([]);
  }
);

standaloneGenBankTest(
  'native primer placements pin closed source history and reattach only through an explicit matching file proposal',
  async ({ page, workspace, relaunchElectron }) => {
    const errors: string[] = [];
    const watch = (window: Page) => {
      window.on('pageerror', (error) => errors.push(error.message));
      window.on('console', (message) => {
        if (
          message.type() === 'error' &&
          /scientific|primer|projection|binding/iu.test(message.text())
        )
          errors.push(message.text());
      });
    };
    watch(page);
    const row = await closedSequenceIdentity(page, workspace.dir, workspace.gbFile);
    expect(row.documentId).toBeTruthy();
    if (!row.documentId) throw new Error('Closed sequence has no stable catalog identity.');
    const identity = parseWorkspaceIdentity(workspaceScopeKey(row.repo_uuid, row.id));
    const targetId = row.documentId;
    expect(
      await page.evaluate(() =>
        window.__test!.getLoadedSequences().sequences.map((sequence) => sequence.documentId)
      )
    ).not.toContain(targetId);
    const source = readFileSync(workspace.gbFile, 'utf8');
    const sequence = parseGenBankFull(source);
    const hash = (text: string) => defineBlob(new TextEncoder().encode(text)).hash;
    const artifact = await buildPrimerArtifact({
      id: 'native-bound-primer',
      catalogNumber: 'PR-000094',
      name: 'Closed source verification',
      sequence: sequence.sequence.slice(100, 120),
      workspaceRoot: workspace.dir,
      artifactPath: join(workspace.dir, 'placed.primer.json'),
      source: 'manual',
      binding: {
        id: 'native-closed-placement',
        targetDocumentId: targetId,
        targetFilePath: workspace.gbFile,
        targetLength: sequence.sequence.length,
        targetTopology: 'circular',
        targetFileContentHash: hash(source),
        targetNormalizedSequenceHash: hash(sequence.sequence.toUpperCase()),
        start: 100,
        end: 120,
        strand: 1,
      },
    });
    const primerText = serializePrimerArtifact(artifact);
    expect(
      await submit(page, workspace.dir, identity, {
        operationId: 'native-placed-import',
        expectedHead: null,
        source: {
          kind: 'documents',
          entries: [
            {
              resourceId: targetId,
              path: basename(workspace.gbFile),
              representation: { format: 'genbank-v1', text: source },
            },
            {
              resourceId: artifact.id,
              path: 'placed.primer.json',
              representation: { format: 'primer-v2', text: primerText },
            },
          ],
        },
      })
    ).toMatchObject({ receipt: { outcome: 'changed' }, delivery: { kind: 'complete' } });
    const initial = await list(page, workspace.dir, identity);
    expect(initial.entries).toHaveLength(3);
    const target = initial.entries.find((entry) => entry.resourceId === targetId)!;
    const binding = initial.entries.find(
      (entry) => entry.resourceId === 'native-closed-placement'
    )!;
    expect(binding.document).toMatchObject({
      kind: 'primer-binding',
      primerId: artifact.id,
      target: { resourceId: targetId, revisionId: target.revisionId },
      coordinates: { start: 100, end: 120, strand: 1 },
    });
    expect(readFileSync(join(workspace.dir, binding.path), 'utf8')).toContain(target.revisionId);
    const edited = source.replace(/(ORIGIN\s*\n\s*\d+\s+)[acgt]/iu, '$1n');
    writeFileSync(workspace.gbFile, edited);
    expect(
      await submit(page, workspace.dir, identity, {
        operationId: 'native-placed-source-edit',
        expectedHead: initial.head,
        source: { kind: 'working-files' },
      })
    ).toMatchObject({ receipt: { outcome: 'changed' }, delivery: { kind: 'complete' } });
    const afterSource = await list(page, workspace.dir, identity);
    expect(
      afterSource.entries.find((entry) => entry.resourceId === binding.resourceId)?.revisionId
    ).toBe(binding.revisionId);
    const newerTarget = afterSource.entries.find((entry) => entry.resourceId === targetId)!;
    expect(newerTarget.revisionId).not.toBe(target.revisionId);
    const reattached = {
      ...artifact,
      artifactRevision: artifact.artifactRevision + 1,
      bindings: artifact.bindings.map((binding) => ({
        ...binding,
        target: {
          ...binding.target,
          fileContentHash: hash(edited),
          normalizedSequenceHash: hash(parseGenBankFull(edited).sequence.toUpperCase()),
        },
      })),
    };
    const reattachedText = serializePrimerArtifact(reattached);
    writeFileSync(join(workspace.dir, 'placed.primer.json'), reattachedText);
    expect(
      await submit(page, workspace.dir, identity, {
        operationId: 'native-placed-reattach',
        expectedHead: afterSource.head,
        source: { kind: 'working-files' },
      })
    ).toMatchObject({ receipt: { outcome: 'changed' }, delivery: { kind: 'complete' } });
    const accepted = await list(page, workspace.dir, identity);
    expect(
      accepted.entries.find((entry) => entry.resourceId === binding.resourceId)?.document
    ).toMatchObject({ target: { resourceId: targetId, revisionId: newerTarget.revisionId } });
    const invalid = serializePrimerArtifact({
      ...reattached,
      bindings: reattached.bindings.map((binding) => ({
        ...binding,
        target: { ...binding.target, normalizedSequenceHash: hash('wrong sequence') },
      })),
    });
    writeFileSync(join(workspace.dir, 'placed.primer.json'), invalid);
    await expect(
      submit(page, workspace.dir, identity, {
        operationId: 'native-placed-reject',
        expectedHead: accepted.head,
        source: { kind: 'working-files' },
      })
    ).rejects.toThrow(/snapshot|match|pinned/iu);
    expect((await list(page, workspace.dir, identity)).head).toBe(accepted.head);
    expect(readFileSync(join(workspace.dir, 'placed.primer.json'), 'utf8')).toBe(invalid);
    writeFileSync(join(workspace.dir, 'placed.primer.json'), reattachedText);
    const reopened = await relaunchElectron();
    watch(reopened);
    const historical = await reopened.evaluate(
      (input) => window.electronAPI.scientificObjects.read(input),
      {
        workspaceRoot: workspace.dir,
        request: {
          workspace: identity,
          resourceId: binding.resourceId,
          revisionId: binding.revisionId,
        },
      }
    );
    expect(historical?.document).toEqual(binding.document);
    await expect
      .poll(() =>
        reopened.evaluate((id) => window.electronAPI.lims.queryEntities({ id }), artifact.id)
      )
      .toEqual([
        expect.objectContaining({
          fields: expect.objectContaining({
            bindings: [
              expect.objectContaining({
                target: expect.objectContaining({
                  documentId: targetId,
                  normalizedSequenceHash: hash(parseGenBankFull(edited).sequence.toUpperCase()),
                }),
              }),
            ],
          }),
        }),
      ]);
    const opened = await openSequenceDocument(reopened, workspace.gbFile);
    expect(opened.documentId).toBe(targetId);
    await expect
      .poll(() => viewerBases(reopened, opened.documentId))
      .toBe(parseGenBankFull(edited).sequence);
    expect(errors).toEqual([]);
  }
);

test('native DNA, RNA and strain records retain their exact chemistry and provenance across acceptance, rejected identity edits, and normal Registry reopening', async ({
  page,
  workspace,
  relaunchElectron,
}) => {
  const errors: string[] = [];
  const watch = (window: Page) => {
    window.on('pageerror', (error) => errors.push(error.message));
    window.on('console', (message) => {
      if (
        message.type() === 'error' &&
        /scientific|primer|strain|entity artifact|projection/iu.test(message.text())
      )
        errors.push(message.text());
    });
  };
  watch(page);
  const row = await page.evaluate(
    async (root) =>
      (
        await window.electronAPI.db.select<{ id: number; repo_uuid: string | null }>(
          'SELECT id, repo_uuid FROM workspaces WHERE path = ?',
          [root]
        )
      )[0],
    workspace.dir
  );
  const identity = parseWorkspaceIdentity(workspaceScopeKey(row.repo_uuid, row.id));
  const entries = [];
  for (const [resourceId, notation, orderType] of [
    ['native-dna', '/5Phos/acgtACGTacgtACGTacgt/3SpC3/', 'dna'],
    ['native-rna', '/5Phos/rArCrG/i2FU/rArCrGrUrArCrGrU/3SpC3/', 'rna'],
  ] as const) {
    const parsed = parseIdtOligoNotation(notation, { orderType });
    expect(parsed.errors).toEqual([]);
    const path = `${resourceId}.primer.json`;
    const artifact = await buildPrimerArtifact({
      id: resourceId,
      catalogNumber: resourceId === 'native-dna' ? 'PR-000091' : 'PR-000092',
      name: resourceId,
      sequence: parsed.bases,
      ...(parsed.composition ? { oligo: parsed.composition } : {}),
      workspaceRoot: workspace.dir,
      artifactPath: join(workspace.dir, path),
      source: 'manual',
    });
    entries.push({
      resourceId,
      path,
      representation: { format: 'primer-v2', text: serializePrimerArtifact(artifact) },
    });
  }
  const strain = {
    schema: 'waypoint.entity.v1' as const,
    id: 'native-strain',
    kind: 'strain',
    name: 'BY4741',
    fields: {
      genotypeCanonical: 'MATa his3Δ1 leu2Δ0 met15Δ0 ura3Δ0',
      species: 'Saccharomyces cerevisiae',
      customField: { source: 'SGD', preserve: true },
    },
    registrationStatus: 'tracked' as const,
    domainStatus: 'planned',
    relationships: [],
    source: { type: 'manual' as const, values: { origin: 'parent stock' } },
  };
  entries.push({
    resourceId: strain.id,
    path: 'BY4741.entity.json',
    representation: { format: 'strain-entity-v1', text: serializeEntityArtifact(strain) },
  });
  expect(
    await submit(page, workspace.dir, identity, {
      operationId: 'native-records-import',
      expectedHead: null,
      source: { kind: 'documents', entries },
    })
  ).toMatchObject({ receipt: { outcome: 'changed' }, delivery: { kind: 'complete' } });
  for (const entry of entries)
    expect(readFileSync(join(workspace.dir, entry.path), 'utf8')).toBe(entry.representation.text);
  const initial = await list(page, workspace.dir, identity);
  expect(initial.entries).toHaveLength(3);
  expect(
    initial.entries.find((entry) => entry.resourceId === 'native-rna')?.document
  ).toMatchObject({
    molecule: 'RNA',
    bases: 'ACGUACGUACGU',
    fields: {
      computed: { tmC: null },
      oligoOrder: { notation: '/5Phos/rArCrG/i2FU/rArCrGrUrArCrGrU/3SpC3/' },
    },
  });
  const primer = parsePrimerArtifact(entries[0].representation.text);
  const revised = serializePrimerArtifact(
    await revisePrimerArtifactContent(primer, {
      name: 'Renamed modified DNA',
      sequence: primer.sequence.bases,
      oligo: primer.oligo,
    })
  );
  writeFileSync(join(workspace.dir, entries[0].path), revised);
  const revisedStrain = serializeEntityArtifact({
    ...strain,
    name: 'BY4741 planned derivative',
    fields: { ...strain.fields, selectableMarkers: ['URA3'] },
  });
  writeFileSync(join(workspace.dir, entries[2].path), revisedStrain);
  expect((await list(page, workspace.dir, identity)).head).toBe(initial.head);
  expect(
    await submit(page, workspace.dir, identity, {
      operationId: 'native-records-edit',
      expectedHead: initial.head,
      source: { kind: 'working-files' },
    })
  ).toMatchObject({ receipt: { outcome: 'changed' }, delivery: { kind: 'complete' } });
  const accepted = await list(page, workspace.dir, identity);
  const forged = revised
    .replace('"id": "native-dna"', '"id": "forged-id"')
    .replace('"entityId": "native-dna"', '"entityId": "forged-id"');
  writeFileSync(join(workspace.dir, entries[0].path), forged);
  await expect(
    submit(page, workspace.dir, identity, {
      operationId: 'native-records-forged-id',
      expectedHead: accepted.head,
      source: { kind: 'working-files' },
    })
  ).rejects.toThrow(/identity/iu);
  expect((await list(page, workspace.dir, identity)).head).toBe(accepted.head);
  expect(readFileSync(join(workspace.dir, entries[0].path), 'utf8')).toBe(forged);
  writeFileSync(join(workspace.dir, entries[0].path), revised);
  const reopened = await relaunchElectron();
  watch(reopened);
  for (const old of initial.entries) {
    const snapshot = await reopened.evaluate(
      (input) => window.electronAPI.scientificObjects.read(input),
      {
        workspaceRoot: workspace.dir,
        request: { workspace: identity, resourceId: old.resourceId, revisionId: old.revisionId },
      }
    );
    expect(snapshot?.document).toEqual(old.document);
    expect(snapshot?.representation?.text).toBe(
      entries.find((entry) => entry.resourceId === old.resourceId)?.representation.text
    );
  }
  await expect
    .poll(() =>
      reopened.evaluate(() => window.electronAPI.lims.queryEntities({ id: 'native-strain' }))
    )
    .toEqual([
      expect.objectContaining({
        name: 'BY4741 planned derivative',
        fields: expect.objectContaining({
          genotypeCanonical: strain.fields.genotypeCanonical,
          selectableMarkers: ['URA3'],
          customField: { source: 'SGD', preserve: true },
        }),
      }),
    ]);
  await expect
    .poll(() =>
      reopened.evaluate(() => window.electronAPI.lims.queryEntities({ id: 'native-rna' }))
    )
    .toEqual([
      expect.objectContaining({
        name: 'native-rna',
        kind: 'rna_oligo',
        fields: expect.objectContaining({
          sequence: expect.objectContaining({
            mode: 'inline',
            bases: 'ACGUACGUACGU',
            topology: 'linear',
            length: 12,
          }),
          oligo: expect.objectContaining({
            orderType: 'rna',
            notation: '/5Phos/rArCrG/i2FU/rArCrGrUrArCrGrU/3SpC3/',
          }),
        }),
      }),
    ]);
  await reopened
    .locator(
      `[data-testid="file-tree-item"][data-entry-path="${join(workspace.dir, entries[2].path)}"]`
    )
    .dblclick();
  const editor = reopened.getByRole('textbox', { name: 'Code editor for BY4741.entity.json' });
  await expect(editor).toBeVisible();
  await expect(editor).toContainText('BY4741 planned derivative');
  await expect(editor).toContainText(strain.fields.genotypeCanonical);
  expect(errors).toEqual([]);
});

test('native complete-file acceptance keeps historical identities and rejects an invalid batch without losing working edits', async ({
  page,
  workspace,
  relaunchElectron,
}) => {
  const row = await page.evaluate(async (root) => {
    const rows = await window.electronAPI.db.select<{ id: number; repo_uuid: string | null }>(
      'SELECT id, repo_uuid FROM workspaces WHERE path = ?',
      [root]
    );
    return rows[0];
  }, workspace.dir);
  expect(row).toBeDefined();
  const identity = parseWorkspaceIdentity(workspaceScopeKey(row.repo_uuid, row.id));
  const originalGenBank = readFileSync(workspace.gbFile, 'utf8');
  const molecule = parseGenBankFull(originalGenBank);
  const entries = [
    {
      resourceId: 'source',
      path: 'science/source.json',
      document: {
        formatVersion: 1,
        kind: 'sequence',
        name: molecule.name,
        molecule: 'DNA',
        bases: molecule.sequence,
        topology: molecule.circular ? 'circular' : 'linear',
        annotations: JSON.parse(JSON.stringify(molecule.annotations)),
        fields: {},
      },
    },
    {
      resourceId: 'primer',
      path: 'science/shared-primer.json',
      document: {
        formatVersion: 1,
        kind: 'primer',
        name: 'Source verification forward',
        molecule: 'DNA',
        bases: molecule.sequence.slice(100, 120),
        modifications: [],
        fields: {},
      },
    },
    {
      resourceId: 'strain',
      path: 'science/host.json',
      document: {
        formatVersion: 1,
        kind: 'strain',
        name: 'Planned cloning host',
        taxon: 'Escherichia coli',
        fields: { status: 'planned' },
      },
    },
  ];
  expect(
    await submit(page, workspace.dir, identity, {
      operationId: 'native-initial',
      expectedHead: null,
      source: { kind: 'documents', entries },
    })
  ).toMatchObject({ receipt: { outcome: 'changed' }, delivery: { kind: 'complete' } });
  const initial = await list(page, workspace.dir, identity);
  expect(initial.entries).toHaveLength(3);
  const originalPrimer = initial.entries.find((entry) => entry.resourceId === 'primer')!;
  const originalSource = initial.entries.find((entry) => entry.resourceId === 'source')!;
  const oldPin = { resourceId: originalPrimer.resourceId, revisionId: originalPrimer.revisionId };
  const relation = {
    resourceId: 'binding',
    path: 'science/binding.json',
    document: {
      formatVersion: 1,
      kind: 'primer-binding',
      primerId: 'primer',
      target: { resourceId: 'source', revisionId: originalSource.revisionId },
      coordinates: { start: 100, end: 120, strand: 1 },
    },
  };
  expect(
    await submit(page, workspace.dir, identity, {
      operationId: 'native-placement',
      expectedHead: initial.head,
      source: { kind: 'documents', entries: [...entries, relation] },
    })
  ).toMatchObject({ receipt: { outcome: 'changed' }, delivery: { kind: 'complete' } });
  const base = await list(page, workspace.dir, identity);
  const primerFile = join(workspace.dir, 'science/shared-primer.json');
  const draft = JSON.stringify(
    { ...entries[1].document, name: 'Renamed verification forward' },
    null,
    2
  );
  writeFileSync(primerFile, draft);
  expect((await list(page, workspace.dir, identity)).head).toBe(base.head);
  expect(
    (await list(page, workspace.dir, identity)).entries.find(
      (entry) => entry.resourceId === 'primer'
    )?.document
  ).toMatchObject({ name: 'Source verification forward' });
  expect(
    await submit(page, workspace.dir, identity, {
      operationId: 'native-file-edit',
      expectedHead: base.head,
      source: { kind: 'working-files' },
    })
  ).toMatchObject({ receipt: { outcome: 'changed' }, delivery: { kind: 'complete' } });
  const accepted = await list(page, workspace.dir, identity);
  expect(accepted.entries.find((entry) => entry.resourceId === 'primer')?.document).toMatchObject({
    name: 'Renamed verification forward',
  });

  const invalid = JSON.stringify({ ...relation.document, target: oldPin });
  writeFileSync(join(workspace.dir, relation.path), invalid);
  const keptDraft = JSON.stringify({ ...entries[1].document, name: 'Unaccepted working name' });
  writeFileSync(primerFile, keptDraft);
  expect(
    await submit(page, workspace.dir, identity, {
      operationId: 'native-invalid',
      expectedHead: accepted.head,
      source: { kind: 'working-files' },
    })
  ).toMatchObject({ receipt: { outcome: 'rejected' }, delivery: null });
  expect((await list(page, workspace.dir, identity)).head).toBe(accepted.head);
  expect(readFileSync(primerFile, 'utf8')).toBe(keptDraft);
  expect(readFileSync(join(workspace.dir, relation.path), 'utf8')).toBe(invalid);
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(originalGenBank);
  await expect(
    page.evaluate(() => window.electronAPI.db.select('SELECT * FROM scientific_revision_refs'))
  ).rejects.toThrow(/scientific.*service/i);

  const reopened = await relaunchElectron();
  expect((await list(reopened, workspace.dir, identity)).head).toBe(accepted.head);
  const historical = await reopened.evaluate(
    (input) => window.electronAPI.scientificObjects.read(input),
    { workspaceRoot: workspace.dir, request: { workspace: identity, ...oldPin } }
  );
  expect(historical?.document).toEqual(entries[1].document);
  expect(historical).not.toHaveProperty('path');
  expect(readFileSync(primerFile, 'utf8')).toBe(keptDraft);
  expect(readFileSync(join(workspace.dir, relation.path), 'utf8')).toBe(invalid);
});

standaloneGenBankTest(
  'native GenBank acceptance preserves the existing viewer format and exact historical source bytes',
  async ({ page, workspace, relaunchElectron }) => {
    const opened = await openSequenceDocument(page, workspace.gbFile);
    await expect(
      page.locator('[data-testid="sequence-viewer-container"] canvas').first()
    ).toBeVisible();
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const row = await page.evaluate(
      async (root) =>
        (
          await window.electronAPI.db.select<{ id: number; repo_uuid: string | null }>(
            'SELECT id, repo_uuid FROM workspaces WHERE path = ?',
            [root]
          )
        )[0],
      workspace.dir
    );
    const identity = parseWorkspaceIdentity(workspaceScopeKey(row.repo_uuid, row.id));
    const original = readFileSync(workspace.gbFile, 'utf8');
    const sequence = parseGenBankFull(original);
    expect(await viewerBases(page, opened.documentId)).toBe(sequence.sequence);
    expect(
      await submit(page, workspace.dir, identity, {
        operationId: 'native-genbank-import',
        expectedHead: null,
        source: {
          kind: 'documents',
          entries: [
            {
              resourceId: opened.documentId,
              path: basename(workspace.gbFile),
              representation: { format: 'genbank-v1', text: original },
            },
          ],
        },
      })
    ).toMatchObject({ receipt: { outcome: 'changed' }, delivery: { kind: 'complete' } });
    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(original);
    const initial = await list(page, workspace.dir, identity);
    expect(initial.entries[0].document).toMatchObject({
      bases: sequence.sequence,
      topology: 'circular',
    });
    const edited = serializeGenBank({
      ...sequence,
      name: 'RevisedNativeSource',
      sequence: 'N' + sequence.sequence.slice(1),
    });
    writeFileSync(workspace.gbFile, edited);
    expect((await list(page, workspace.dir, identity)).head).toBe(initial.head);
    expect(
      await submit(page, workspace.dir, identity, {
        operationId: 'native-genbank-files',
        expectedHead: initial.head,
        source: { kind: 'working-files' },
      })
    ).toMatchObject({ receipt: { outcome: 'changed' }, delivery: { kind: 'complete' } });
    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(edited);
    const accepted = await list(page, workspace.dir, identity);
    expect(accepted.entries[0].document).toMatchObject({
      name: 'RevisedNativeSource',
      bases: 'N' + sequence.sequence.slice(1),
    });
    writeFileSync(workspace.gbFile, 'Unsubmitted invalid GenBank');
    await expect(
      submit(page, workspace.dir, identity, {
        operationId: 'native-genbank-invalid',
        expectedHead: accepted.head,
        source: { kind: 'working-files' },
      })
    ).rejects.toThrow();
    expect((await list(page, workspace.dir, identity)).head).toBe(accepted.head);
    expect(readFileSync(workspace.gbFile, 'utf8')).toBe('Unsubmitted invalid GenBank');
    writeFileSync(workspace.gbFile, edited);
    const reopened = await relaunchElectron();
    reopened.on('pageerror', (error) => errors.push(error.message));
    const old = initial.entries[0];
    const historical = await reopened.evaluate(
      (input) => window.electronAPI.scientificObjects.read(input),
      {
        workspaceRoot: workspace.dir,
        request: { workspace: identity, resourceId: old.resourceId, revisionId: old.revisionId },
      }
    );
    expect(historical?.document).toEqual(old.document);
    expect(historical?.representation).toEqual({ format: 'genbank-v1', text: original });
    const reopenedDocument = await openSequenceDocument(reopened, workspace.gbFile);
    await expect(
      reopened.locator('[data-testid="sequence-viewer-container"] canvas').first()
    ).toBeVisible();
    expect(readFileSync(workspace.gbFile, 'utf8')).toBe(edited);
    expect(await viewerBases(reopened, reopenedDocument.documentId)).toBe(
      'N' + sequence.sequence.slice(1)
    );
    expect(errors).toEqual([]);
  }
);

test('native compound assembly acceptance preserves exact earlier recipes and never accepts a product with an invalid parent', async ({
  page,
  workspace,
  relaunchElectron,
}) => {
  const errors: string[] = [];
  const observe = (window: Page) => {
    window.on('pageerror', (error) => errors.push(error.message));
    window.on('console', (message) => {
      if (message.type() === 'error' && /scientific|assembly/i.test(message.text()))
        errors.push(message.text());
    });
  };
  observe(page);
  const row = await page.evaluate(async (root) => {
    const rows = await window.electronAPI.db.select<{ id: number; repo_uuid: string | null }>(
      'SELECT id, repo_uuid FROM workspaces WHERE path = ?',
      [root]
    );
    return rows[0];
  }, workspace.dir);
  const identity = parseWorkspaceIdentity(workspaceScopeKey(row.repo_uuid, row.id));
  const molecule = parseGenBankFull(readFileSync(workspace.gbFile, 'utf8'));
  const source = {
    formatVersion: 1,
    kind: 'sequence',
    name: molecule.name,
    molecule: 'DNA',
    bases: molecule.sequence,
    topology: molecule.circular ? 'circular' : 'linear',
    annotations: JSON.parse(JSON.stringify(molecule.annotations)),
    fields: {},
  };
  const primer = {
    formatVersion: 1,
    kind: 'primer',
    name: 'Shared source primer',
    molecule: 'DNA',
    bases: molecule.sequence.slice(100, 120),
    modifications: [],
    fields: {},
  };
  const entries = [
    { resourceId: 'source', path: 'science/source.json', document: source },
    { resourceId: 'primer', path: 'science/primer.json', document: primer },
    {
      resourceId: 'product',
      path: 'science/product.json',
      document: { ...source, name: 'Product' },
    },
  ];
  const id = (value: string) => {
    const result = parseResourceId(value);
    if (!result.ok) throw new Error(value);
    return result.value;
  };
  const path = (value: string) => {
    const result = parseWorkspacePath(value);
    if (!result.ok) throw new Error(value);
    return result.value;
  };
  const revision = (value: string) => {
    const result = parseResourceRevisionId(value);
    if (!result.ok) throw new Error(value);
    return result.value;
  };
  const assembly = {
    resourceId: id('assembly-1'),
    path: path('science/history/1.json'),
    constructId: id('construct'),
    parent: null,
    sources: [{ kind: 'submitted' as const, resourceId: id('source') }],
    primers: [{ kind: 'submitted' as const, resourceId: id('primer') }],
    product: { kind: 'submitted' as const, resourceId: id('product') },
    recipe: { method: 'native boundary fixture', inputs: { retained: true } },
  };
  const request: ScientificWorkspaceSubmission = {
    operationId: 'native-assembly-1',
    expectedHead: null,
    source: { kind: 'accepted-assembly', entries, assembly },
  };
  expect(await submit(page, workspace.dir, identity, request)).toMatchObject({
    receipt: { outcome: 'changed' },
    delivery: { kind: 'complete' },
  });
  const initial = await list(page, workspace.dir, identity);
  const parent = initial.entries.find((entry) => entry.resourceId === 'assembly-1')!;
  const oldPrimer = initial.entries.find((entry) => entry.resourceId === 'primer')!;
  const oldProduct = initial.entries.find((entry) => entry.resourceId === 'product')!;
  expect(parent.document).toMatchObject({
    primers: [{ resourceId: 'primer', revisionId: oldPrimer.revisionId }],
    product: { resourceId: 'product', revisionId: oldProduct.revisionId },
    recipe: assembly.recipe,
  });
  const oldProductText = readFileSync(join(workspace.dir, oldProduct.path), 'utf8');
  const changed = [
    ...entries.map((entry) =>
      entry.resourceId === 'primer'
        ? { ...entry, document: { ...primer, name: 'Revised shared primer' } }
        : entry.resourceId === 'product'
          ? { ...entry, document: { ...source, name: 'Revised product' } }
          : entry
    ),
    { resourceId: parent.resourceId, path: parent.path, document: parent.document },
  ];
  const child = {
    ...assembly,
    resourceId: id('assembly-2'),
    path: path('science/history/2.json'),
    parent: { resourceId: id(parent.resourceId), revisionId: revision(parent.revisionId) },
  };
  expect(
    await submit(page, workspace.dir, identity, {
      operationId: 'native-assembly-bad',
      expectedHead: initial.head,
      source: {
        kind: 'accepted-assembly',
        entries: changed,
        assembly: { ...child, constructId: id('another-construct') },
      },
    })
  ).toMatchObject({ receipt: { outcome: 'rejected' }, delivery: null });
  expect((await list(page, workspace.dir, identity)).head).toBe(initial.head);
  expect(readFileSync(join(workspace.dir, oldProduct.path), 'utf8')).toBe(oldProductText);
  expect(
    await submit(page, workspace.dir, identity, {
      operationId: 'native-assembly-2',
      expectedHead: initial.head,
      source: { kind: 'accepted-assembly', entries: changed, assembly: child },
    })
  ).toMatchObject({ receipt: { outcome: 'changed' }, delivery: { kind: 'complete' } });
  const current = await list(page, workspace.dir, identity);
  expect(await submit(page, workspace.dir, identity, request)).toMatchObject({
    replayed: true,
    currentHead: current.head,
    receipt: { outcome: 'changed' },
  });
  expect(
    current.entries.find((entry) => entry.resourceId === 'assembly-2')?.document
  ).toMatchObject({
    primers: [
      {
        resourceId: 'primer',
        revisionId: current.entries.find((entry) => entry.resourceId === 'primer')!.revisionId,
      },
    ],
  });
  const reopened = await relaunchElectron();
  observe(reopened);
  expect((await list(reopened, workspace.dir, identity)).head).toBe(current.head);
  for (const entry of [parent, oldPrimer, oldProduct]) {
    const historical = await reopened.evaluate(
      (input) => window.electronAPI.scientificObjects.read(input),
      {
        workspaceRoot: workspace.dir,
        request: {
          workspace: identity,
          resourceId: entry.resourceId,
          revisionId: entry.revisionId,
        },
      }
    );
    expect(historical?.document).toEqual(entry.document);
  }
  expect(errors).toEqual([]);
});
