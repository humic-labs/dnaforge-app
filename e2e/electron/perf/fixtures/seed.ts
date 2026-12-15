import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { Page } from '@playwright/test';

const FIXTURES_DIR = path.join(__dirname);

async function readFixture(filename: string): Promise<unknown> {
  const full = path.join(FIXTURES_DIR, filename);
  const raw = await fs.readFile(full, 'utf-8');
  return JSON.parse(raw);
}

export async function seedFixture(page: Page, fixtureFile: string): Promise<string> {
  const content = await readFixture(fixtureFile);

  const pageId = await page.evaluate(async (content: unknown) => {
    const store = (
      window as unknown as {
        __test: {
          getPageStore: () => {
            initialize: () => Promise<void>;
            createPage: (title?: string) => Promise<string>;
            savePage: (id: string, content: unknown) => Promise<void>;
          };
        };
      }
    ).__test.getPageStore();
    await store.initialize();
    const id = await store.createPage(`perf-fixture-${Date.now()}`);
    await store.savePage(id, content);
    return id;
  }, content);

  return pageId;
}

export async function openPageTab(
  page: Page,
  pageId: string,
  label = 'perf-fixture'
): Promise<void> {
  await page.evaluate(
    async ({ pageId, label }) => {
      const canvas = (
        window as unknown as {
          __test: {
            getCanvasStore: () => {
              openWithSmartPlacement: (type: string, entityId: string, label: string) => string;
            };
          };
        }
      ).__test.getCanvasStore();
      canvas.openWithSmartPlacement('page', pageId, label);
    },
    { pageId, label }
  );

  await page.locator('.ProseMirror').first().waitFor({ state: 'visible', timeout: 10_000 });
}
