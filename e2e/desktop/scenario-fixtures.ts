import { test as base, expect, type Page } from './base-fixtures';
import type { AppScenario } from '../../apps/desktop/src/test/scenarios/types';
import * as fs from 'fs/promises';
import * as path from 'path';
import { waitForPaintFlush } from '../helpers/wait-for-settled';

export async function applyScenarioInPage(page: Page, scenario: AppScenario): Promise<void> {
  await page.waitForFunction(
    () => typeof window.__scenarios?.applyScenarioDev === 'function',
    null,
    { timeout: 10000 }
  );
  const pending = await page.evaluateHandle((value) => {
    const operation = Promise.resolve(window.__scenarios!.applyScenarioDev(value));
    return {
      operation,
      outcome: operation.then(
        () => ({ ok: true as const }),
        (error: unknown) => ({ ok: false as const, error })
      ),
    };
  }, scenario);
  try {
    await pending.evaluate(async ({ outcome }) => {
      const result = await outcome;
      if (!result.ok) throw result.error;
    });
  } finally {
    await pending.dispose();
  }
}

type ScenarioFixtures = {
  applyScenario: (scenario: AppScenario) => Promise<void>;

  loadRealFile: (relativePath: string) => Promise<string>;
};

export const test = base.extend<ScenarioFixtures>({
  applyScenario: async ({ desktopPage }, use) => {
    const apply = async (scenario: AppScenario) => {
      await applyScenarioInPage(desktopPage, scenario);

      await waitForPaintFlush(desktopPage, 2);
    };
    await use(apply);
  },

  loadRealFile: async ({ desktopPage }, use) => {
    const load = async (relativePath: string) => {
      const wpAssetsDir = path.resolve(__dirname, '../../../wp-assets');
      const fullPath = path.join(wpAssetsDir, relativePath);

      let content: string;
      try {
        content = await fs.readFile(fullPath, 'utf-8');
      } catch (err) {
        throw new Error(
          `Failed to load wp-assets file: ${relativePath}\n` +
            `Expected at: ${fullPath}\n` +
            `Ensure wp-assets/ exists as a sibling to the waypoint repo.`
        );
      }

      const baseName = path.basename(relativePath);
      const mockPath = `/mock/test/workspace/${baseName}`;

      await desktopPage.evaluate(
        ({ p, c }) => {
          window.__mockUtils?.setMockFileContent(p, c);
        },
        { p: mockPath, c: content }
      );

      return mockPath;
    };
    await use(load);
  },
});

export { expect };
export type { AppScenario };
