import type { ElectronApplication } from '@playwright/test';

export function clickApplicationMenuItem(
  app: ElectronApplication,
  label: string,
  timing: 'immediate' | 'deferred' = 'immediate'
) {
  return app.evaluate(
    ({ Menu }, { label, timing }) => {
      const menu = Menu.getApplicationMenu();
      if (!menu) throw new Error('No application menu set');
      const pending = [...menu.items];
      while (pending.length) {
        const item = pending.shift()!;
        if (item.label === label) {
          if (timing === 'deferred') setTimeout(() => item.click(), 0);
          else item.click();
          return;
        }
        if (item.submenu) pending.push(...item.submenu.items);
      }
      throw new Error(`Menu item not found: ${label}`);
    },
    { label, timing }
  );
}

export function openImportFilesMenu(app: ElectronApplication) {
  return clickApplicationMenuItem(app, 'Import Files...', 'deferred');
}
