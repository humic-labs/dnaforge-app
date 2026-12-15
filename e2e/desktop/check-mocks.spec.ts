import { test, expect } from './base-fixtures';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

test('check __mockUtils availability', async ({ desktopPage }) => {
  const info = await desktopPage.evaluate(() => {
    const mu = (window as unknown as DesktopTestWindow).__mockUtils;
    return {
      exists: !!mu,
      type: typeof mu,
      keys: mu ? Object.keys(mu) : [],
      hasSetMockFileContent: mu ? typeof mu.setMockFileContent : 'N/A',
      hasSetFileTree: mu ? typeof mu.setFileTree : 'N/A',
      hasClearFileTree: mu ? typeof mu.clearFileTree : 'N/A',
    };
  });
  console.log('__mockUtils info:', JSON.stringify(info, null, 2));
  expect(info.exists).toBe(true);
  expect(info.hasSetMockFileContent).toBe('function');
  expect(info.hasSetFileTree).toBe('function');
  expect(info.hasClearFileTree).toBe('function');
});
