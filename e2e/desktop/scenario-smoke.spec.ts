import { test, expect } from './scenario-fixtures';
import { createWorkbenchScenario } from './junction-workbench/fixtures';

test.describe('Scenario Fixtures @scenario', () => {
  test('scenario setup propagates an asynchronous application failure', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.waitForFunction(
      () => typeof window.__scenarios?.applyScenarioDev === 'function'
    );
    await desktopPage.evaluate(() => {
      window.__scenarios!.applyScenarioDev = async () => {
        throw new Error('Expected scenario application failure');
      };
    });
    await expect(applyScenario({})).rejects.toThrow('Expected scenario application failure');
  });

  test('scenario setup refuses a document reload rather than accepting restored state', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.waitForFunction(
      () => typeof window.__scenarios?.applyScenarioDev === 'function'
    );
    await desktopPage.evaluate(() => {
      window.__scenarios!.applyScenarioDev = () =>
        new Promise<void>(() => {
          window.location.reload();
        });
    });
    await expect(applyScenario({})).rejects.toThrow();
    await desktopPage.waitForFunction(
      () => sessionStorage.getItem('dnaforge:e2e-document-boot-count') === '2'
    );
  });

  test('applyScenario hydrates canvas store with tabs', async ({ desktopPage, applyScenario }) => {
    await applyScenario({
      sidecar: {
        capabilities: [
          {
            id: 'alignment',
            label: 'Alignment',
            status: 'ready',
            source: 'mock',
            tier: 'base',
            auto_install: true,
            components: [],
          },
        ],
      },
      canvas: {
        tabs: [{ type: 'sequence', entityId: '/mock/test/workspace/plasmid.gb', label: 'pUC19' }],
      },
      workspace: {
        folders: [{ path: '/mock/test/workspace', name: 'workspace' }],
        selectedPath: '/mock/test/workspace',
      },
    });

    const tabs = desktopPage.locator('[role="tab"][data-tab-id]');
    await expect(tabs).toHaveCount(1, { timeout: 5000 });

    const tabLabel = desktopPage.locator('[data-tab-label="pUC19"]');
    await expect(tabLabel).toBeVisible({ timeout: 5000 });
  });

  test('applyScenario resets state between tests', async ({ desktopPage, applyScenario }) => {
    await applyScenario({
      canvas: {
        tabs: [
          { type: 'sequence', entityId: 'a.gb', label: 'File A' },
          { type: 'sequence', entityId: 'b.gb', label: 'File B' },
        ],
      },
    });

    const tabs1 = await desktopPage.locator('[role="tab"][data-tab-id]').count();
    expect(tabs1).toBe(2);

    await applyScenario({
      canvas: {
        tabs: [],
      },
    });

    const tabs2 = await desktopPage.locator('[role="tab"][data-tab-id]').count();
    expect(tabs2).toBe(0);
  });

  test('applyScenario retains one pending completion through Chromium collection', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.waitForFunction(
      () => typeof window.__scenarios?.applyScenarioDev === 'function'
    );
    await desktopPage.evaluate(() => {
      const host = window as Window & {
        __scenarioCompletion?: WeakRef<Promise<void> & { release?: () => void }>;
        __scenarioCalls?: number;
      };
      const apply = window.__scenarios!.applyScenarioDev;
      host.__scenarioCalls = 0;
      window.__scenarios!.applyScenarioDev = (scenario) => {
        host.__scenarioCalls! += 1;
        const pending: Promise<void> & { release?: () => void } = new Promise((resolve, reject) => {
          Promise.resolve(apply(scenario)).then(() => {
            pending.release = resolve;
            host.__scenarioCompletion = new WeakRef(pending);
          }, reject);
        });
        return pending;
      };
    });
    const session = await desktopPage.context().newCDPSession(desktopPage);
    await session.send('Runtime.enable');
    let contextsCleared = 0;
    session.on('Runtime.executionContextsCleared', () => {
      contextsCleared += 1;
    });
    const completion = applyScenario(createWorkbenchScenario({ drafted: false })).then(
      () => null,
      (error: unknown) => error
    );
    try {
      await desktopPage.waitForFunction(() =>
        Boolean((window as Window & { __scenarioCompletion?: unknown }).__scenarioCompletion)
      );
      await session.send('HeapProfiler.collectGarbage');
      const released = await desktopPage.evaluate(() => {
        const pending = (
          window as Window & {
            __scenarioCompletion?: WeakRef<Promise<void> & { release?: () => void }>;
          }
        ).__scenarioCompletion?.deref();
        if (!pending?.release) return false;
        pending.release();
        return true;
      });
      expect(released, 'fixture must retain its already-started scenario completion').toBe(true);
      expect(await completion).toBeNull();
      expect(contextsCleared).toBe(0);
      expect(
        await desktopPage.evaluate(
          () => (window as Window & { __scenarioCalls?: number }).__scenarioCalls
        )
      ).toBe(1);
      expect(
        await desktopPage.evaluate(() =>
          Number(sessionStorage.getItem('dnaforge:e2e-document-boot-count'))
        )
      ).toBe(1);
      await expect(
        desktopPage.locator('[data-tab-label="Junction Workbench Design"]')
      ).toBeVisible();
    } finally {
      await session.detach();
    }
  });

  test('applyScenario propagates its original operation failure without replay', async ({
    desktopPage,
    applyScenario,
  }) => {
    await desktopPage.waitForFunction(
      () => typeof window.__scenarios?.applyScenarioDev === 'function'
    );
    await desktopPage.evaluate(() => {
      const host = window as Window & { __scenarioCalls?: number };
      host.__scenarioCalls = 0;
      window.__scenarios!.applyScenarioDev = async () => {
        host.__scenarioCalls! += 1;
        throw new Error('scenario owning operation failed');
      };
    });
    await expect(applyScenario({ canvas: { tabs: [] } })).rejects.toThrow(
      'scenario owning operation failed'
    );
    expect(
      await desktopPage.evaluate(
        () => (window as Window & { __scenarioCalls?: number }).__scenarioCalls
      )
    ).toBe(1);
  });

  test('applyScenario sets workspace folders', async ({ desktopPage, applyScenario }) => {
    await applyScenario({
      workspace: {
        folders: [{ path: '/mock/test/workspace', name: 'My Project' }],
      },
    });

    const workspaceHeader = desktopPage
      .getByRole('tree', { name: 'Project files' })
      .getByRole('treeitem', { name: 'My Project', exact: true });
    await expect(workspaceHeader).toBeVisible({ timeout: 5000 });
  });

  test('loadRealFile injects wp-assets content into mock FS', async ({
    desktopPage,
    applyScenario,
    loadRealFile,
  }) => {
    const fs = await import('fs/promises');
    const path = await import('path');
    const wpAssetsDir = path.resolve(__dirname, '../../../wp-assets');
    try {
      await fs.access(wpAssetsDir);
    } catch {
      test.skip();
      return;
    }

    const maxFixtureBytes = 1024 * 1024;
    const entries = await fs.readdir(wpAssetsDir, { recursive: true });
    const gbCandidates = entries
      .filter(
        (entry): entry is string =>
          typeof entry === 'string' && entry.endsWith('.gb') && !entry.includes('node_modules')
      )
      .sort();

    let gbFile: string | undefined;
    for (const candidate of gbCandidates) {
      const fixture = await fs.stat(path.join(wpAssetsDir, candidate));
      if (fixture.isFile() && fixture.size <= maxFixtureBytes) {
        gbFile = candidate;
        break;
      }
    }

    if (!gbFile) {
      test.skip();
      return;
    }

    const mockPath = await loadRealFile(gbFile as string);

    const hasContent = await desktopPage.evaluate((p) => {
      return !!window.__mockUtils?.getMockFileContent(p);
    }, mockPath);
    expect(hasContent).toBe(true);

    await applyScenario({
      canvas: {
        tabs: [{ type: 'sequence', entityId: mockPath, label: 'Real File' }],
      },
    });

    const tab = desktopPage.locator('[data-tab-label="Real File"]');
    await expect(tab).toBeVisible({ timeout: 5000 });
  });
});
