import assert from 'node:assert/strict';
import type { Page, Route } from '@playwright/test';
import { z } from 'zod';
import type { SecurityEffects } from './security-denial-oracle';

const sharedEffects = z.object({
  panelIds: z.array(z.string()),
  tabs: z.array(
    z.object({
      id: z.string(),
      type: z.string(),
      entityId: z.string().nullable(),
      label: z.string().nullable(),
      isDirty: z.boolean(),
    })
  ),
  residentDocuments: z.object({ sequences: z.string(), pages: z.string(), designs: z.string() }),
  sequenceDocumentIds: z.array(z.string()),
  pageIds: z.array(z.string()),
  designIds: z.array(z.string()),
  catalogFiles: z.array(z.object({ path: z.string(), entityId: z.string() })),
  entityReferenceIds: z.array(z.string()),
});
const effectsSchema = z.discriminatedUnion('level', [
  sharedEffects.extend({ level: z.literal('renderer'), catalogEntityIds: z.null() }),
  sharedEffects.extend({ level: z.literal('native'), catalogEntityIds: z.array(z.string()) }),
]);

export async function readSecurityEffects(
  page: Page,
  level: 'renderer' | 'native'
): Promise<SecurityEffects> {
  return effectsSchema.parse(
    await page.evaluate(async (level) => {
      function record(value: unknown): value is Record<string, unknown> {
        return typeof value === 'object' && value !== null;
      }
      async function call(owner: unknown, name: string, ...args: unknown[]): Promise<unknown> {
        if (!record(owner) || typeof owner[name] !== 'function')
          throw new Error(`Missing ${name} observer`);
        return Reflect.apply(owner[name], owner, args);
      }
      function serialized(value: unknown): string {
        const text = JSON.stringify(value);
        if (typeof text !== 'string') throw new Error('Missing resident document contents');
        return text;
      }
      function keys(value: unknown): string[] {
        if (!record(value)) throw new Error('Missing document collection');
        return Object.keys(value).sort();
      }
      function identities(rows: unknown): string[] {
        if (!Array.isArray(rows)) throw new Error('Missing persisted identity rows');
        return rows
          .map((row: unknown) => {
            if (!record(row) || typeof row.id !== 'string')
              throw new Error('Invalid persisted identity');
            return row.id;
          })
          .sort();
      }
      const bridge: unknown = Reflect.get(window, '__test');
      const canvas = await call(bridge, 'getCanvasState');
      if (!record(canvas) || !Array.isArray(canvas.panels)) throw new Error('Missing canvas state');
      const panelIds: string[] = [];
      const tabs: Array<{
        id: string;
        type: string;
        entityId: string | null;
        label: string | null;
        isDirty: boolean;
      }> = [];
      for (const panel of canvas.panels) {
        if (!record(panel) || typeof panel.id !== 'string' || !Array.isArray(panel.tabs))
          throw new Error('Invalid canvas panel');
        panelIds.push(panel.id);
        for (const tab of panel.tabs) {
          if (!record(tab) || typeof tab.id !== 'string' || typeof tab.type !== 'string')
            throw new Error('Invalid canvas tab');
          if (tab.type === 'chat') continue;
          tabs.push({
            id: tab.id,
            type: tab.type,
            entityId: typeof tab.entityId === 'string' ? tab.entityId : null,
            label: typeof tab.label === 'string' ? tab.label : null,
            isDirty: tab.isDirty === true,
          });
        }
      }
      const sequences = await call(bridge, 'getSequenceStore');
      const pages = await call(bridge, 'getPageStore');
      const designs = await call(bridge, 'getDesignStore');
      if (!record(sequences) || !record(pages) || !record(designs))
        throw new Error('Missing document owner');
      const files = await call(bridge, 'queryCatalogFiles', '%');
      if (!Array.isArray(files)) throw new Error('Missing catalog files');
      const catalogFiles = files
        .map((row: unknown) => {
          if (!record(row) || typeof row.path !== 'string' || typeof row.entity_id !== 'string')
            throw new Error('Invalid catalog file identity');
          return { path: row.path, entityId: row.entity_id };
        })
        .sort((a, b) => a.path.localeCompare(b.path) || a.entityId.localeCompare(b.entityId));
      let catalogEntityIds: string[] | null;
      let entityReferenceIds: string[];
      if (level === 'native') {
        const api: unknown = Reflect.get(window, 'electronAPI');
        if (!record(api)) throw new Error('Missing native database observer');
        catalogEntityIds = identities(
          await call(api.db, 'select', 'SELECT id FROM catalog_entities ORDER BY id')
        );
        entityReferenceIds = identities(
          await call(api.db, 'select', 'SELECT id FROM entity_references ORDER BY id')
        );
      } else {
        catalogEntityIds = null;
        entityReferenceIds = identities(
          await call(Reflect.get(window, '__mockUtils'), 'getEntityReferences')
        );
      }
      return {
        level,
        panelIds: panelIds.sort(),
        tabs: tabs.sort((a, b) => a.id.localeCompare(b.id)),
        residentDocuments: {
          sequences: serialized(sequences.sequences),
          pages: serialized(pages.pages),
          designs: serialized(designs.designs),
        },
        sequenceDocumentIds: keys(sequences.sequences),
        pageIds: keys(pages.pages),
        designIds: keys(designs.designs),
        catalogFiles,
        entityReferenceIds,
        catalogEntityIds,
      };
    }, level)
  );
}

export async function observeBeforeToolResponse(
  page: Page,
  level: 'renderer' | 'native',
  toolName: 'read_file' | 'open_tab'
): Promise<{ before(): Promise<SecurityEffects>; dispose(): Promise<void> }> {
  const providerUrl = /api\.anthropic\.com\/v1\/messages/;
  let captured: Promise<SecurityEffects> | undefined;
  const observe = async (route: Route) => {
    if (route.request().method() === 'POST') {
      const body: unknown = route.request().postDataJSON();
      if (
        typeof body === 'object' &&
        body !== null &&
        'tools' in body &&
        Array.isArray(body.tools) &&
        body.tools.some(
          (tool: unknown) =>
            typeof tool === 'object' && tool !== null && 'name' in tool && tool.name === toolName
        )
      ) {
        captured ??= readSecurityEffects(page, level);
        await captured;
      }
    }
    await route.fallback();
  };
  await page.route(providerUrl, observe);
  return {
    before: async () => {
      assert.ok(captured, 'The app must offer the requested tool before a scripted response.');
      return captured;
    },
    dispose: () => page.unroute(providerUrl, observe),
  };
}
