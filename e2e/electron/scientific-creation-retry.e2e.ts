// @electron-lane linux
import { waitForScientificSequenceIdentity } from './helpers/scientific-sequence-identity';
import { readLimsEntityProjectionById } from './helpers/lims-audit-oracle';
import { chmodSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { scientificIdentityPath } from '../../packages/core/scientific-objects/src/workspace';
import { parseWorkspaceIdentity } from '../../packages/core/domain-services/src/scientific-documents';
import { workspaceScopeKey } from '../../apps/desktop/src/shared/workspace-scoped-identity';
import { expect } from './electron-fixtures';
import { standaloneGenBankTest as test } from './fixtures/standalone-genbank';
import { openRootAddPicker } from './helpers/explorer-add-picker';
import { userMessage } from '../../packages/core/user-messages/src';

for (const kind of ['strain', 'primer'] as const) {
  test(`ordinary ${kind} creation retries real blocked delivery without allocating another accepted identity`, async ({
    page,
    electronApp,
    workspace,
  }) => {
    const errors: string[] = [];
    page.on('pageerror', (error) => errors.push(error.message));
    page.on('console', (message) => {
      if (
        message.type() === 'error' &&
        /scientific|primer|strain|reconcile/iu.test(message.text()) &&
        !/EACCES|permission denied/iu.test(message.text())
      )
        errors.push(message.text());
    });
    const row = await waitForScientificSequenceIdentity(page, workspace.dir, workspace.gbFile);
    const identity = parseWorkspaceIdentity(workspaceScopeKey(row.repo_uuid, row.id));
    const source = readFileSync(workspace.gbFile, 'utf8');
    const enrolled = await page.evaluate(
      (input) => window.electronAPI.scientificObjects.submit(input),
      {
        workspaceRoot: workspace.dir,
        request: {
          workspace: identity,
          operationId: `enroll-${kind}-creation-retry`,
          expectedHead: null,
          source: {
            kind: 'documents' as const,
            entries: [
              {
                resourceId: row.documentId,
                path: basename(workspace.gbFile),
                representation: { format: 'genbank-v1', text: source },
              },
            ],
          },
        },
      }
    );
    expect(enrolled.delivery).toMatchObject({ kind: 'complete' });
    const blockedDir = join(workspace.dir, 'blocked-publication');
    mkdirSync(blockedDir);
    chmodSync(blockedDir, 0o555);
    try {
      const name = kind === 'strain' ? 'BY4741 retry background' : 'RNA retry screening oligo';
      const genotype = 'MATa his3Δ1 leu2Δ0 met15Δ0 ura3Δ0';
      const notation = '/5Phos/rArCrGrUrArCrGrUrArCrGrU/3SpC3/';
      const category = kind === 'strain' ? 'Strains' : 'RNA oligos';
      const picker = await openRootAddPicker(page, workspace.dir);
      await picker.getByRole('menuitem', { name: category, exact: true }).click();
      const create = page
        .getByRole('menu', { name: `${category} actions` })
        .getByRole('menuitem', { name: 'Create', exact: true });
      await create.focus();
      await create.press('Enter');
      const form = page.getByTestId(
        kind === 'strain' ? 'strain-creation-form' : 'primer-creation-tab'
      );
      await form.getByTestId(`${kind}-name-input`).fill(name);
      if (kind === 'strain') {
        await form.getByTestId('strain-field-genotypeCanonical').fill(genotype);
      } else {
        await form.getByTestId('primer-sequence-input').fill(notation);
      }
      await form
        .getByTestId(`${kind}-save-location-picker`)
        .locator('[data-testid="file-tree-item"][data-entry-name="blocked-publication"]')
        .click();
      const save = form.getByRole('button', {
        name: kind === 'strain' ? 'Create strain' : 'Save Primer',
        exact: true,
      });
      await save.click();
      await expect(form.getByTestId(`${kind}-form-error`)).toHaveText(
        userMessage(
          kind === 'strain' ? 'failure.could-not-create-the-strain' : 'document.saveRefreshPending'
        ),
        {
          timeout: 20_000,
        }
      );
      await expect(form).toBeVisible();
      await expect(form.getByTestId(`${kind}-name-input`)).toHaveValue(name);
      if (kind === 'strain') {
        await expect(form.getByTestId('strain-field-genotypeCanonical')).toHaveValue(genotype);
      } else {
        await expect(form.getByTestId('primer-sequence-input')).toHaveAttribute(
          'data-oligo-notation',
          notation
        );
      }
      const pending = await page.evaluate(
        (input) => window.electronAPI.scientificObjects.list(input),
        { workspaceRoot: workspace.dir, request: { workspace: identity } }
      );
      const candidates = pending.entries.filter((entry) => entry.document.kind === kind);
      expect(candidates).toHaveLength(1);
      const accepted = candidates[0];
      expect(pending.head).not.toBe(enrolled.currentHead);
      expect(accepted.path).toMatch(/^blocked-publication\//u);
      const artifactPath = join(workspace.dir, accepted.path);
      expect(existsSync(artifactPath)).toBe(false);
      const exact = await page.evaluate(
        (input) => window.electronAPI.scientificObjects.read(input),
        {
          workspaceRoot: workspace.dir,
          request: {
            workspace: identity,
            resourceId: accepted.resourceId,
            revisionId: accepted.revisionId,
          },
        }
      );
      expect(exact?.representation?.text).toBeTruthy();
      chmodSync(blockedDir, 0o755);
      await save.click();
      await expect(form).toHaveCount(0, { timeout: 20_000 });
      const completed = await page.evaluate(
        (input) => window.electronAPI.scientificObjects.list(input),
        { workspaceRoot: workspace.dir, request: { workspace: identity } }
      );
      expect(completed.head).toBe(pending.head);
      expect(completed.entries.filter((entry) => entry.document.kind === kind)).toEqual(candidates);
      expect(readFileSync(artifactPath, 'utf8')).toBe(exact?.representation?.text);
      const registry = await readLimsEntityProjectionById(electronApp, accepted.resourceId);
      expect(registry).toHaveLength(1);
      expect(registry[0]).toMatchObject({ id: accepted.resourceId, name });
      if (kind === 'strain') {
        expect(JSON.parse(registry[0].fields)).toMatchObject({ genotypeCanonical: genotype });
      } else {
        expect(JSON.parse(readFileSync(artifactPath, 'utf8'))).toMatchObject({
          id: accepted.resourceId,
          artifactRevision: 1,
          oligo: { orderType: 'rna', notation },
        });
      }
      expect(workspace.git(`log -1 --format=%s -- ${scientificIdentityPath}`)).toBe(
        `Add ${kind} ${name}`
      );
      expect(workspace.git('status --porcelain')).toBe('');
      expect(readFileSync(workspace.gbFile, 'utf8')).toBe(source);
      expect(errors).toEqual([]);
    } finally {
      chmodSync(blockedDir, 0o755);
    }
  });
}
