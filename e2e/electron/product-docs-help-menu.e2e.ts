// @electron-lane linux
import { test, expect } from './electron-fixtures';

test('Help → Product Documentation is on the live application menu', async ({
  electronApp,
  page,
}) => {
  test.setTimeout(120_000);
  await page.waitForFunction(
    () => !!(window as unknown as { __canvasStore?: unknown }).__canvasStore
  );
  const item = await electronApp.evaluate(({ Menu }) => {
    const menu = Menu.getApplicationMenu();
    if (!menu) throw new Error('No application menu set');
    const stack = [...menu.items];
    while (stack.length > 0) {
      const current = stack.shift();
      if (!current) break;
      if (current.id === 'dnaforge-product-documentation') {
        return {
          id: current.id,
          label: current.label,
          enabled: current.enabled,
          visible: current.visible,
        };
      }
      if (current.submenu) stack.push(...current.submenu.items);
    }
    return null;
  });
  expect(item).toEqual({
    id: 'dnaforge-product-documentation',
    label: 'Product Documentation',
    enabled: true,
    visible: true,
  });
});
