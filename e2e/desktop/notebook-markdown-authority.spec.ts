import { expect, test } from './scenario-fixtures';

test('@evidence unknown canonical Markdown remains visible as a read-only notebook block', async ({
  desktopPage,
  applyScenario,
}) => {
  const rawSource = ':::scientific-extension\nexact: value\n:::\n';
  await applyScenario({
    pages: {
      pages: [
        {
          id: 'markdown-authority-page',
          title: 'Markdown authority',
          content: {
            type: 'doc',
            content: [{ type: 'rawMarkdown', attrs: { source: rawSource } }],
          },
        },
      ],
    },
    canvas: {
      tabs: [{ type: 'page', entityId: 'markdown-authority-page', label: 'Markdown authority' }],
      activeTabIndex: 0,
    },
  });

  const rawBlock = desktopPage.locator('[data-dnaforge-raw-markdown]');
  await expect(rawBlock).toBeVisible();
  await expect(rawBlock).toHaveText(rawSource.trimEnd());
  await expect(rawBlock).toHaveAttribute('contenteditable', 'false');
});
