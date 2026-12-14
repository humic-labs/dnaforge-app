// @electron-lane linux
import { expect, test } from './electron-fixtures';

test('Settings shows the seven platform keyboard shortcuts and customization state', async ({
  page,
}) => {
  await page.getByTestId('settings-button').click();
  await page.getByTestId('settings-nav-shortcuts').click();
  const section = page.getByTestId('settings-section-shortcuts');
  await expect(section).toBeVisible();
  await expect(section).not.toContainText('Not yet customizable.');

  const rows =
    process.platform === 'darwin'
      ? ([
          ['shortcut-row-app.ai-chat', '⌘/'],
          ['shortcut-row-app.settings', '⌘,'],
          ['shortcut-row-app.explorer', '⌘⇧E'],
          ['shortcut-row-app.search', '⌘⇧F'],
          ['shortcut-row-app.toggle-sidebar', '⌘⇧B'],
          ['shortcut-row-app.dark-mode', '⌘⇧D'],
          ['shortcut-row-files.save', '⌘S'],
        ] as const)
      : ([
          ['shortcut-row-app.ai-chat', 'Ctrl+/'],
          ['shortcut-row-app.settings', 'Ctrl+,'],
          ['shortcut-row-app.explorer', 'Ctrl+Shift+E'],
          ['shortcut-row-app.search', 'Ctrl+Shift+F'],
          ['shortcut-row-app.toggle-sidebar', 'Ctrl+Shift+B'],
          ['shortcut-row-app.dark-mode', 'Ctrl+Shift+D'],
          ['shortcut-row-files.save', 'Ctrl+S'],
        ] as const);
  for (const [testId, chord] of rows) {
    await expect(section.getByTestId(testId)).toContainText(chord);
  }
});
