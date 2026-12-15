import type { Page } from '@playwright/test';

export async function mountedScenarioFolder(
  page: Page,
  name: string
): Promise<{ name: string; path: string }> {
  return page.evaluate((expectedName) => {
    const matches = window.__workspaceStore
      .getState()
      .folders.filter((folder) => folder.name === expectedName);
    if (matches.length !== 1) {
      throw new Error(`Expected one ${expectedName} project, found ${matches.length}.`);
    }
    return { name: matches[0].name, path: matches[0].path };
  }, name);
}
