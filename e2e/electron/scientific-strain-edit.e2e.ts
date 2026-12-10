// @electron-lane linux
import { waitForScientificSequenceIdentity } from './helpers/scientific-sequence-identity';
import { readFileSync, writeFileSync } from 'node:fs';
import type { Locator } from '@playwright/test';
import { userMessage } from '../../packages/core/user-messages/src';
import { basename, join } from 'node:path';
import { scientificIdentityPath } from '../../packages/core/scientific-objects/src/workspace';
import { parseWorkspaceIdentity } from '../../packages/core/domain-services/src/scientific-documents';
import { workspaceScopeKey } from '../../apps/desktop/src/shared/workspace-scoped-identity';
import { ENTITY_ARTIFACT_SCHEMA } from '../../apps/desktop/src/features/lims/public/entity-artifact';
import { expect } from './electron-fixtures';
import { standaloneGenBankTest as test } from './fixtures/standalone-genbank';
import { openLimsRegistry, expandLimsRegistry } from './lims-shared';

function strainField(preview: Locator, field: 'Name' | 'Canonical genotype') {
  return preview.getByRole('button', { name: `Edit ${field}`, exact: true });
}

async function editStrainField(preview: Locator, field: 'Name' | 'Canonical genotype') {
  await strainField(preview, field).click();
  return preview.getByRole('textbox', { name: field, exact: true });
}

