// @electron-lane linux
import { createHash, randomUUID } from 'node:crypto';
import { copyFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { MolstarPlugin } from '../../apps/desktop/src/features/page/embeds/structure3d/molstar/cache';
import { test as base, expect, fileTreeItemByName } from './electron-fixtures';
import { createTestWorkspace, type TestWorkspace } from './fixtures/git-workspace';
import { declareStandaloneCoordinateFiles } from './helpers/standalone-coordinate-fixture';
import { readActiveStructureCameraSnapshot } from './cross-surface-residue/bridge';
import {
  createArtifactCreatedProjectMemoryEvent,
  type AppendProjectMemoryEventInput,
} from '../../apps/desktop/src/db/project-memory-owner';

type RetirementWindow = Window & {
  __holdMolstarPluginInitializationForTest?: (plugin: MolstarPlugin) => Promise<void>;
  __clearStructureCache?: () => void;
  __structureLoadTelemetry?: Array<{ event: string; outcome?: string }>;
  __retirementProbe?: {
    acquired: boolean;
    hadNativeCanvas: boolean;
    disposeCalls: number;
    disposed: boolean;
    release: () => void;
  };
};

const test = base.extend<{ workspace: TestWorkspace }>({
  // eslint-disable-next-line no-empty-pattern
  workspace: async ({}, use) => {
    const workspace = createTestWorkspace({
      name: 'e2e4036-viewer-retirement',
      fixture: 'smallCircular',
    });
    copyFileSync(
      join(__dirname, '../../test-fixtures/molecular-data/1D3Z.cif'),
      join(workspace.dir, '1D3Z.cif')
    );
    workspace.git('add .');
    workspace.git('commit -m "Add native structure retirement fixture"');
    try {
      declareStandaloneCoordinateFiles(workspace, ['1D3Z.cif']);
      await use(workspace);
    } finally {
      workspace.cleanup();
    }
  },
});

test('closing and evicting an initializing viewer disposes its late native plugin before reopening', async ({
  page,
  workspace,
}, testInfo) => {
  test.setTimeout(120_000);
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && /MolstarViewer|3D structure|WebGL/u.test(message.text()))
      errors.push(message.text());
  });
  const source = join(workspace.dir, '1D3Z.cif');
  const sourceHash = () => createHash('sha256').update(readFileSync(source)).digest('hex');
  const beforeHash = sourceHash();
  await page.evaluate(() => {
    const target = window as RetirementWindow;
    if (!window.__test) throw new Error('Native structure test bridge is unavailable');
    target.__structureLoadTelemetry = [];
    target.__holdMolstarPluginInitializationForTest = async (plugin) => {
      delete target.__holdMolstarPluginInitializationForTest;
      let release!: () => void;
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      const probe = {
        acquired: true,
        hadNativeCanvas: Boolean(plugin.canvas3d && plugin.canvas3dContext),
        disposeCalls: 0,
        disposed: false,
        release,
      };
      target.__retirementProbe = probe;
      const dispose = plugin.dispose.bind(plugin);
      plugin.dispose = (...args) => {
        probe.disposeCalls += 1;
        dispose(...args);
        probe.disposed = Reflect.get(plugin, 'disposed') === true;
      };
      await held;
    };
  });
  try {
    await fileTreeItemByName(page, '1D3Z.cif').dblclick();
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const probe = (window as RetirementWindow).__retirementProbe;
            return (
              probe && {
                acquired: probe.acquired,
                hadNativeCanvas: probe.hadNativeCanvas,
                disposeCalls: probe.disposeCalls,
              }
            );
          }),
        { timeout: 60_000 }
      )
      .toEqual({ acquired: true, hadNativeCanvas: true, disposeCalls: 0 });
    const beforeClose = await page.evaluate(async () => {
      if (!window.__test) throw new Error('Native cache bridge is unavailable');
      return window.__test.getStructureViewerCacheLifecycleDiagnostics();
    });
    expect(beforeClose.cacheKeys).toHaveLength(1);
    const retiredKey = beforeClose.cacheKeys[0];
    expect(
      beforeClose.events.some(
        (event) =>
          event.key === retiredKey && event.event === 'insert' && event.entry?.isInitializing
      )
    ).toBe(true);
    const tab = page.getByRole('tab').filter({ hasText: '1D3Z' });
    await tab.locator('[data-testid^="tab-close-"]').click();
    await expect(page.getByTestId('structure-3d-panel')).toHaveCount(0);
    await page.evaluate(() => {
      const target = window as RetirementWindow;
      if (!target.__clearStructureCache || !target.__retirementProbe)
        throw new Error('Native retirement controls are unavailable');
      target.__clearStructureCache();
      target.__retirementProbe.release();
    });
    await expect
      .poll(() =>
        page.evaluate(() => {
          const probe = (window as RetirementWindow).__retirementProbe;
          return probe && { disposeCalls: probe.disposeCalls, disposed: probe.disposed };
        })
      )
      .toEqual({ disposeCalls: 1, disposed: true });
    await expect
      .poll(() =>
        page.evaluate(() =>
          (window as RetirementWindow).__structureLoadTelemetry
            ?.filter((event) => event.event === 'finished')
            .map((event) => event.outcome)
        )
      )
      .toEqual(['cancelled']);
    const retired = await page.evaluate(async () => {
      if (!window.__test) throw new Error('Native cache bridge is unavailable');
      return window.__test.getStructureViewerCacheLifecycleDiagnostics();
    });
    expect(retired.cacheKeys).toEqual([]);
    expect(retired.activeHandles).toEqual([]);
    expect(
      retired.events.some((event) => event.key === retiredKey && event.event === 'delete')
    ).toBe(true);
    await fileTreeItemByName(page, '1D3Z.cif').dblclick();
    const panel = page.getByTestId('structure-3d-panel');
    await expect(panel).toHaveAttribute('data-render-state', 'loaded', { timeout: 60_000 });
    await expect(panel.locator('canvas').first()).toBeVisible();
    const structureKey = await panel
      .locator('[data-structure-key]')
      .first()
      .getAttribute('data-structure-key');
    if (!structureKey) throw new Error('Reopened structure has no identity');
    await expect.poll(() => readActiveStructureCameraSnapshot(page, structureKey)).not.toBeNull();
    await expect
      .poll(
        async () =>
          page.evaluate(async (key) => {
            if (!window.__test) throw new Error('Native draw bridge is unavailable');
            return (await window.__test.requestStructureDrawDiagnostics(key)).filter(
              (entry) => entry.isConnected
            );
          }, structureKey),
        { timeout: 20_000 }
      )
      .toEqual([expect.objectContaining({ drewFrame: true, scientificContentReady: true })]);
    const reopened = await page.evaluate(async () => {
      if (!window.__test) throw new Error('Native cache bridge is unavailable');
      const probe = (window as RetirementWindow).__retirementProbe;
      return {
        cache: await window.__test.getStructureViewerCacheLifecycleDiagnostics(),
        disposeCalls: probe?.disposeCalls,
        disposed: probe?.disposed,
        telemetry: (window as RetirementWindow).__structureLoadTelemetry,
      };
    });
    expect(reopened.disposeCalls).toBe(1);
    expect(reopened.disposed).toBe(true);
    expect(reopened.cache.cacheKeys).toHaveLength(1);
    expect(sourceHash()).toBe(beforeHash);
    expect(errors).toEqual([]);
    await testInfo.attach('native-viewer-retirement', {
      body: JSON.stringify({
        sourceHash: beforeHash,
        retiredKey,
        structureKey,
        beforeClose,
        retired,
        reopened,
        errors,
      }),
      contentType: 'application/json',
    });
  } finally {
    await page.evaluate(() => {
      const target = window as RetirementWindow;
      delete target.__holdMolstarPluginInitializationForTest;
      target.__retirementProbe?.release();
    });
  }
});

