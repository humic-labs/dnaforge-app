// @electron-lane linux
import { reconcileWorkspaceAndWait } from './helpers/reconcile-workspace';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { basename, join } from 'node:path';
import { deleteLimsEntityProjection } from './helpers/lims-audit-oracle';
import { openRootAddPicker } from './helpers/explorer-add-picker';
import { expect, test } from './electron-fixtures';
import { standaloneGenBankTest } from './fixtures/standalone-genbank';

test.describe('schema-backed strain creation from Add', () => {
  standaloneGenBankTest(
    'writes authority, opens Registry detail, and rebuilds the deleted projection',
    async ({ electronApp, page, workspace }) => {
      test.setTimeout(90_000);
      const name = 'DH5alpha E2E';
      const genotype = 'recA1 endA1';
      const relevantErrors: string[] = [];
      page.on('pageerror', (error) => relevantErrors.push(`pageerror:${error.message}`));
      page.on('console', (message) => {
        if (
          message.type() === 'error' &&
          /strain|entity artifact|registry|projection/i.test(message.text())
        ) {
          relevantErrors.push(`console:${message.text()}`);
        }
      });

      const picker = await openRootAddPicker(page, workspace.dir);
      await picker.getByRole('menuitem', { name: 'Strains' }).click();
      await page
        .getByRole('menu', { name: 'Strains actions' })
        .getByRole('menuitem', { name: 'Create' })
        .click();

      const dialog = page.getByRole('dialog', { name: 'Create strain' });
      await dialog.getByRole('button', { name: basename(workspace.dir) }).click();
      await dialog.getByTestId('strain-name-input').fill(name);
      await dialog.getByTestId('strain-field-genotypeCanonical').fill(genotype);
      await dialog.getByRole('button', { name: 'Create strain' }).click();

      await expect(dialog).toHaveCount(0, { timeout: 20_000 });
      const preview = page.getByTestId('lims-registry-preview');
      await expect(preview).toBeVisible({ timeout: 20_000 });
      await expect(preview).toContainText(name);
      await expect(preview).toContainText(genotype);

      const artifactNames = readdirSync(workspace.dir).filter((entry) =>
        entry.endsWith('.entity.json')
      );
      expect(artifactNames).toHaveLength(1);
      const artifactPath = join(workspace.dir, artifactNames[0]);
      expect(existsSync(artifactPath)).toBe(true);
      const artifact = JSON.parse(readFileSync(artifactPath, 'utf8')) as {
        id: string;
        kind: string;
        name: string;
        fields: Record<string, unknown>;
        source: { type: string; values: Record<string, unknown> };
      };
      expect(artifact).toMatchObject({
        kind: 'strain',
        name,
        fields: {
          genotypeCanonical: genotype,
          sourceMetadata: { origin: { type: 'manual' } },
        },
        source: { type: 'manual', values: {} },
      });
      expect(
        await page.evaluate((id) => window.electronAPI.lims.queryEntities({ id }), artifact.id)
      ).toEqual([
        expect.objectContaining({
          id: artifact.id,
          kind: 'strain',
          name,
          fields: expect.objectContaining({ genotypeCanonical: genotype }),
        }),
      ]);
      expect(workspace.git(`log -1 --format=%s -- ${artifactNames[0]}`)).toBe(`Add strain ${name}`);
      expect(workspace.git('status --porcelain')).toBe('');

      expect(await deleteLimsEntityProjection(electronApp, artifact.id)).toBe(1);
      expect(
        await page.evaluate((id) => window.electronAPI.lims.queryEntities({ id }), artifact.id)
      ).toHaveLength(0);
      await reconcileWorkspaceAndWait(page, workspace.dir, 15_000);
      await expect
        .poll(
          () => page.evaluate((id) => window.electronAPI.lims.queryEntities({ id }), artifact.id),
          { timeout: 20_000 }
        )
        .toEqual([
          expect.objectContaining({
            id: artifact.id,
            kind: 'strain',
            name,
            fields: expect.objectContaining({ genotypeCanonical: genotype }),
          }),
        ]);
      expect(relevantErrors).toEqual([]);
    }
  );
});
