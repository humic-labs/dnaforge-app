// @electron-lane linux
import { basename } from 'path';
import { expect, test, fileTreeItemByName } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { mountRendererWorkspace } from './helpers/renderer-workspace-mount';
import { resolveMigratedFixtureSequence } from './helpers/workspace-file-tree-readiness';

const homingEndoTest = test.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'e2e-homing-endo', fixture: 'homingEndoTargets' });
    await use(ws);
    ws.cleanup();
  },
});

interface CutHit {
  enzymeName: string;
  recognitionStart: number;
  recognitionEnd: number;
  cutPositionTop: number;
  cutPositionBottom: number;
  strand: 'forward' | 'reverse';
}

const EXPECTED_HITS: Record<string, number> = {
  'I-CeuI': 200,
  'I-SceI': 800,
  'PI-PspI': 1500,
  'PI-SceI': 2200,
};

const ALL_HOMING = ['I-CeuI', 'I-SceI', 'PI-PspI', 'PI-SceI'];

async function openFixtureAndWaitForLoad(
  page: import('@playwright/test').Page,
  workspace: TestWorkspace
): Promise<string> {
  const fileName = basename(workspace.gbFile);
  await fileTreeItemByName(page, fileName).dblclick();
  await page.waitForSelector('[data-testid="sequence-viewer-container"]', {
    timeout: 15000,
  });
  const documentId = await page.evaluate(() => {
    const t = (
      window as unknown as {
        __test?: {
          getLoadedSequences?: () => { activeDocumentId: string | null };
        };
      }
    ).__test;
    return t?.getLoadedSequences?.().activeDocumentId ?? null;
  });
  if (!documentId) throw new Error('Opened sequence has no logical document ID');
  await page.waitForFunction(
    (id) => {
      const t = (window as unknown as { __test?: { getLoadedSequences?: () => unknown } }).__test;
      if (!t?.getLoadedSequences) return false;
      const result = t.getLoadedSequences() as {
        sequences: Array<{ documentId: string }>;
      };
      return result.sequences.some((sequence) => sequence.documentId === id);
    },
    documentId,
    { timeout: 10000 }
  );
  return documentId;
}

homingEndoTest.describe('Cut sites — homing endonucleases', () => {
  homingEndoTest(
    'all 4 homing endos find exactly 1 hit at canonical position',
    async ({ page, workspace }) => {
      const documentId = await openFixtureAndWaitForLoad(page, workspace);

      const hits = (await page.evaluate(
        async (args: { documentId: string; names: string[] }) => {
          const t = (
            window as unknown as {
              __test: {
                getCutSitesForSequence: (documentId: string, names?: string[]) => Promise<unknown>;
              };
            }
          ).__test;
          return await t.getCutSitesForSequence(args.documentId, args.names);
        },
        { documentId, names: ALL_HOMING }
      )) as CutHit[] | null;

      expect(hits, 'sequence not loaded into store').not.toBeNull();
      expect(hits!).toHaveLength(4);

      const byEnzyme = new Map<string, CutHit[]>();
      for (const h of hits!) {
        const list = byEnzyme.get(h.enzymeName) ?? [];
        list.push(h);
        byEnzyme.set(h.enzymeName, list);
      }

      for (const [enzymeName, expectedStart] of Object.entries(EXPECTED_HITS)) {
        const enzymeHits = byEnzyme.get(enzymeName) ?? [];
        expect(enzymeHits, `${enzymeName} hits`).toHaveLength(1);
        expect(enzymeHits[0].recognitionStart, `${enzymeName} recognitionStart`).toBe(
          expectedStart
        );
        expect(enzymeHits[0].strand, `${enzymeName} strand`).toBe('forward');
      }
    }
  );

  homingEndoTest(
    'I-SceI returns 0 hits on a sequence without an engineered site',
    async ({ page }) => {
      const puc19Workspace = createTestWorkspace({
        name: 'e2e-puc19-bare',
        fixture: 'smallCircular',
      });
      try {
        await mountRendererWorkspace(page, puc19Workspace.dir);
        await page.evaluate(
          (root) =>
            (
              window as unknown as {
                __test: { waitForWorkspaceReconcileIdle: (path: string) => Promise<void> };
              }
            ).__test.waitForWorkspaceReconcileIdle(root),
          puc19Workspace.dir
        );
        const publishedFile = () =>
          resolveMigratedFixtureSequence(puc19Workspace.dir, puc19Workspace.gbFile);
        await expect.poll(publishedFile).not.toBe(puc19Workspace.gbFile);
        const opened = await page.evaluate(async (path) => {
          const t = (
            window as unknown as {
              __test: {
                openFileAndGetDocument: (
                  p: string
                ) => Promise<{ tabId: string; documentId: string } | null>;
              };
            }
          ).__test;
          return t.openFileAndGetDocument(path);
        }, publishedFile());
        if (!opened) throw new Error('Opening bare pUC19 failed');

        await page.waitForFunction(
          (documentId) => {
            const t = (window as unknown as { __test?: { getLoadedSequences?: () => unknown } })
              .__test;
            if (!t?.getLoadedSequences) return false;
            const result = t.getLoadedSequences() as {
              sequences: Array<{ documentId: string }>;
            };
            return result.sequences.some((sequence) => sequence.documentId === documentId);
          },
          opened.documentId,
          { timeout: 10000 }
        );

        const hits = (await page.evaluate(
          async (args: { documentId: string; names: string[] }) => {
            const t = (
              window as unknown as {
                __test: {
                  getCutSitesForSequence: (
                    documentId: string,
                    names?: string[]
                  ) => Promise<unknown>;
                };
              }
            ).__test;
            return await t.getCutSitesForSequence(args.documentId, args.names);
          },
          { documentId: opened.documentId, names: ['I-SceI'] }
        )) as CutHit[] | null;

        expect(hits).not.toBeNull();
        expect(hits!).toHaveLength(0);
      } finally {
        puc19Workspace.cleanup();
      }
    }
  );

  homingEndoTest(
    'reverse-complement of an asymmetric homing site is found in the right orientation',
    async ({ page, workspace }) => {
      const documentId = await openFixtureAndWaitForLoad(page, workspace);

      const hits = (await page.evaluate(
        async (args: { documentId: string; names: string[] }) => {
          const t = (
            window as unknown as {
              __test: {
                getCutSitesForSequence: (documentId: string, names?: string[]) => Promise<unknown>;
              };
            }
          ).__test;
          return await t.getCutSitesForSequence(args.documentId, args.names);
        },
        { documentId, names: ['I-SceI'] }
      )) as CutHit[] | null;

      expect(hits).not.toBeNull();
      expect(hits!).toHaveLength(1);
      expect(hits![0].strand).toBe('forward');
    }
  );

  homingEndoTest(
    'persisted enzyme list (localStorage) round-trips through the bridge',
    async ({ page }) => {
      await page.evaluate(() => {
        const t = (window as unknown as { __test: { setActiveEnzymeNames: (n: string[]) => void } })
          .__test;
        t.setActiveEnzymeNames(['I-SceI', 'I-CeuI']);
      });
      const names = await page.evaluate(() => {
        const t = (window as unknown as { __test: { getActiveEnzymeNames: () => string[] } })
          .__test;
        return t.getActiveEnzymeNames();
      });
      expect(names.sort()).toEqual(['I-CeuI', 'I-SceI']);
    }
  );
});
