// @electron-lane linux
import { jsonAttachment } from '../helpers/test-attachments';
import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, readdirSync, statSync } from 'node:fs';
import http from 'node:http';
import { join } from 'node:path';
import type { Page } from '@playwright/test';
import {
  expect,
  nativeWorkflowPrivacy,
  test as base,
  workflowConsent,
  type WorkflowCollector,
  type WorkflowEvent,
} from './helpers/native-workflow-telemetry';
import { isQualifyingMeaningfulActivity } from '../../apps/desktop/src/shared/meaningful-activity.generated';
import type { DesktopTestWindow } from '../helpers/desktop-test-window';

type WireEvent = WorkflowEvent & Record<string, unknown>;
type WireRequest = { responseStatus: number; events: Array<{ value: WireEvent }> };
type Receiver = WorkflowCollector & {
  rateLimitNext(count: number): void;
  waitForEvent(
    predicate: (event: WireEvent) => boolean,
    options: { after: number; timeoutMs: number }
  ): Promise<WireEvent>;
  requestsSince(after: number): WireRequest[];
};
type Outage = { offline: boolean; pending: number; requests: unknown[]; protocolErrors: string[] };
const outages = new WeakMap<WorkflowCollector, Outage>();
const ingestionPaths = new Set(['/e/', '/i/v0/e/', '/s/', '/batch/']);
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