test('concurrent renderer project-history commands retain both native journal and file projections', async ({
  page,
  electronApp,
  workspace,
}, testInfo) => {
  const ids = [randomUUID(), randomUUID()];
  const inputs = ids.map((entityId, index) => {
    const path = join(workspace.dir, `history-${index}.cif`);
    copyFileSync(join(workspace.dir, '1D3Z.cif'), path);
    return {
      workspaceRoot: workspace.dir,
      event: createArtifactCreatedProjectMemoryEvent({
        workspaceRoot: workspace.dir,
        entityId,
        entityKind: 'structure',
        displayName: `Native history ${index}`,
        filePath: path,
        fileKind: 'structure',
        artifactSchema: 'structure-coordinates.mmcif.v1',
      }),
    };
  });
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await electronApp.evaluate(
    ({ ipcMain }, eventIds) => {
      type Handler = (
        event: { sender: { id: number } },
        input: AppendProjectMemoryEventInput
      ) => Promise<unknown>;
      const handlers: Map<string, Handler> = Reflect.get(ipcMain, '_invokeHandlers');
      const channel = 'fs:appendProjectMemoryEvent';
      const original = handlers.get(channel);
      if (!original) throw new Error('The native project-history command is unavailable');
      const trace: Array<{ eventId: string; senderId: number; phase: string; inFlight: number }> =
        [];
      let inFlight = 0;
      let maxInFlight = 0;
      const wrapped: Handler = async (event, input) => {
        if (!eventIds.includes(input.event.eventId)) return original(event, input);
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);
        trace.push({
          eventId: input.event.eventId,
          senderId: event.sender.id,
          phase: 'entered',
          inFlight,
        });
        try {
          const result = await original(event, input);
          trace.push({
            eventId: input.event.eventId,
            senderId: event.sender.id,
            phase: 'completed',
            inFlight,
          });
          return result;
        } finally {
          inFlight -= 1;
        }
      };
      handlers.set(channel, wrapped);
      Reflect.set(globalThis, '__projectHistoryIpcProbe', {
        read: () => ({ trace, maxInFlight, inFlight }),
        restore: () => {
          if (handlers.get(channel) === wrapped) handlers.set(channel, original);
        },
      });
    },
    inputs.map((input) => input.event.eventId)
  );
  try {
    const snapshots = await page.evaluate(async (commands) => {
      if (!window.electronAPI?.fs.appendProjectMemoryEvent)
        throw new Error('The admitted renderer project-history command is unavailable');
      return Promise.all(
        commands.map((command) => window.electronAPI.fs.appendProjectMemoryEvent(command))
      );
    }, inputs);
    expect(snapshots[0].manifest?.projectId).toBeTruthy();
    expect(snapshots[0].manifest?.projectId).toBe(snapshots[1].manifest?.projectId);
    const trace = await electronApp.evaluate(() => {
      const probe: {
        read: () => {
          trace: Array<{ eventId: string; senderId: number; phase: string }>;
          maxInFlight: number;
          inFlight: number;
        };
      } = Reflect.get(globalThis, '__projectHistoryIpcProbe');
      return probe.read();
    });
    expect(trace.maxInFlight).toBe(2);
    expect(trace.inFlight).toBe(0);
    expect(new Set(trace.trace.map((row) => row.senderId)).size).toBe(1);
    for (const input of inputs) {
      expect(
        trace.trace.filter((row) => row.eventId === input.event.eventId).map((row) => row.phase)
      ).toEqual(['entered', 'completed']);
    }
    const projections: Record<string, unknown[]> = {};
    for (const name of ['events', 'entities', 'files']) {
      const rows: Array<{ entityIds?: string[]; entityId?: string; id?: string }> = readFileSync(
        join(workspace.dir, '.waypoint/project-memory', `${name}.jsonl`),
        'utf8'
      )
        .trim()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      const selected = rows.filter((row) =>
        ids.includes(row.entityIds?.[0] ?? row.entityId ?? row.id ?? '')
      );
      expect(selected.map((row) => row.entityIds?.[0] ?? row.entityId ?? row.id).sort()).toEqual(
        [...ids].sort()
      );
      projections[name] = selected;
    }
    expect(errors).toEqual([]);
    await testInfo.attach('native-project-history-ipc', {
      body: JSON.stringify({ inputs, snapshots, trace, projections, errors }),
      contentType: 'application/json',
    });
  } finally {
    await electronApp.evaluate(() => {
      const probe: { restore: () => void } | undefined = Reflect.get(
        globalThis,
        '__projectHistoryIpcProbe'
      );
      probe?.restore();
      Reflect.deleteProperty(globalThis, '__projectHistoryIpcProbe');
    });
  }
});
