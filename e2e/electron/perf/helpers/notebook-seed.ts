import type { Page } from '@playwright/test';
import {
  buildNotebookScrollHeavyDoc,
  buildNotebookScrollWithStructureDoc,
} from '../fixtures/notebook-scroll-docs';

export async function seedNotebookDoc(
  page: Page,
  doc: unknown,
  title = `notebook-scroll-${Date.now()}`
): Promise<string> {
  return page.evaluate(
    async ({ content, title }) => {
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
      const id = await store.createPage(title);
      await store.savePage(id, content);
      return id;
    },
    { content: doc, title }
  );
}

export async function seedScrollHeavyNotebook(page: Page): Promise<string> {
  return seedNotebookDoc(page, buildNotebookScrollHeavyDoc(), 'scroll-heavy-tables');
}

export async function seedScrollStructureNotebook(page: Page): Promise<string> {
  return seedNotebookDoc(page, buildNotebookScrollWithStructureDoc(), 'scroll-heavy-structure');
}

export async function readScrollportAudit(page: Page): Promise<{
  tables: Array<{
    ox: string;
    oy: string;
    dataX: string | null;
    canY: boolean;
    canX: boolean;
  }>;
  chains: Array<{
    oy: string;
    dataY: string | null;
    canY: boolean;
  }>;
  nestedAutoYNoOverflowElements: Array<{
    tag: string;
    className: string;
    testId: string | null;
    embedType: string | null;
    oy: string;
    clientHeight: number;
    scrollHeight: number;
  }>;
  nestedAutoYNoOverflow: number;
}> {
  return page.evaluate(() => {
    const tables = [...document.querySelectorAll('[data-testid="table-grid-scroll"]')].map((el) => {
      const s = getComputedStyle(el);
      return {
        ox: s.overflowX,
        oy: s.overflowY,
        dataX: el.getAttribute('data-overflow-x'),
        canY: el.scrollHeight > el.clientHeight + 1,
        canX: el.scrollWidth > el.clientWidth + 1,
      };
    });
    const chains = [...document.querySelectorAll('[data-testid="structure-chain-table"]')].map(
      (el) => {
        const s = getComputedStyle(el);
        return {
          oy: s.overflowY,
          dataY: el.getAttribute('data-overflow-y'),
          canY: el.scrollHeight > el.clientHeight + 1,
        };
      }
    );
    const nestedAutoYNoOverflowElements = [
      ...document.querySelectorAll<HTMLElement>('[data-embed-type] *'),
    ]
      .filter((el) => {
        const oy = getComputedStyle(el).overflowY;
        if (oy !== 'auto' && oy !== 'scroll') return false;
        return el.scrollHeight <= el.clientHeight + 1;
      })
      .map((el) => ({
        tag: el.tagName.toLowerCase(),
        className: el.className,
        testId: el.getAttribute('data-testid'),
        embedType: el.closest('[data-embed-type]')?.getAttribute('data-embed-type') ?? null,
        oy: getComputedStyle(el).overflowY,
        clientHeight: el.clientHeight,
        scrollHeight: el.scrollHeight,
      }));
    return {
      tables,
      chains,
      nestedAutoYNoOverflowElements,
      nestedAutoYNoOverflow: nestedAutoYNoOverflowElements.length,
    };
  });
}
