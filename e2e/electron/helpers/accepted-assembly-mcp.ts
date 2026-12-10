import { createHash } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { SequenceDesign } from '../../../apps/desktop/src/features/design/types';

export type InjectedDraft = {
  designId: string;
  designVersion: number;
  draftPath: string;
};

export type AcceptedAssemblyTestBridge = {
  getSequenceStore(): { setSequence(documentId: string, sequence: unknown): void };
  getDesignStore(): {
    designs: Record<string, SequenceDesign>;
    activeDesignId: string | null;
    upsertDesignFromArtifact(design: SequenceDesign): void;
    updateDesign(id: string, updates: Partial<SequenceDesign>): void;
    deleteDesign(id: string): void;
  };
  getCanvasStore(): {
    panels: Record<string, { tabs: Array<{ id: string; type: string; entityId: string }> }>;
    findTab(type: string, entityId: string): { panelId: string; tabId: string } | null;
  };
  hasPendingDesignArtifactMirror(designId: string): boolean;
  createDesignArtifactForTest(input: {
    workspaceRoot: string;
    design: SequenceDesign;
    fileName: string;
  }): Promise<{ artifact?: { path?: string } }>;
};

export type AcceptedAssemblyScenarioWindow = {
  __scenarios?: Record<
    string,
    () => {
      designs: { designs: Record<string, SequenceDesign> };
      sequences?: Record<string, Record<string, unknown>>;
    }
  >;
  __test?: AcceptedAssemblyTestBridge;
};

type DbBridgeWindow = {
  electronAPI: { db: { select(sql: string, params: unknown[]): Promise<unknown> } };
};

export async function injectFileBackedAssembly(
  page: Page,
  workspaceRoot: string,
  sourcePath: string,
  sourceDocumentId: string,
  options: { fileName: string; settledMarker: string }
): Promise<InjectedDraft> {
  const result = await page.evaluate(
    async ({ root, sourcePath, sourceDocumentId, fileName, settledMarker }) => {
      const testWindow = window as unknown as AcceptedAssemblyScenarioWindow;
      const scenario = testWindow.__scenarios?.realAssemblyGibsonPcrPcr?.();
      const bridge = testWindow.__test;
      if (!scenario || !bridge) return { error: 'scenario/test bridges are unavailable' };
      const original = Object.values(scenario.designs.designs)[0];
      const originalSequence = Object.values(scenario.sequences ?? {})[0];
      if (!original || !originalSequence) return { error: 'assembly scenario is incomplete' };
      const design: SequenceDesign = {
        ...original,
        name: `${original.name} ${settledMarker}`,
        regions: original.regions.map((region) => ({
          ...region,
          sourceSequenceId: sourceDocumentId,
        })),
      };
      bridge.getSequenceStore().setSequence(sourceDocumentId, {
        ...originalSequence,
        id: sourceDocumentId,
        name: 'pUC19',
        filePath: sourcePath,
      });
      bridge.getDesignStore().upsertDesignFromArtifact(design);
      const created = await bridge.createDesignArtifactForTest({
        workspaceRoot: root,
        design,
        fileName,
      });
      if (!created.artifact?.path) return { error: 'draft artifact was not created' };
      const settledDesign = bridge.getDesignStore().designs[design.id];
      return {
        designId: design.id,
        designVersion: settledDesign.version,
        draftPath: created.artifact.path,
      };
    },
    { root: workspaceRoot, sourcePath, sourceDocumentId, ...options }
  );
  if ('error' in result) throw new Error(result.error);
  return result;
}

export async function tabCount(page: Page): Promise<number> {
  return page.evaluate(() => {
    const bridge = (window as unknown as AcceptedAssemblyScenarioWindow).__test;
    if (!bridge) throw new Error('test bridge is unavailable');
    return Object.values(bridge.getCanvasStore().panels).reduce(
      (count, panel) => count + panel.tabs.length,
      0
    );
  });
}

export async function sidecarConnection(
  page: Page
): Promise<{ apiUrl: string; sessionToken: string }> {
  const apiUrl = await page.evaluate(async () => {
    const apiUrl = await window.electronAPI?.config?.getApiUrl?.();
    if (!apiUrl) throw new Error('sidecar connection is unavailable.');
    return apiUrl;
  });
  const sessionToken = process.env.DNAFORGE_MCP_SESSION_TOKEN;
  if (!sessionToken) throw new Error('E2E launch session is unavailable.');
  return { apiUrl, sessionToken };
}

