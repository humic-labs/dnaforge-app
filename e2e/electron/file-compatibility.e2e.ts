// @electron-lane linux
import { createHash } from 'node:crypto';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Page } from '@playwright/test';
import type { TrackViewCommandResult } from '@waypoint/domain-services';
import { expect } from './electron-fixtures';
import { historicalAcceptanceTest as base } from './helpers/historical-acceptance';
import { createElectronMcpStdioTransport } from './helpers/mcp-stdio-launch';
import { SEQUENCE_PACKAGE_FORMAT_VERSION } from '../../apps/desktop/src/db/sequence-package-contract';
import {
  parseTrackViewDocument,
  serializeTrackViewDocument,
} from '../../apps/desktop/src/shared/track-view';
import { contentFingerprint } from '../../apps/desktop/src/shared/content-fingerprint';

const PACKAGE_FOLDER = 'Preserved attachment package';
const PACKAGE_FIXTURE = resolve(
  'apps/desktop/src/db/__fixtures__/sequence-packages/v8-user-attachment'
);
const EXTENSION = {
  'org.example.attachment-review': {
    version: 3,
    data: {
      documentId: 'fixture-v7-user-attachment',
      memberId: 'legacy-note',
      tags: ['retained', null],
      accepted: true,
    },
  },
};

const test = base.extend({
  workspace: async ({ workspace }, use) => {
    const packageRoot = join(workspace.dir, PACKAGE_FOLDER);
    cpSync(PACKAGE_FIXTURE, packageRoot, { recursive: true });
    const markerPath = join(packageRoot, '.forge', 'plasmid.json');
    const marker = JSON.parse(readFileSync(markerPath, 'utf8'));
    marker.members = marker.members.map((member: Record<string, unknown>) => ({
      ...member,
      extensions: EXTENSION,
    }));
    writeFileSync(markerPath, `${JSON.stringify(marker, null, 2)}\n`);
    await use(workspace);
  },
});

test.use({ sidecarOwnership: 'electron' });

