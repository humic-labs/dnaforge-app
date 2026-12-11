// @electron-lane linux
import { basename } from 'path';
import { ENZYME_COLOR_PALETTE } from '@waypoint/sequence-utils';
import { expect, test, fileTreeItemByName } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';

const ENZYMES = ['BamHI', 'EcoRI', 'HindIII'];

interface ColorReport {
  scanPhase: string;
  twoD: Record<string, string | undefined>;
  webgl: Record<string, string | undefined>;
}

interface EnzymeColorSyncBridge {
  getAvailableEnzymeCount: () => number;
  activate: (names: string[]) => number;
  getReport: () => ColorReport;
}

type BridgeWindow = {
  __test?: {
    enzymeColorSync?: Record<string, EnzymeColorSyncBridge>;
    sequenceSelection?: Record<
      string,
      {
        getSelection: () =>
          | { kind: 'none' }
          | { kind: 'cursor'; position: number }
          | { kind: 'range'; start: number; end: number; wraps?: boolean };
      }
    >;
  };
};

const originCutTest = test.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const ws = createTestWorkspace({ name: 'e2e-origin-cut-site' });
    ws.editFile(
      [
        'LOCUS       originBsaI            16 bp    DNA     circular SYN 01-JAN-2026',
        'FEATURES             Location/Qualifiers',
        'ORIGIN',
        '        1 tcaaaaaaaaaaggtc',
        '//',
        '',
      ].join('\n')
    );
    ws.git('add .');
    ws.git('commit -m "Origin-spanning BsaI fixture"');
    await use(ws);
    ws.cleanup();
  },
});

test.describe('Enzyme color authority — 2D + WebGL match live', () => {
  test('both viewers resolve the same color for every active enzyme on the same sequence', async ({
    page,
    workspace,
  }) => {
    const fileName = basename(workspace.gbFile);
    await fileTreeItemByName(page, fileName).dblclick();
    await page.waitForSelector('[data-testid="sequence-viewer-container"]', { timeout: 15000 });

    await page.waitForFunction(
      () => {
        const sync = (window as unknown as BridgeWindow).__test?.enzymeColorSync;
        const bridge = sync && Object.values(sync)[0];
        return !!bridge && bridge.getAvailableEnzymeCount() > 0;
      },
      { timeout: 20000 }
    );

    const added = await page.evaluate((names) => {
      const sync = (window as unknown as BridgeWindow).__test!.enzymeColorSync!;
      return Object.values(sync)[0].activate(names);
    }, ENZYMES);
    expect(added, 'all requested enzymes found in the NEB catalog').toBe(ENZYMES.length);

    await page.waitForFunction(
      (expectedCount) => {
        const sync = (window as unknown as BridgeWindow).__test?.enzymeColorSync;
        const bridge = sync && Object.values(sync)[0];
        if (!bridge) return false;
        const r = bridge.getReport();
        return (
          r.scanPhase === 'complete' &&
          Object.keys(r.twoD).length >= expectedCount &&
          Object.keys(r.webgl).length >= expectedCount
        );
      },
      ENZYMES.length,
      { timeout: 20000 }
    );

    const report = (await page.evaluate(() => {
      const sync = (window as unknown as BridgeWindow).__test!.enzymeColorSync!;
      return Object.values(sync)[0].getReport();
    })) as ColorReport;

    const palette = new Set(ENZYME_COLOR_PALETTE.map((c) => c.toLowerCase()));

    for (const name of ENZYMES) {
      const twoD = report.twoD[name];
      const webgl = report.webgl[name];
      expect(twoD, `2D color for ${name}`).toBeTruthy();
      expect(webgl, `WebGL color for ${name}`).toBeTruthy();
      expect(webgl, `WebGL color matches 2D for ${name}`).toBe(twoD);
      expect(palette.has(twoD!.toLowerCase()), `${name} color ${twoD} in authority palette`).toBe(
        true
      );
    }

    const colors = ENZYMES.map((n) => report.twoD[n]);
    expect(new Set(colors).size, 'each active enzyme gets a distinct color').toBe(ENZYMES.length);
  });
});

originCutTest.describe('Circular origin cut sites reach the live digest UI', () => {
  originCutTest(
    'an origin-spanning BsaI site produces a real scanner hit and enables Virtual Digest',
    async ({ page, workspace }) => {
      const fileName = basename(workspace.gbFile);
      await fileTreeItemByName(page, fileName).dblclick();
      await page.waitForSelector('[data-testid="sequence-viewer-container"]', { timeout: 15000 });
      await page.waitForFunction(
        () => {
          const sync = (window as unknown as BridgeWindow).__test?.enzymeColorSync;
          const bridge = sync && Object.values(sync)[0];
          return !!bridge && bridge.getAvailableEnzymeCount() > 0;
        },
        { timeout: 20000 }
      );

      const added = await page.evaluate(() => {
        const sync = (window as unknown as BridgeWindow).__test!.enzymeColorSync!;
        return Object.values(sync)[0].activate(['BsaI']);
      });
      expect(added).toBe(1);

      await page.waitForFunction(
        () => {
          const sync = (window as unknown as BridgeWindow).__test?.enzymeColorSync;
          const bridge = sync && Object.values(sync)[0];
          if (!bridge) return false;
          const report = bridge.getReport();
          return report.scanPhase === 'complete' && report.twoD.BsaI !== undefined;
        },
        { timeout: 20000 }
      );

      await page.getByTestId('toolbar-restriction-enzymes').click();
      await expect(page.getByTitle('Virtual digest with BsaI')).toBeVisible({ timeout: 10000 });

      await page.getByTitle(/Go to position/).click();
      const selection = await page.evaluate(() => {
        const bridges = (window as unknown as BridgeWindow).__test?.sequenceSelection;
        const bridge = bridges && Object.values(bridges)[0];
        return bridge?.getSelection();
      });
      expect(selection).toMatchObject({ kind: 'range', wraps: true });
      if (!selection || selection.kind !== 'range') {
        throw new Error(`Expected range selection, received ${JSON.stringify(selection)}`);
      }
      expect(selection.start).toBeGreaterThan(selection.end);
      expect(selection.end).toBeGreaterThanOrEqual(0);
      expect(16 - selection.start + selection.end + 1).toBe(6);
    }
  );
});