const test = base.extend<{ ingestionOutage: Outage }>({
  workflowCollector: async ({ workflowCollector }, use, testInfo) => {
    const receiver = workflowCollector as Receiver;
    const upstream = new URL(receiver.url);
    const state: Outage = { offline: false, pending: 0, requests: [], protocolErrors: [] };
    const sockets = new Set<import('node:net').Socket>();
    const previousHost = process.env.POSTHOG_HOST;
    const previousUrl = receiver.url;
    const server = http.createServer((request, response) => {
      state.pending += 1;
      void (async () => {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(Buffer.from(chunk));
        const raw = Buffer.concat(chunks);
        const requestUrl = new URL(request.url ?? '/', upstream);
        const disconnected =
          state.offline && request.method === 'POST' && ingestionPaths.has(requestUrl.pathname);
        if (disconnected) receiver.rateLimitNext(1);
        const reply = await new Promise<{
          status: number;
          headers: http.IncomingHttpHeaders;
          body: Buffer;
        }>((resolve, reject) => {
          const outgoing = http.request(
            requestUrl,
            {
              method: request.method,
              headers: { ...request.headers, host: upstream.host },
            },
            (incoming) => {
              const body: Buffer[] = [];
              incoming.on('data', (chunk) => body.push(Buffer.from(chunk)));
              incoming.on('end', () =>
                resolve({
                  status: incoming.statusCode ?? 502,
                  headers: incoming.headers,
                  body: Buffer.concat(body),
                })
              );
              incoming.on('error', reject);
            }
          );
          outgoing.on('error', reject);
          outgoing.end(raw);
        });
        const record = {
          at: new Date().toISOString(),
          method: request.method,
          path: requestUrl.pathname,
          disconnected,
          receiverStatus: reply.status,
          rawSha256: digest(raw),
        };
        state.requests.push(record);
        appendFileSync(
          testInfo.outputPath('ingestion-outage.jsonl'),
          JSON.stringify(record) + '\n'
        );
        if (disconnected) {
          if (reply.status !== 429)
            state.protocolErrors.push('Failed observer request had status ' + reply.status);
          response.destroy();
        } else {
          response.writeHead(reply.status, reply.headers);
          response.end(reply.body);
        }
      })()
        .catch((error) => {
          state.protocolErrors.push(String(error));
          response.destroy(error instanceof Error ? error : undefined);
        })
        .finally(() => {
          state.pending -= 1;
        });
    });
    server.on('connection', (socket) => {
      sockets.add(socket);
      socket.once('close', () => sockets.delete(socket));
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('No owned ingestion proxy address');
    receiver.url = 'http://127.0.0.1:' + address.port;
    process.env.POSTHOG_HOST = receiver.url;
    outages.set(receiver, state);
    try {
      await use(receiver);
    } finally {
      receiver.url = previousUrl;
      if (previousHost === undefined) delete process.env.POSTHOG_HOST;
      else process.env.POSTHOG_HOST = previousHost;
      await new Promise<void>((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        for (const socket of sockets) socket.destroy();
      });
    }
  },
  ingestionOutage: async ({ workflowCollector }, use) => {
    const state = outages.get(workflowCollector);
    if (!state) throw new Error('Ingestion outage fixture is not owned');
    await use(state);
  },
});

test.use({ startupMode: 'production-empty' });
const completion = (event: WorkflowEvent) =>
  event.event === 'workflow_action_observed' &&
  event.properties?.workflow === 'annotation' &&
  event.properties?.workflow_action === 'create' &&
  event.properties?.action_phase === 'commit' &&
  event.properties?.workflow_status === 'created' &&
  event.properties?.success === true;

function biologicalFile(path: string): string {
  if (statSync(path).isFile()) return path;
  const candidates = readdirSync(path).filter((name) => name.endsWith('.gb'));
  if (candidates.length !== 1)
    throw new Error('Native package must have one canonical GenBank file');
  return join(path, candidates[0]);
}

async function createAnnotation(page: Page, name: string): Promise<void> {
  if (!(await page.getByTestId('add-annotation-button').isVisible())) {
    await page.getByTestId('toolbar-auto-annotate').click();
  }
  await expect(page.getByTestId('add-annotation-button')).toBeVisible();
  await page.getByTestId('add-annotation-button').click();
  await page.getByTestId('add-name-input').fill(name);
  await page.getByTestId('add-start-input').fill('12');
  await page.getByTestId('add-end-input').fill('20');
  await page.getByTestId('add-save-button').click();
  await expect(page.getByTestId('annotation-add-form')).toBeHidden();
}

test('a saved annotation completion survives unavailable ingestion and a native restart', async ({
  electronApp,
  relaunchElectron,
  workflowCollector,
  ingestionOutage,
  workspace,
  userDataProfile,
}, testInfo) => {
  test.setTimeout(180_000);
  const receiver = workflowCollector as Receiver;
  const pageErrors: string[] = [];
  const observe = (page: Page) => page.on('pageerror', (error) => pageErrors.push(error.message));
  const receipt: Record<string, unknown> = { synthetic: true, shippedArtifact: false };
  let primaryFailure: unknown;
  try {
    let page = await electronApp.firstWindow();
    observe(page);
    await page.waitForSelector('[data-testid="files-button"]', { timeout: 20_000 });
    await workflowConsent(page);
    const imported = await page.evaluate(async (sourcePath) => {
      const w = window as unknown as DesktopTestWindow;
      const project = await w.electronAPI!.workspace.createEmptyWorkspace({
        name: 'Offline telemetry audit',
      });
      await w.__test.mountFolderInPlace(project.rootPath);
      if (!w.__test.getWorkspaceRootPaths().includes(project.rootPath))
        throw new Error('Native project was not mounted');
      const content = new TextDecoder().decode(await w.electronAPI!.fs.readFile(sourcePath));
      const result = await w.electronAPI!.workspace.importSequenceFromContent({
        targetRoot: project.rootPath,
        relativePath: 'offline-audit.gb',
        content,
        collisionPolicy: 'refuse',
      });
      if (result.kind !== 'imported' || result.packageProductPaths.length !== 1)
        throw new Error('Native fixture import failed');
      await new Promise<void>((resolve, reject) => {
        const cleanup = () => {
          window.removeEventListener('waypoint:workspace-reconciled', onReconciled);
          window.clearTimeout(timeout);
        };
        const onReconciled = (event: Event) => {
          if ((event as CustomEvent).detail?.workspaceRoot !== project.rootPath) return;
          cleanup();
          resolve();
        };
        const timeout = window.setTimeout(() => {
          cleanup();
          reject(new Error(`Workspace reconcile did not complete for ${project.rootPath}`));
        }, 30_000);
        window.addEventListener('waypoint:workspace-reconciled', onReconciled);
        window.dispatchEvent(
          new CustomEvent('waypoint:workspace-files-changed', {
            detail: { workspaceRoot: project.rootPath },
          })
        );
      });
      await w.__test.waitForWorkspaceReconcileIdle(project.rootPath);
      const productPath = result.packageProductPaths[0];
      const opened = await w.__test.openFileAndGetDocument(productPath);
      if (!opened) throw new Error('Imported sequence did not open');
      return {
        projectRoot: project.rootPath as string,
        productPath: productPath as string,
        documentId: opened.documentId as string,
      };
    }, workspace.gbFile);
    await expect(page.getByTestId('sequence-viewer-container').first()).toBeVisible();
    await expect(page.getByText('Read Only', { exact: true })).toHaveCount(0);
    const initialAnnotationName = 'E2E3771_Initial_Annotation';
    const annotationName = 'E2E3771_Offline_Annotation';
    const onlineAnnotationName = 'E2E3771_Online_Annotation';
    const canonicalPath = biologicalFile(imported.productPath);
    receipt.imported = imported;
    receipt.canonicalPath = canonicalPath;
    receipt.importSha256 = digest(readFileSync(canonicalPath));
    await nativeWorkflowPrivacy(receiver, [
      workspace.dir,
      userDataProfile.path,
      imported.projectRoot,
      imported.productPath,
      canonicalPath,
      initialAnnotationName,
      annotationName,
      onlineAnnotationName,
    ]);
    const initialCursor = receiver.cursor();
    await createAnnotation(page, initialAnnotationName);
    await expect
      .poll(() => readFileSync(canonicalPath, 'utf8').includes(initialAnnotationName))
      .toBe(true);
    receipt.initialOnlineCompletion = await receiver.waitForAcceptedEvent(completion, {
      after: initialCursor,
      timeoutMs: 15_000,
    });
    expect((receipt.initialOnlineCompletion as WorkflowEvent).properties).toMatchObject({
      success: true,
      telemetry_actor: 'canary',
      is_synthetic: true,
    });
    await receiver.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });
    await expect.poll(() => ingestionOutage.pending).toBe(0);
    const initialBytes = readFileSync(canonicalPath);
    receipt.initialSha256 = digest(initialBytes);
    const cursor = receiver.cursor();
    receipt.offlineCursor = cursor;
    ingestionOutage.offline = true;
    await createAnnotation(page, annotationName);
    await expect
      .poll(() => readFileSync(canonicalPath, 'utf8').includes(annotationName))
      .toBe(true);
    const savedBytes = readFileSync(canonicalPath);
    receipt.savedSha256 = digest(savedBytes);
    expect(digest(savedBytes)).not.toBe(digest(initialBytes));
    const original = await receiver.waitForEvent(completion, { after: cursor, timeoutMs: 15_000 });
    receipt.originalCompletion = original;
    expect(original.properties).toMatchObject({
      workflow: 'annotation',
      workflow_action: 'create',
      workflow_status: 'created',
      success: true,
      telemetry_actor: 'canary',
      is_synthetic: true,
    });
    const properties = original.properties!;
    expect(
      isQualifyingMeaningfulActivity({
        workflow: String(properties.workflow),
        action: String(properties.workflow_action),
        status: String(properties.workflow_status),
        success: properties.success === true,
        ...(typeof properties.value_delivered === 'boolean'
          ? { valueDelivered: properties.value_delivered }
          : {}),
        ...(typeof properties.usable_result === 'boolean'
          ? { usableResult: properties.usable_result }
          : {}),
        ...(typeof properties.selected_count === 'number'
          ? { selectedCount: properties.selected_count }
          : {}),
      })
    ).toBe(true);
    expect(
      receiver
        .requestsSince(cursor)
        .some(
          (request) =>
            request.responseStatus === 429 &&
            request.events.some((event) => completion(event.value))
        )
    ).toBe(true);
    expect(
      receiver
        .requestsSince(cursor)
        .filter((request) => request.responseStatus >= 200 && request.responseStatus < 300)
        .flatMap((request) => request.events)
        .filter((event) => completion(event.value))
    ).toHaveLength(0);
    const oldProcess = electronApp.process();
    receipt.originalPid = oldProcess.pid;
    const restartCursor = receiver.cursor();
    const reopened = await relaunchElectron(undefined, 'app');
    expect(oldProcess.exitCode).toBe(0);
    expect(oldProcess.signalCode).toBeNull();
    expect(reopened.process().pid).not.toBe(oldProcess.pid);
    receipt.restartedPid = reopened.process().pid;
    page = await reopened.firstWindow();
    observe(page);
    await page.waitForSelector('[data-testid="files-button"]', { timeout: 20_000 });
    const reopenedDocument = await page.evaluate(async ({ projectRoot, productPath }) => {
      const w = window as unknown as DesktopTestWindow;
      await w.__test.mountFolderInPlace(projectRoot);
      await w.__test.waitForWorkspaceReconcileIdle(projectRoot);
      const opened = await w.__test.openFileAndGetDocument(productPath);
      if (!opened) throw new Error('Restarted native sequence did not open');
      return { tabId: opened.tabId as string, documentId: opened.documentId as string };
    }, imported);
    receipt.reopenedDocument = reopenedDocument;
    receipt.restoredSha256 = digest(readFileSync(canonicalPath));
    expect(receipt.restoredSha256).toBe(digest(savedBytes));
    await expect(page.getByTestId('sequence-viewer-container').first()).toBeVisible();
    const restoredAnnotations = () =>
      page.evaluate(
        (documentId) =>
          window.__test!.getSequenceStore().getSequence(documentId)?.annotations ?? [],
        reopenedDocument.documentId
      );
    await expect
      .poll(
        async () =>
          (await restoredAnnotations()).filter((annotation) => annotation.name === annotationName)
            .length
      )
      .toBe(1);
    receipt.restoredAnnotation = (await restoredAnnotations()).find(
      (annotation) => annotation.name === annotationName
    );
    if (!(await page.getByTestId('add-annotation-button').isVisible())) {
      await page.getByTestId('toolbar-auto-annotate').click();
    }
    await expect(page.getByText(annotationName, { exact: true })).toBeVisible();
    await receiver.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });
    await expect.poll(() => ingestionOutage.pending).toBe(0);
    ingestionOutage.offline = false;
    receipt.ingestionRestoredAt = new Date().toISOString();
    const onlineCursor = receiver.cursor();
    await createAnnotation(page, onlineAnnotationName);
    await expect
      .poll(() => readFileSync(canonicalPath, 'utf8').includes(onlineAnnotationName))
      .toBe(true);
    const fresh = await receiver.waitForAcceptedEvent(
      (event) => completion(event) && event.properties?.action_id !== properties.action_id,
      { after: onlineCursor, timeoutMs: 15_000 }
    );
    receipt.freshOnlineCompletion = fresh;
    expect(fresh.properties).toMatchObject({
      workflow_status: 'created',
      success: true,
      telemetry_actor: 'canary',
      is_synthetic: true,
    });
    const delivered = await receiver.waitForAcceptedEvent(
      (event) => completion(event) && event.properties?.action_id === properties.action_id,
      { after: restartCursor, timeoutMs: 15_000 }
    );
    receipt.deliveredCompletion = delivered;
    expect(delivered).toEqual(original);
    await receiver.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });
    expect(
      receiver
        .requestsSince(restartCursor)
        .filter((request) => request.responseStatus >= 200 && request.responseStatus < 300)
        .flatMap((request) => request.events)
        .filter(
          (event) =>
            completion(event.value) && event.value.properties?.action_id === properties.action_id
        )
    ).toHaveLength(1);
    expect(
      receiver
        .eventsSince(initialCursor)
        .filter((event) => event.event === 'meaningful_activity_completed')
    ).toHaveLength(0);
    expect(
      receiver
        .eventsSince(initialCursor)
        .filter(
          (event) =>
            event.event === 'telemetry_payload_rejected' &&
            event.properties?.rejected_event === 'workflow_action_observed'
        )
    ).toHaveLength(0);
    expect(ingestionOutage.protocolErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  } catch (error) {
    primaryFailure = error;
    receipt.failure = String(error);
  }
  receipt.pageErrors = pageErrors;
  receipt.proxyRequests = ingestionOutage.requests;
  receipt.proxyProtocolErrors = ingestionOutage.protocolErrors;
  await testInfo.attach('scientific-offline-native-receipt', jsonAttachment(receipt));
  if (primaryFailure) throw primaryFailure;
});