export async function catalogStateForPath(
  page: Page,
  path: string
): Promise<{ fileEntityId: string | null; entityId: string | null }> {
  return page.evaluate(async (candidate) => {
    const db = (window as unknown as DbBridgeWindow).electronAPI.db;
    const files = (await db.select('SELECT entity_id FROM catalog_entity_files WHERE path = ?', [
      candidate,
    ])) as Array<{ entity_id: string }>;
    const fileEntityId = files[0]?.entity_id ?? null;
    const entities = fileEntityId
      ? ((await db.select('SELECT id FROM catalog_entities WHERE id = ?', [
          fileEntityId,
        ])) as Array<{
          id: string;
        }>)
      : [];
    return { fileEntityId, entityId: entities[0]?.id ?? null };
  }, path);
}

export async function currentCatalogPathForEntity(
  page: Page,
  entityId: string
): Promise<string | null> {
  return page.evaluate(async (candidate) => {
    const db = (window as unknown as DbBridgeWindow).electronAPI.db;
    const rows = (await db.select(
      "SELECT path FROM catalog_entity_files WHERE entity_id = ? AND status = 'current' ORDER BY id DESC LIMIT 1",
      [candidate]
    )) as Array<{ path: string }>;
    return rows[0]?.path ?? null;
  }, entityId);
}

export async function reopenEventsForConstruct(
  page: Page,
  constructId: string
): Promise<Array<{ reopenedDesignId: string; idempotencyKey: string }>> {
  return page.evaluate(async (candidate) => {
    const db = (window as unknown as DbBridgeWindow).electronAPI.db;
    const rows = (await db.select(
      "SELECT payload FROM catalog_entity_events WHERE entity_id = ? AND event_type = 'accepted_assembly_reopened' ORDER BY created_at ASC",
      [candidate]
    )) as Array<{ payload: string | null }>;
    return rows.map((row) => {
      const payload = JSON.parse(row.payload ?? '{}') as Record<string, unknown>;
      return {
        reopenedDesignId: String(payload.reopenedDesignId ?? ''),
        idempotencyKey: String(payload.idempotencyKey ?? ''),
      };
    });
  }, constructId);
}

export async function callStdioTool<T>(client: Client, name: string, args: unknown): Promise<T> {
  const response = await client.callTool({ name, arguments: args as Record<string, unknown> });
  expect(response.isError, JSON.stringify(response)).not.toBe(true);
  expect(response.structuredContent, JSON.stringify(response)).toMatchObject({ ok: true });
  return (response.structuredContent as { ok: true; result: T }).result;
}

export async function getApiUrl(page: Page): Promise<string> {
  return page.evaluate(async () => {
    const api = (
      window as unknown as { electronAPI?: { config?: { getApiUrl?: () => Promise<string> } } }
    ).electronAPI;
    const url = await api?.config?.getApiUrl?.();
    if (!url) throw new Error('Electron config bridge did not return an API URL.');
    return url;
  });
}

export async function waitForSidecar(apiUrl: string): Promise<void> {
  await expect
    .poll(
      async () => {
        try {
          const response = await fetch(`${apiUrl.replace(/\/+$/, '')}/health`);
          return response.ok ? 'ok' : `http-${response.status}`;
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      },
      { timeout: 45_000, intervals: [250, 500, 1000] }
    )
    .toBe('ok');
}

export function sha256(bytes: Buffer): string {
  return `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
}

export type RejectedStdioTool = {
  code: string;
  message: string;
  stateChanged: boolean | undefined;
};

export async function callStdioToolExpectingRejection(
  client: Client,
  name: string,
  args: unknown
): Promise<RejectedStdioTool> {
  const response = await client.callTool({ name, arguments: args as Record<string, unknown> });
  expect(response.isError, JSON.stringify(response)).toBe(true);
  const text = (response.content as Array<{ type: string; text?: string }>).find(
    (block) => block.type === 'text' && typeof block.text === 'string'
  )?.text;
  expect(text, JSON.stringify(response)).toEqual(expect.any(String));
  const parsed = JSON.parse(text as string) as {
    ok?: boolean;
    error?: { code?: string; message?: string; details?: { stateChanged?: boolean } };
  };
  expect(parsed.ok).toBe(false);
  return {
    code: String(parsed.error?.code ?? ''),
    message: String(parsed.error?.message ?? ''),
    stateChanged: parsed.error?.details?.stateChanged,
  };
}
