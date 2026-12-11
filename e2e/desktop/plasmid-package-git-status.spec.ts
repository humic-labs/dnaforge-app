import { test, expect } from './scenario-fixtures';

const WORKSPACE_ROOT = '/mock/test/plasmid-package-git-status';
const PACKAGE_NAME = 'pMyConstruct';

test.describe('plasmid package Git status', () => {
  test('an unrelated nested change does not dirty the package row', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.evaluate(() => {
      const mockUtils = window.__mockUtils;
      if (!mockUtils) throw new Error('Browser mock utilities are unavailable');
      mockUtils.setMockGitStatusPorcelain(' M other/file.gb\n');
      mockUtils.setFileTree('/mock/test/plasmid-package-git-status', [
        { name: 'pMyConstruct', isDirectory: true },
        { name: 'other', isDirectory: true },
      ]);
      mockUtils.setFileTree('/mock/test/plasmid-package-git-status/pMyConstruct', [
        {
          name: 'pMyConstruct.gb',
          isDirectory: false,
          content:
            'LOCUS       pMyConstruct             4 bp    DNA     circular\nORIGIN\n        1 acgt\n//\n',
        },
        { name: '.forge', isDirectory: true },
      ]);
      mockUtils.setFileTree('/mock/test/plasmid-package-git-status/pMyConstruct/.forge', [
        { name: 'plasmid.json', isDirectory: false, content: '{}' },
      ]);
      mockUtils.setFileTree('/mock/test/plasmid-package-git-status/other', [
        {
          name: 'file.gb',
          isDirectory: false,
          content:
            'LOCUS       unrelated                 4 bp    DNA     linear\nORIGIN\n        1 tgca\n//\n',
        },
      ]);
    });

    await applyScenario({
      workspace: {
        folders: [{ path: WORKSPACE_ROOT, name: 'workspace' }],
      },
    });
    await desktopPage.locator(`[data-entry-path="${WORKSPACE_ROOT}"]`).first().click();

    const packageRow = desktopPage.locator(
      `[data-testid="file-tree-item"][data-entry-path="${WORKSPACE_ROOT}/${PACKAGE_NAME}"]`
    );
    await expect(packageRow).toBeVisible();
    await expect(packageRow).not.toHaveAttribute('data-git-status');
  });
});