function digest(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

async function showFiles(page: Page): Promise<void> {
  if ((await page.getByTestId('files-sidebar').getAttribute('aria-hidden')) === 'true') {
    await page.getByTestId('files-button').click();
  }
  await expect(page.getByRole('tree', { name: 'Project files' })).toBeVisible();
}

test.describe('file compatibility', () => {
  test('legacy attachment metadata survives native opening and process restart', async ({
    page,
    workspace,
    relaunchElectron,
  }, info) => {
    test.setTimeout(120_000);
    const original = JSON.parse(
      readFileSync(join(PACKAGE_FIXTURE, '.forge', 'plasmid.json'), 'utf8')
    );
    const sourceMarkerHash = digest(join(PACKAGE_FIXTURE, '.forge', 'plasmid.json'));
    const packageRoot = join(workspace.dir, PACKAGE_FOLDER);
    const markerPath = join(packageRoot, '.forge', 'plasmid.json');
    const expectedMembers = original.members.map((member: Record<string, unknown>) => ({
      ...member,
      extensions: EXTENSION,
    }));
    const payloads = [original.product.file, original.members[0].path] as string[];
    const expectedHashes = payloads.map((path) => ({
      path,
      sha256: digest(join(PACKAGE_FIXTURE, path)),
    }));
    await info.attach('original-package-contract', {
      body: JSON.stringify({ original, expectedMembers, expectedHashes }, null, 2),
      contentType: 'application/json',
    });
    await showFiles(page);
    await info.attach('before-native-package-open', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
    await page
      .getByRole('tree', { name: 'Project files' })
      .locator(`[data-entry-path=${JSON.stringify(packageRoot)}]`)
      .dblclick();
    await expect(page.getByTestId('sequence-loaded')).toHaveAttribute(
      'data-document-id',
      original.id
    );
    const migrated = JSON.parse(readFileSync(markerPath, 'utf8'));
    await info.attach('native-migrated-package', {
      body: JSON.stringify(migrated, null, 2),
      contentType: 'application/json',
    });
    expect(migrated.formatVersion).toBe(SEQUENCE_PACKAGE_FORMAT_VERSION);
    expect(migrated.id).toBe(original.id);
    expect(migrated.name).toBe(original.name);
    expect(migrated.product).toEqual(original.product);
    expect(migrated.userAttachments).toEqual(original.userAttachments);
    expect(migrated.members).toEqual(expectedMembers);
    const migratedBytes = readFileSync(markerPath, 'utf8');
    page = await relaunchElectron();
    await expect(page.getByTestId('sequence-loaded')).toHaveAttribute(
      'data-document-id',
      original.id
    );
    await page.getByRole('button', { name: `Close ${original.name}`, exact: true }).click();
    await showFiles(page);
    await page
      .getByRole('tree', { name: 'Project files' })
      .locator(`[data-entry-path=${JSON.stringify(packageRoot)}]`)
      .dblclick();
    await expect(page.getByTestId('sequence-loaded')).toHaveAttribute(
      'data-document-id',
      original.id
    );
    expect(readFileSync(markerPath, 'utf8')).toBe(migratedBytes);
    for (const payload of expectedHashes) {
      expect(digest(join(packageRoot, payload.path))).toBe(payload.sha256);
    }
    expect(digest(join(PACKAGE_FIXTURE, '.forge', 'plasmid.json'))).toBe(sourceMarkerHash);
    await info.attach('after-native-package-reopen', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  });

  test('renaming while an older projection is pending retains the current Registry revision', async ({
    page,
    electronApp,
    workspace,
    relaunchElectron,
  }, info) => {
    test.setTimeout(240_000);
    const initialName = 'Original compatibility view';
    const finalName = 'Current compatibility view';
    const fasta = join(workspace.dir, 'Compatibility reference.fa');
    writeFileSync(fasta, `>chr1\n${'ACGT'.repeat(250)}\n>chr2\n${'AGCT'.repeat(500)}\n`);
    const imported = await page.evaluate(
      (sourcePath) =>
        window.electronAPI.referenceAssets.importLocal({
          operationId: 'e2e4648-native-reference',
          themeMode: 'light',
          sourcePath,
        }),
      fasta
    );
    expect(imported.status).toBe('ready');
    if (imported.status !== 'ready') throw new Error('Native reference preparation failed.');
    const saved = await (async () => {
      const client = new Client({ name: 'e2e4648-native-track-view', version: '1.0.0' });
      try {
        await client.connect(await createElectronMcpStdioTransport(page));
        const response = await client.callTool({
          name: 'track_views',
          arguments: {
            operation: 'create',
            project: workspace.dir,
            referenceId: imported.entry.id,
            requestId: 'e2e4648-projection-order',
            name: initialName,
            path: 'Compatibility view.dnaforge-track-view.json',
            viewport: { chrom: 'chr2', start0: 0, end0: 100 },
            tracks: [],
          },
        });
        await info.attach('native-track-view-command-result', {
          body: JSON.stringify(response, null, 2),
          contentType: 'application/json',
        });
        const content = response.structuredContent;
        if (response.isError || content?.ok !== true || !content.result) {
          throw new Error(`Native Track View command failed: ${JSON.stringify(response)}`);
        }
        return content.result as TrackViewCommandResult;
      } finally {
        await client.close();
      }
    })();
    expect(saved).toMatchObject({ ok: true });
    if (!saved.ok || !saved.path || !saved.documentId)
      throw new Error('Native view was not saved.');
    const path = saved.path;
    const id = saved.documentId;
    const originalDocument = parseTrackViewDocument(readFileSync(path, 'utf8'));
    type Gate = {
      entered: boolean;
      release: () => void;
      restore: () => void;
      writes: Array<{ name: unknown; metadata: unknown }>;
    };
    await electronApp.evaluate(
      ({ ipcMain }, { id, name }) => {
        type Handler = (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown;
        const channel = 'db:registerCatalogEntity';
        const original = (
          ipcMain as unknown as { _invokeHandlers: Map<string, Handler> }
        )._invokeHandlers.get(channel);
        if (!original) throw new Error(`Native handler missing: ${channel}`);
        let release!: () => void;
        const pending = new Promise<void>((resolve) => {
          release = resolve;
        });
        const gate = {
          entered: false,
          release,
          restore: () => {
            ipcMain.removeHandler(channel);
            ipcMain.handle(channel, original);
          },
          writes: [] as Array<{ name: unknown; metadata: unknown }>,
        };
        Reflect.set(globalThis, '__e2e4648ProjectionGate', gate);
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, async (event, ...args) => {
          const input = args[0] as { id?: string; name?: string; metadata?: unknown } | undefined;
          if (input?.id === id) {
            gate.writes.push({ name: input.name, metadata: input.metadata });
            if (!gate.entered && input.name === name) {
              gate.entered = true;
              await pending;
            }
          }
          return original(event, ...args);
        });
      },
      { id, name: initialName }
    );
    try {
      await showFiles(page);
      const file = page
        .getByRole('tree', { name: 'Project files' })
        .locator(`[data-entry-path=${JSON.stringify(path)}]`);
      await file.dblclick();
      await expect(page.getByTestId('indexed-genome-tab')).toHaveAttribute(
        'data-coordinate-ready',
        'true',
        { timeout: 60_000 }
      );
      await expect
        .poll(() =>
          electronApp.evaluate(() => {
            const gate = Reflect.get(globalThis, '__e2e4648ProjectionGate') as Gate;
            return gate.entered;
          })
        )
        .toBe(true);
      await info.attach('before-overlapping-rename', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
      await page.getByRole('button', { name: 'Track view actions', exact: true }).click();
      await page.getByRole('menuitem', { name: 'Rename…', exact: true }).click();
      await page.getByRole('textbox', { name: 'Track view name' }).fill(finalName);
      await page.getByRole('button', { name: 'Rename', exact: true }).click();
      await expect.poll(() => JSON.parse(readFileSync(path, 'utf8')).name).toBe(finalName);
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => {
            requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
          })
      );
      await electronApp.evaluate(() => {
        (Reflect.get(globalThis, '__e2e4648ProjectionGate') as Gate).release();
      });
      await expect(page.locator('[role="tab"][aria-selected="true"]')).toContainText(finalName);
      const expectedFingerprint = contentFingerprint(
        serializeTrackViewDocument(parseTrackViewDocument(readFileSync(path, 'utf8')))
      );
      await expect
        .poll(() =>
          page.evaluate(
            async (id) =>
              (
                await window.electronAPI.db.select<Array<{ name: string; metadata: string }>>(
                  'SELECT name,metadata FROM catalog_entities WHERE id=?',
                  [id]
                )
              ).map((row) => ({
                name: row.name,
                fingerprint: JSON.parse(row.metadata).fingerprint,
              })),
            id
          )
        )
        .toEqual([{ name: finalName, fingerprint: expectedFingerprint }]);
      await expect
        .poll(() =>
          page.evaluate(
            (id) => window.electronAPI.lims.queryEntities({ id, includeArchived: true, limit: 1 }),
            id
          )
        )
        .toMatchObject([
          {
            id,
            name: finalName,
            kind: 'track-view',
            tombstone: false,
            fields: { artifactFingerprint: expectedFingerprint },
          },
        ]);
      expect(
        await page.evaluate(
          (id) =>
            window.electronAPI.db.select<Array<{ path: string }>>(
              "SELECT path FROM catalog_entity_files WHERE entity_id=? AND status='current'",
              [id]
            ),
          id
        )
      ).toEqual([{ path }]);
      const writes = await electronApp.evaluate(
        () => (Reflect.get(globalThis, '__e2e4648ProjectionGate') as Gate).writes
      );
      expect(writes[0].name).toBe(initialName);
      expect(writes.at(-1)?.name).toBe(finalName);
      expect(writes.some((write) => write.name === finalName)).toBe(true);
      await info.attach('ordered-native-projections', {
        body: JSON.stringify(writes, null, 2),
        contentType: 'application/json',
      });
    } finally {
      await electronApp.evaluate(() => {
        const gate = Reflect.get(globalThis, '__e2e4648ProjectionGate') as Gate;
        gate.release();
        gate.restore();
        Reflect.deleteProperty(globalThis, '__e2e4648ProjectionGate');
      });
    }
    const currentDocument = parseTrackViewDocument(readFileSync(path, 'utf8'));
    expect(currentDocument.id).toBe(id);
    expect(currentDocument.name).toBe(finalName);
    expect(currentDocument.reference).toEqual(originalDocument.reference);
    expect(currentDocument.viewport).toEqual(originalDocument.viewport);
    const currentBytes = readFileSync(path, 'utf8');
    page = await relaunchElectron();
    await expect(page.getByTestId('indexed-genome-tab')).toHaveAttribute(
      'data-coordinate-ready',
      'true',
      { timeout: 60_000 }
    );
    await expect(page.locator('[role="tab"][aria-selected="true"]')).toContainText(finalName);
    await page.getByRole('button', { name: `Close ${finalName}`, exact: true }).click();
    await showFiles(page);
    await page
      .getByRole('tree', { name: 'Project files' })
      .locator(`[data-entry-path=${JSON.stringify(path)}]`)
      .dblclick();
    await expect(page.getByTestId('indexed-genome-tab')).toHaveAttribute(
      'data-coordinate-ready',
      'true',
      { timeout: 60_000 }
    );
    await expect(page.locator('[role="tab"][aria-selected="true"]')).toContainText(finalName);
    expect(readFileSync(path, 'utf8')).toBe(currentBytes);
    await info.attach('after-current-view-restart-and-reopen', {
      body: await page.screenshot(),
      contentType: 'image/png',
    });
  });
});
