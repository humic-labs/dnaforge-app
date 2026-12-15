import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { expect, type Page } from '@playwright/test';
import type { ChildProcess } from 'node:child_process';
import type {
  ObservedWorkflowEvent,
  startPackagedIngestionOutage,
} from './packaged-ingestion-outage';

interface Session {
  page: Page;
  app: { close(): Promise<void>; process(): ChildProcess | null };
}

export async function verifyPackagedAnnotationRestart(options: {
  session: Session;
  relaunch(): Promise<Session>;
  outage: Awaited<ReturnType<typeof startPackagedIngestionOutage>>;
  gbPath: string;
  canaryId: string;
  report(value: Record<string, unknown>): Promise<void>;
}) {
  const { outage, gbPath, canaryId, report } = options;
  let session = options.session;
  const errors: string[] = [];
  const receipt: Record<string, unknown> = {
    schema: 'dnaforge.packaged-scientific-offline/v1',
    synthetic: true,
    canaryId,
    applicationSource: process.env.DNAFORGE_EXPECTED_APPLICATION_SOURCE,
  };
  const completion = (event: ObservedWorkflowEvent) =>
    event.event === 'workflow_action_observed' &&
    event.properties?.workflow === 'annotation' &&
    event.properties.workflow_action === 'create' &&
    event.properties.workflow_status === 'created' &&
    event.properties.success === true;
  const observe = (page: Page) => page.on('pageerror', (error) => errors.push(error.message));
  observe(session.page);
  try {
    const canonical = statSync(gbPath).isFile()
      ? gbPath
      : join(gbPath, readdirSync(gbPath).find((name) => name.endsWith('.gb')) ?? 'missing.gb');
    const hash = () => createHash('sha256').update(readFileSync(canonical)).digest('hex');
    const before = hash();
    const cursor = outage.cursor();
    const name = `E2E3048_Offline_${canaryId.slice(0, 8)}`;
    outage.state.offline = true;
    await session.page.getByTestId('toolbar-auto-annotate').click();
    await session.page.getByTestId('add-annotation-button').click();
    await session.page.getByTestId('add-name-input').fill(name);
    await session.page.getByTestId('add-start-input').fill('12');
    await session.page.getByTestId('add-end-input').fill('20');
    await session.page.getByTestId('add-save-button').click();
    await expect(session.page.getByTestId('annotation-add-form')).toBeHidden();
    await expect.poll(() => readFileSync(canonical, 'utf8').includes(name)).toBe(true);
    const original = await outage.waitForEvent(completion, { after: cursor, timeoutMs: 15_000 });
    const actionId = original.properties?.action_id;
    expect(actionId).toMatch(/^[0-9a-f-]{36}$/i);
    const originalUuid = original.uuid ?? original.properties?.$insert_id;
    expect(originalUuid).toMatch(/^[0-9a-f-]{36}$/i);
    expect(original.properties).toMatchObject({ telemetry_actor: 'canary', is_synthetic: true });
    const saved = hash();
    expect(saved).not.toBe(before);
    receipt.originalCompletion = original;
    receipt.savedSha256 = saved;
    receipt.originalPid = session.app.process()?.pid;
    expect(receipt.originalPid).toEqual(expect.any(Number));
    expect(
      outage.records.some(
        (record) =>
          record.offline &&
          !record.forwarded &&
          record.events.some(
            (event) => completion(event) && event.properties?.action_id === actionId
          )
      )
    ).toBe(true);
    session = await options.relaunch();
    observe(session.page);
    receipt.restartedPid = session.app.process()?.pid;
    expect(receipt.restartedPid).not.toBe(receipt.originalPid);
    await session.page.waitForSelector('[data-testid="files-button"]', { timeout: 30_000 });
    const entry = session.page.locator(
      `[data-testid="file-tree-item"][data-entry-path$="${basename(gbPath)}"]`
    );
    if (!(await entry.isVisible().catch(() => false)))
      await session.page.getByTestId('files-button').click();
    await expect(entry).toBeVisible({ timeout: 15_000 });
    await entry.dblclick();
    await expect(session.page.getByTestId('sequence-viewer-container')).toBeVisible({
      timeout: 15_000,
    });
    if (!(await session.page.getByTestId('add-annotation-button').isVisible()))
      await session.page.getByTestId('toolbar-auto-annotate').click();
    await expect(session.page.getByText(name, { exact: true }).first()).toBeVisible();
    expect(hash()).toBe(saved);
    const succeeded = () =>
      outage.records
        .filter(
          (record) =>
            record.forwarded && record.responseStatus >= 200 && record.responseStatus < 300
        )
        .flatMap((record) => record.events)
        .filter((event) => completion(event) && event.properties?.action_id === actionId);
    expect(succeeded()).toHaveLength(0);
    outage.state.offline = false;
    await expect
      .poll(() => succeeded().length, { timeout: 60_000, intervals: [500, 1000, 2000] })
      .toBe(1);
    expect(succeeded()[0]).toEqual(original);
    expect(outage.errors).toEqual([]);
    expect(errors).toEqual([]);
    receipt.deliveredCompletion = succeeded()[0];
    receipt.requests = outage.records;
    await session.app.close();
    expect(succeeded()).toHaveLength(1);
    const observed = outage.records.flatMap((record) => record.events);
    expect(
      observed.filter((event) =>
        ['meaningful_activity_completed', 'telemetry_payload_rejected'].includes(event.event ?? '')
      )
    ).toEqual([]);
    expect(outage.errors).toEqual([]);
    expect(errors).toEqual([]);
    receipt.appVersion = process.env.DNAFORGE_EXPECTED_PACKAGED_VERSION;
    receipt.verdict = 'transport_passed';
    await report(receipt);
  } catch (error) {
    receipt.failure = String(error);
    receipt.requests = outage.records;
    receipt.pageErrors = errors;
    await report(receipt);
    throw error;
  }
}
