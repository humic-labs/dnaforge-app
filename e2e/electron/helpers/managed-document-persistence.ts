import { readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import type { AnnotatedSequence } from '@waypoint/sequence-utils';
import { z } from 'zod';
import {
  parseSequencePackageDocument,
  sequencePackagePaths,
} from '../../../apps/desktop/src/db/sequence-package';
import { expect, openSequenceDocument } from '../electron-fixtures';
import { reconcileWorkspaceAndWait } from './reconcile-workspace';

export const rangeSchema = z.object({ start: z.number(), end: z.number() });
export const annotationSchema = rangeSchema.extend({
  name: z.string(),
  segments: z.array(rangeSchema).optional(),
});
export const scientificAnnotationSchema = annotationSchema.extend({
  type: z.string(),
  direction: z.union([z.literal(1), z.literal(-1), z.literal(0)]),
  qualifiers: z.record(z.array(z.string())).default({}),
});
const scientificModelSchema = z.object({
  id: z.string(),
  name: z.string(),
  sequence: z.string(),
  length: z.number().int(),
  circular: z.boolean(),
  annotations: z.array(scientificAnnotationSchema),
  description: z.string().optional(),
  molecule: z.string().optional(),
});
const ownerSnapshotSchema = z.object({
  documentId: z.string(),
  dirty: z.boolean(),
  model: scientificModelSchema,
});
type ScientificModel = z.infer<typeof scientificModelSchema>;

export async function ownerSnapshot(page: Page) {
  return ownerSnapshotSchema.parse(
    await page.evaluate(() => {
      function record(value: unknown): value is Record<string, unknown> {
        return typeof value === 'object' && value !== null;
      }
      const bridge: unknown = Reflect.get(window, '__test');
      if (
        !record(bridge) ||
        typeof bridge.getLoadedSequences !== 'function' ||
        typeof bridge.getSequenceStore !== 'function'
      )
        throw new Error('Native sequence bridge is unavailable');
      const loaded: unknown = bridge.getLoadedSequences();
      const store: unknown = bridge.getSequenceStore();
      if (
        !record(loaded) ||
        typeof loaded.activeDocumentId !== 'string' ||
        !record(store) ||
        !record(store.dirtyPaths) ||
        !record(store.sequences)
      )
        throw new Error('Active native document is unavailable');
      const documentId = loaded.activeDocumentId;
      return {
        documentId,
        dirty: store.dirtyPaths[documentId] === true,
        model: store.sequences[documentId],
      };
    })
  );
}

export async function openManagedFixtureDocument(page: Page, productPath: string) {
  const opened = z
    .object({ tabId: z.string(), documentId: z.string() })
    .parse(await openSequenceDocument(page, productPath));
  await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
  await expect(page.getByText('Read Only', { exact: true })).toHaveCount(0);
  const packageRoot = dirname(productPath);
  const document = parseSequencePackageDocument(
    readFileSync(sequencePackagePaths(packageRoot).metaPath, 'utf8')
  );
  expect(
    sequencePackagePaths(packageRoot, { productFile: document.product.file }).productPath
  ).toBe(productPath);
  expect(opened.documentId).toBe(document.id);
  const canvas = z
    .object({
      focusedPanelId: z.string(),
      panels: z.array(
        z.object({
          id: z.string(),
          activeTabId: z.string().nullable(),
          tabs: z.array(
            z.object({ id: z.string(), type: z.string(), entityId: z.string().optional() })
          ),
        })
      ),
    })
    .parse(
      await page.evaluate(() => {
        const bridge: unknown = Reflect.get(window, '__test');
        if (typeof bridge !== 'object' || bridge === null)
          throw new Error('Sequence loader is unavailable');
        const inspect: unknown = Reflect.get(bridge, 'getCanvasState');
        if (typeof inspect !== 'function') throw new Error('Canvas inspection is unavailable');
        return Reflect.apply(inspect, bridge, []);
      })
    );
  const panel = canvas.panels.find(({ id }) => id === canvas.focusedPanelId);
  expect(panel?.activeTabId).toBe(opened.tabId);
  expect(panel?.tabs.find(({ id }) => id === opened.tabId)).toMatchObject({
    type: 'sequence',
    entityId: document.id,
  });
  await expect.poll(async () => (await ownerSnapshot(page)).documentId).toBe(document.id);
  return opened;
}

export function scientificContent(model: ScientificModel | AnnotatedSequence) {
  return {
    sequence: model.sequence,
    length: model.length,
    circular: model.circular,
    annotations: model.annotations.map((annotation) => ({
      name: annotation.name,
      type: annotation.type,
      start: annotation.start,
      end: annotation.end,
      direction: annotation.direction,
      segments: annotation.segments ?? [],
      qualifiers: Object.fromEntries(
        Object.entries(annotation.qualifiers ?? {}).filter(([key]) => !key.startsWith('_'))
      ),
    })),
  };
}

export async function importManagedFixture(
  page: Page,
  fixture: { content: string; workspaceName: string; relativePath: string }
) {
  const opened = z.object({ workspaceRoot: z.string(), productPath: z.string() }).parse(
    await page.evaluate(async ({ content, workspaceName, relativePath }) => {
      function record(value: unknown): value is Record<string, unknown> {
        return typeof value === 'object' && value !== null;
      }
      async function call(owner: unknown, name: string, ...args: unknown[]): Promise<unknown> {
        if (!record(owner) || typeof owner[name] !== 'function')
          throw new Error(`Native fixture method ${name} is unavailable`);
        return Reflect.apply(owner[name], owner, args);
      }
      const bridge: unknown = Reflect.get(window, '__test');
      const api: unknown = Reflect.get(window, 'electronAPI');
      if (!record(api)) throw new Error('Native fixture import is unavailable');
      const project = await call(api.workspace, 'createEmptyWorkspace', {
        name: workspaceName,
      });
      if (!record(project) || typeof project.rootPath !== 'string')
        throw new Error('Native project creation failed');
      await call(bridge, 'mountFolderInPlace', project.rootPath);
      const roots = await call(bridge, 'getWorkspaceRootPaths');
      if (!Array.isArray(roots) || !roots.includes(project.rootPath))
        throw new Error('The native project was not mounted');
      const imported = await call(api.workspace, 'importSequenceFromContent', {
        targetRoot: project.rootPath,
        relativePath,
        content,
        collisionPolicy: 'refuse',
      });
      if (
        !record(imported) ||
        imported.kind !== 'imported' ||
        !Array.isArray(imported.packageProductPaths) ||
        imported.packageProductPaths.length !== 1 ||
        typeof imported.packageProductPaths[0] !== 'string'
      )
        throw new Error('Expected one managed circular product');
      const productPath = imported.packageProductPaths[0];
      await call(bridge, 'waitForWorkspaceReconcileIdle', project.rootPath);
      return { workspaceRoot: project.rootPath, productPath };
    }, fixture)
  );
  await reconcileWorkspaceAndWait(page, opened.workspaceRoot);
  await openManagedFixtureDocument(page, opened.productPath);
  return opened;
}

export async function closeAndReopen(
  page: Page,
  electronApp: ElectronApplication,
  productPath: string
) {
  await electronApp.evaluate(({ Menu }) => {
    const find = (items: Electron.MenuItem[]): Electron.MenuItem | undefined => {
      for (const item of items) {
        if (item.label === 'Close Tab') return item;
        const nested = find(item.submenu?.items ?? []);
        if (nested) return nested;
      }
      return undefined;
    };
    const command = find(Menu.getApplicationMenu()?.items ?? []);
    if (!command) throw new Error('Native Close Tab command is unavailable');
    command.click();
  });
  await expect(page.getByTestId('sequence-viewer-container')).not.toBeVisible();
  await openManagedFixtureDocument(page, productPath);
  return ownerSnapshot(page);
}
