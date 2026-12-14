// @electron-lane linux
import { openRegistryFilterCategory } from './lims-shared';

import { expect, test } from './electron-fixtures';
import { countLimsLinks } from './helpers/lims-audit-oracle';
import { ensureOriginalProjectForRegistryFixture } from './lims-shared';

const JOINED_SEQUENCE_LINKS = 'GEM-ZPM-Suntag integrated Chr XI, Triple reporter integrated';

test.describe('unconnected relationships on the entity', () => {
  test('a saved unconnected relationship is marked on the record and is not a link until Connect', async ({
    page,
    electronApp,
  }) => {
    await ensureOriginalProjectForRegistryFixture(page);
    await page.waitForFunction(
      () => {
        const api = (
          window as unknown as {
            electronAPI?: { lims?: { registerEntity?: unknown; applyImportBatch?: unknown } };
          }
        ).electronAPI;
        return Boolean(api?.lims?.registerEntity && api?.lims?.applyImportBatch);
      },
      undefined,
      { timeout: 30000 }
    );

    const seeded = await page.evaluate(
      async ({ joined }) => {
        const lims = (
          window as unknown as {
            electronAPI: {
              lims: {
                registerEntity: (input: unknown) => Promise<{ id: string }>;
                applyImportBatch: (input: unknown) => Promise<{
                  insertedEntityIds: Array<{ recordId: string; entityId: string }>;
                }>;
              };
            };
          }
        ).electronAPI.lims;

        const reporter = await lims.registerEntity({
          kind: 'strain',
          name: 'Triple reporter integrated',
          fields: { genotypeCanonical: 'reporter' },
        });
        const hostA = await lims.registerEntity({
          kind: 'strain',
          name: 'Shared host',
          fields: { genotypeCanonical: 'host-a' },
        });
        const hostB = await lims.registerEntity({
          kind: 'strain',
          name: 'Shared host',
          fields: { genotypeCanonical: 'host-b' },
        });
        const clean = await lims.registerEntity({
          kind: 'strain',
          name: 'PCY001',
          fields: { genotypeCanonical: 'clean' },
        });

        const applied = await lims.applyImportBatch({
          sourceName: 'saved-strain-relationships',
          sourceKind: 'csv',
          records: [
            {
              id: 'pcy602',
              action: 'register_entity',
              accepted: true,
              source: {},
              entity: {
                kind: 'strain',
                name: 'PCY602',
                fields: {
                  genotypeCanonical: 'child',
                  sourceMetadata: {
                    schemaVersion: 1,
                    origin: {
                      type: 'file_import',
                      sourceName: 'PCY602.txt',
                      sourceKind: 'csv',
                    },
                    values: {},
                    entries: [
                      { label: 'Sequence link(s)', value: joined, position: 0 },
                      { label: 'Ancestor strain', value: 'PCY552', position: 1 },
                    ],
                  },
                },
              },
              unresolvedLinks: [
                {
                  label: joined,
                  kind: 'strain',
                  type: 'associated_with',
                  severity: 'provisional_stub',
                  reason: 'No object has the exact name from the saved relationship field.',
                },
                {
                  label: 'PCY552',
                  kind: 'strain',
                  type: 'derives_from',
                  severity: 'provisional_stub',
                  reason: 'No object has the exact name from the saved relationship field.',
                },
              ],
            },
            {
              id: 'pcy700',
              action: 'register_entity',
              accepted: true,
              source: {},
              entity: {
                kind: 'strain',
                name: 'PCY700',
                fields: {
                  genotypeCanonical: 'child-of-shared-host',
                  sourceMetadata: {
                    schemaVersion: 1,
                    origin: {
                      type: 'file_import',
                      sourceName: 'PCY700.txt',
                      sourceKind: 'csv',
                    },
                    values: {},
                    entries: [{ label: 'Host Strain', value: 'Shared host', position: 0 }],
                  },
                },
              },
              unresolvedLinks: [
                {
                  label: 'Shared host',
                  kind: 'strain',
                  type: 'derives_from',
                  severity: 'provisional_stub',
                  reason: 'More than one record has this name.',
                },
              ],
            },
          ],
        });

        const idFor = (recordId: string) => {
          const found = applied.insertedEntityIds.find((row) => row.recordId === recordId);
          if (!found) throw new Error(`missing inserted entity for ${recordId}`);
          return found.entityId;
        };
        return {
          reporterId: reporter.id,
          hostAId: hostA.id,
          hostBId: hostB.id,
          cleanId: clean.id,
          pcy602Id: idFor('pcy602'),
          pcy700Id: idFor('pcy700'),
        };
      },
      { joined: JOINED_SEQUENCE_LINKS }
    );

    await page.reload();
    await expect(page.getByTestId('lims-attention')).toHaveText('2', { timeout: 30000 });
    await expect(page.getByTestId('lims-button')).toHaveAttribute(
      'aria-label',
      'LIMS, 2 entities need a link'
    );
    await expect(page.getByTestId('pending-refs-panel')).toHaveCount(0);

    await page.getByTestId('lims-button').click();
    await expect(page.getByTestId('lims-panel')).toBeVisible();
    await expect(page.getByTestId('pending-refs-panel')).toHaveCount(0);
    await expect(page.getByTestId(`lims-registry-compact-failed-${seeded.pcy602Id}`)).toBeVisible();
    await expect(page.getByTestId(`lims-registry-compact-failed-${seeded.pcy700Id}`)).toBeVisible();
    await expect(page.getByTestId(`lims-registry-compact-failed-${seeded.cleanId}`)).toHaveCount(0);
    await expect(page.getByTestId(`lims-registry-compact-failed-${seeded.reporterId}`)).toHaveCount(
      0
    );

    const filters = await openRegistryFilterCategory(page, 'More');
    const unresolved = filters.getByRole('checkbox', {
      name: /Only records with unresolved links/,
    });
    await unresolved.check();
    await expect(unresolved).toBeChecked();
    await filters.getByRole('button', { name: 'Done', exact: true }).click();
    await expect(page.locator('[data-testid^="lims-registry-compact-row-"]')).toHaveCount(2);
    await expect(page.getByTestId(`lims-registry-compact-row-${seeded.pcy602Id}`)).toBeVisible();
    await expect(page.getByTestId(`lims-registry-compact-row-${seeded.pcy700Id}`)).toBeVisible();
    await expect(page.getByTestId(`lims-registry-compact-row-${seeded.cleanId}`)).toHaveCount(0);

    await page.getByTestId(`lims-registry-compact-row-${seeded.pcy602Id}`).click();
    const preview = page.getByTestId('lims-registry-preview');
    await expect(preview).toBeVisible();
    await expect(preview).toContainText('PCY602');
    await expect(page.getByTestId('lims-registry-source-field-failed-0')).toBeVisible();
    await expect(page.getByTestId('lims-registry-source-field-failed-1')).toBeVisible();
    await expect(preview.getByText('Sequence link(s)')).toBeVisible();
    await expect(preview.getByText(JOINED_SEQUENCE_LINKS)).toBeVisible();
    await expect(preview.getByText('Ancestor strain')).toBeVisible();

    const unconnected = preview.getByTestId('lims-registry-unconnected-link');
    await expect(unconnected).toHaveCount(3);
    await expect(unconnected.filter({ hasText: JOINED_SEQUENCE_LINKS })).toHaveCount(0);
    const missingSuntag = unconnected.filter({
      hasText: 'GEM-ZPM-Suntag integrated Chr XI',
    });
    const draftReporter = unconnected.filter({ hasText: 'Triple reporter integrated' });
    const missingAncestor = unconnected.filter({ hasText: 'PCY552' });
    await expect(missingSuntag).toContainText('associated with');
    await expect(missingSuntag).toContainText('Not in the registry yet');
    await expect(missingSuntag.getByTestId('pending-ref-confirm')).toHaveCount(0);
    await expect(draftReporter).toContainText('associated with');
    await expect(draftReporter.getByTestId('pending-ref-confirm')).toHaveText('Connect');
    await expect(missingAncestor).toContainText('derives from');
    await expect(missingAncestor).toContainText('Not in the registry yet');

    const linksBefore = await countLimsLinks(electronApp, { fromEntityId: seeded.pcy602Id });
    expect(linksBefore).toBe(0);

    await draftReporter.getByTestId('pending-ref-confirm').click();
    await expect(unconnected).toHaveCount(2);
    await expect(unconnected.filter({ hasText: 'Triple reporter integrated' })).toHaveCount(0);
    await expect(page.getByTestId('lims-attention')).toHaveText('2');

    const confirmed = await countLimsLinks(electronApp, {
      fromEntityId: seeded.pcy602Id,
      toEntityId: seeded.reporterId,
      type: 'associated_with',
    });
    expect(confirmed).toBe(1);

    await page.getByTestId(`lims-registry-row-${seeded.pcy700Id}`).click();
    await expect(preview).toContainText('PCY700');
    await expect(page.getByTestId('lims-registry-source-field-failed-0')).toBeVisible();
    const sharedHost = preview
      .getByTestId('lims-registry-unconnected-link')
      .filter({ hasText: 'Shared host' });
    await expect(sharedHost).toHaveCount(1);
    await expect(sharedHost.getByTestId('pending-ref-confirm')).toHaveCount(2);
    await expect(sharedHost).toContainText('derives from');
    const stillUnlinked = await countLimsLinks(electronApp, { fromEntityId: seeded.pcy700Id });
    expect(stillUnlinked).toBe(0);
    expect(seeded.hostAId).not.toBe(seeded.hostBId);
  });
});