test('ordinary Registry strain field Save preserves exact history, rejects stale drafts and retries blocked delivery with the same accepted identity', async ({
  page,
  workspace,
  relaunchElectron,
}) => {
  const errors: string[] = [];
  const observe = (window: typeof page) => {
    window.on('pageerror', (error) => errors.push(error.message));
    window.on('console', (message) => {
      if (message.type() === 'error' && /scientific|strain|reconcile/iu.test(message.text()))
        errors.push(message.text());
    });
  };
  observe(page);
  const row = await waitForScientificSequenceIdentity(page, workspace.dir, workspace.gbFile);
  const identity = parseWorkspaceIdentity(workspaceScopeKey(row.repo_uuid, row.id));
  const source = readFileSync(workspace.gbFile, 'utf8');
  const strainPath = 'planning-stock.entity.json';
  const strainId = 'by4741-m4e-planning-stock';
  const genotype = 'MATa his3Δ1 leu2Δ0 met15Δ0 ura3Δ0';
  const initialStrain = {
    schema: ENTITY_ARTIFACT_SCHEMA,
    id: strainId,
    kind: 'strain',
    name: 'BY4741 planning background',
    fields: {
      genotypeCanonical: genotype,
      unknownStockMetadata: { notes: ['retain this', { reference: 'catalog provenance' }] },
    },
    registrationStatus: 'registered',
    domainStatus: 'planned',
    source: {
      type: 'manual',
      values: { planningBasis: 'BY4741 reference genotype' },
      unknownSource: { preserve: [true, 17] },
    },
    relationships: [],
    unknownRoot: { preserve: ['future native metadata', 2] },
  };
  const initialText = `${JSON.stringify(initialStrain, null, 2)}\n`;
  const enrolled = await page.evaluate(
    (input) => window.electronAPI.scientificObjects.submit(input),
    {
      workspaceRoot: workspace.dir,
      request: {
        workspace: identity,
        operationId: 'enroll-strain-field-edit',
        expectedHead: null,
        source: {
          kind: 'documents' as const,
          entries: [
            {
              resourceId: row.documentId,
              path: basename(workspace.gbFile),
              representation: { format: 'genbank-v1', text: source },
            },
            {
              resourceId: strainId,
              path: strainPath,
              representation: { format: 'strain-entity-v1', text: initialText },
            },
          ],
        },
      },
    }
  );
  expect(enrolled.delivery).toMatchObject({ kind: 'complete' });
  await page.evaluate((input) => window.electronAPI.scientificObjects.reconcileProjections(input), {
    workspaceRoot: workspace.dir,
    request: { workspace: identity },
  });
  const before = await page.evaluate((input) => window.electronAPI.scientificObjects.read(input), {
    workspaceRoot: workspace.dir,
    request: { workspace: identity, resourceId: strainId },
  });
  if (!before) throw new Error('The prepared strain has no accepted revision.');
  const directUpdate = await page.evaluate(async (id) => {
    try {
      await window.electronAPI.lims.updateEntity({ id, name: 'Unaccepted Registry overwrite' });
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  }, strainId);
  expect(directUpdate).toContain('save its captured revision');
  const directRegister = await page.evaluate(
    async ({ id, workspaceId }) => {
      try {
        await window.electronAPI.lims.registerEntity({
          id,
          workspaceId,
          kind: 'strain',
          name: 'Unaccepted registration overwrite',
          fields: { genotypeCanonical: 'wild type' },
        });
        return null;
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    },
    { id: strainId, workspaceId: row.id }
  );
  expect(directRegister).toContain('save its captured revision');
  await openLimsRegistry(page);
  await expandLimsRegistry(page);
  await page.getByTestId(`lims-registry-row-${strainId}`).click();
  const preview = page.getByTestId('lims-registry-preview');
  const name = 'BY4741 hsp104 deletion plan';
  const nextGenotype = `${genotype} hsp104Δ`;
  await (await editStrainField(preview, 'Name')).fill(name);
  await (await editStrainField(preview, 'Canonical genotype')).fill(nextGenotype);
  const update = preview.getByTestId('sequence-metadata-save');
  await update.click();
  await expect(update).toHaveCount(0, { timeout: 20_000 });
  const after = await page.evaluate((input) => window.electronAPI.scientificObjects.read(input), {
    workspaceRoot: workspace.dir,
    request: { workspace: identity, resourceId: strainId },
  });
  expect(after?.revisionId).not.toBe(before.revisionId);
  const acceptedText = after?.representation?.text;
  if (!after || !acceptedText)
    throw new Error('The strain Save has no accepted native representation.');
  expect(JSON.parse(acceptedText)).toEqual({
    ...initialStrain,
    name,
    fields: { ...initialStrain.fields, genotypeCanonical: nextGenotype },
  });
  expect(readFileSync(join(workspace.dir, strainPath), 'utf8')).toBe(acceptedText);
  const earlier = await page.evaluate((input) => window.electronAPI.scientificObjects.read(input), {
    workspaceRoot: workspace.dir,
    request: { workspace: identity, resourceId: strainId, revisionId: before.revisionId },
  });
  expect(earlier?.representation?.text).toBe(initialText);
  expect(workspace.git(`log -1 --format=%s -- ${scientificIdentityPath}`)).toContain('strain');
  expect(workspace.git('status --porcelain')).toBe('');
  const staleGenotype = `${nextGenotype} hsp42Δ`;
  await (await editStrainField(preview, 'Canonical genotype')).fill(staleGenotype);
  const namespace = await page.evaluate(
    (input) => window.electronAPI.scientificObjects.catalog(input),
    {
      workspaceRoot: workspace.dir,
      request: { workspace: identity },
    }
  );
  const winnerGenotype = `${genotype} hsp104Δ::kanMX`;
  const winnerText = `${JSON.stringify({ ...JSON.parse(acceptedText), fields: { ...initialStrain.fields, genotypeCanonical: winnerGenotype } }, null, 2)}\n`;
  const winner = await page.evaluate(
    (input) => window.electronAPI.scientificObjects.submit(input),
    {
      workspaceRoot: workspace.dir,
      request: {
        workspace: identity,
        operationId: 'concurrent-strain-plan-correction',
        expectedHead: namespace.head,
        source: {
          kind: 'native-artifact' as const,
          expectedRevisionId: after.revisionId,
          entry: {
            resourceId: strainId,
            path: strainPath,
            representation: { format: 'strain-entity-v1' as const, text: winnerText },
          },
        },
      },
    }
  );
  expect(winner.delivery).toMatchObject({ kind: 'complete' });
  await update.click();
  await expect(preview.getByRole('alert')).toContainText(userMessage('document.saveUnconfirmed'));
  await expect(strainField(preview, 'Canonical genotype')).toHaveText(staleGenotype);
  const retained = await page.evaluate(
    (input) => window.electronAPI.scientificObjects.read(input),
    {
      workspaceRoot: workspace.dir,
      request: { workspace: identity, resourceId: strainId },
    }
  );
  expect(retained?.representation?.text).toBe(winnerText);
  expect(readFileSync(join(workspace.dir, strainPath), 'utf8')).toBe(winnerText);
  await preview.getByRole('button', { name: 'Discard changes', exact: true }).click();
  await page.evaluate((input) => window.electronAPI.scientificObjects.reconcileProjections(input), {
    workspaceRoot: workspace.dir,
    request: { workspace: identity },
  });
  writeFileSync(join(workspace.dir, strainPath), 'external unsubmitted strain draft\n');
  const reopened = await relaunchElectron();
  observe(reopened);
  await openLimsRegistry(reopened);
  await expandLimsRegistry(reopened);
  await reopened.getByTestId(`lims-registry-row-${strainId}`).click();
  const reopenedPreview = reopened.getByTestId('lims-registry-preview');
  await expect(await editStrainField(reopenedPreview, 'Name')).toHaveValue(name);
  const reopenedGenotype = await editStrainField(reopenedPreview, 'Canonical genotype');
  await expect(reopenedGenotype).toHaveValue(winnerGenotype);
  const pendingGenotype = `${winnerGenotype} hsp42Δ`;
  await reopenedGenotype.fill(pendingGenotype);
  const reopenedUpdate = reopenedPreview.getByRole('button', {
    name: 'Update entity',
    exact: true,
  });
  await reopenedUpdate.click();
  await expect(reopenedPreview.getByRole('alert')).toContainText(
    userMessage('document.saveUnconfirmed')
  );
  await expect(strainField(reopenedPreview, 'Canonical genotype')).toHaveText(pendingGenotype);
  const pending = await reopened.evaluate(
    (input) => window.electronAPI.scientificObjects.read(input),
    {
      workspaceRoot: workspace.dir,
      request: { workspace: identity, resourceId: strainId },
    }
  );
  expect(pending?.revisionId).not.toBe(retained?.revisionId);
  expect(JSON.parse(pending?.representation?.text ?? 'null')).toMatchObject({
    id: strainId,
    fields: { genotypeCanonical: pendingGenotype },
  });
  expect(readFileSync(join(workspace.dir, strainPath), 'utf8')).toBe(
    'external unsubmitted strain draft\n'
  );
  writeFileSync(join(workspace.dir, strainPath), winnerText);
  const retrySave = reopenedPreview.getByRole('button', { name: 'Retry save', exact: true });
  await retrySave.click();
  await expect
    .poll(() => readFileSync(join(workspace.dir, strainPath), 'utf8'), { timeout: 20_000 })
    .toBe(pending?.representation?.text);
  await expect(reopenedPreview.getByTestId('entity-details-panel')).toHaveAttribute(
    'data-editing',
    'false'
  );
  const retried = await reopened.evaluate(
    (input) => window.electronAPI.scientificObjects.read(input),
    {
      workspaceRoot: workspace.dir,
      request: { workspace: identity, resourceId: strainId },
    }
  );
  expect(retried?.revisionId).toBe(pending?.revisionId);
  expect(retried?.representation?.text).toBe(pending?.representation?.text);
  expect(readFileSync(join(workspace.dir, strainPath), 'utf8')).toBe(pending?.representation?.text);
  const finalNamespace = await reopened.evaluate(
    (input) => window.electronAPI.scientificObjects.catalog(input),
    {
      workspaceRoot: workspace.dir,
      request: { workspace: identity },
    }
  );
  expect(finalNamespace.entries.filter((entry) => entry.resourceId === strainId)).toHaveLength(1);
  expect(readFileSync(workspace.gbFile, 'utf8')).toBe(source);
  expect(errors).toEqual([]);
});
