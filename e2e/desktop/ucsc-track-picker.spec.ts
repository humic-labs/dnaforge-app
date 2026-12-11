import { expect, test } from './base-fixtures';

test.describe('UCSC track picker @scenario', () => {
  test('@evidence publishes the one-click full-GRCh38 UCSC workflow in DevPanel', async ({
    desktopPage,
  }) => {
    await desktopPage.getByRole('button', { name: /Dev Scenarios/ }).click();
    const preset = desktopPage.getByRole('button', { name: /GRCh38 \+ Add data/ });
    await expect(preset).toBeVisible();
    await expect(preset).toContainText('FULL GRCh38 assembly');
    await expect(preset).toContainText('local BAM/CRAM/BigWig attachment');
    await expect(preset).toContainText('direct BigWig URLs');
    await expect(preset).toContainText('public CpG/search results');
    await expect(preset).toContainText('Click Add data in the left gutter');
  });
});
