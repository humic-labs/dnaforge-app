// @vitest-environment node
import { EventEmitter } from 'node:events';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const ipc = vi.hoisted(() => ({ handlers: new Map<string, (...args: unknown[]) => unknown>() }));
vi.mock('electron', () => ({
  session: {},
  ipcMain: {
    handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
      ipc.handlers.set(channel, handler),
    removeHandler: (channel: string) => ipc.handlers.delete(channel),
    on: vi.fn(),
    removeListener: vi.fn(),
  },
  ipcRenderer: {},
}));

import { buildHtmlViewerDocumentCsp, buildHtmlViewerOfflineInteractiveCsp } from '../security';
import {
  HtmlViewerDocumentRegistry,
  createHtmlViewerDocumentProtocolHandler,
  registerHtmlViewerDocumentsIpc,
} from './html-viewer-documents';

const REPORT =
  '<!doctype html><p id="status">waiting</p><script>status.textContent = "ran"</script>';

function renderer(id: number) {
  const mainFrame = {};
  const sender = Object.assign(new EventEmitter(), { id, mainFrame, isDestroyed: () => false });
  return { sender, event: { sender, senderFrame: mainFrame } };
}

function tokens() {
  let next = 0;
  return () => String(next++).padStart(43, 'T');
}

beforeEach(() => ipc.handlers.clear());

describe('HTML viewer documents', () => {
  it('serves an opened document with its own script policy, sandbox and embedding headers', async () => {
    const registry = new HtmlViewerDocumentRegistry(tokens());
    const url = registry.open(1, REPORT);

    const response = await createHtmlViewerDocumentProtocolHandler(registry)(new Request(url));

    expect(url).toBe(`waypoint-html-viewer://document/${'T'.repeat(42)}0`);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe(REPORT);
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(response.headers.get('content-security-policy')).toBe(buildHtmlViewerDocumentCsp());
    expect(response.headers.get('cross-origin-embedder-policy')).toBe('require-corp');
    expect(response.headers.get('cross-origin-resource-policy')).toBe('cross-origin');
  });

  it('serves nothing for unknown, closed or non-GET document requests', async () => {
    const registry = new HtmlViewerDocumentRegistry(tokens());
    const handler = createHtmlViewerDocumentProtocolHandler(registry);
    const url = registry.open(1, REPORT);

    expect((await handler(new Request(url, { method: 'POST', body: 'x' }))).status).toBe(404);
    expect(
      (await handler(new Request(`waypoint-html-viewer://document/${'X'.repeat(43)}`))).status
    ).toBe(404);
    registry.close(1, url);
    expect((await handler(new Request(url))).status).toBe(404);
  });

  it('lets only the opening renderer close a document and releases them when it is destroyed', async () => {
    const registry = new HtmlViewerDocumentRegistry(tokens());
    registerHtmlViewerDocumentsIpc(registry);
    const open = ipc.handlers.get('htmlViewerDocuments:open')!;
    const close = ipc.handlers.get('htmlViewerDocuments:close')!;
    const owner = renderer(7);
    const other = renderer(8);

    const first = (await open(owner.event, REPORT)) as string;
    const second = (await open(owner.event, '<p>second</p>')) as string;
    await close(other.event, first);
    expect(registry.read(first)).toBe(REPORT);

    await close(owner.event, first);
    expect(registry.read(first)).toBeNull();

    owner.sender.emit('destroyed');
    expect(registry.read(second)).toBeNull();
  });

  it('serves the strict offline interactive CSP only when offlineInteractive is requested', async () => {
    const registry = new HtmlViewerDocumentRegistry(tokens());
    const handler = createHtmlViewerDocumentProtocolHandler(registry);
    const standardUrl = registry.open(1, REPORT);
    const offlineUrl = registry.open(1, REPORT, { offlineInteractive: true });

    const standardResponse = await handler(new Request(standardUrl));
    const offlineResponse = await handler(new Request(offlineUrl));

    expect(registry.readEntry(standardUrl)?.offlineInteractive).toBe(false);
    expect(registry.readEntry(offlineUrl)?.offlineInteractive).toBe(true);
    expect(standardResponse.headers.get('content-security-policy')).toBe(
      buildHtmlViewerDocumentCsp()
    );
    expect(offlineResponse.headers.get('content-security-policy')).toBe(
      buildHtmlViewerOfflineInteractiveCsp()
    );
  });

  it('forwards offlineInteractive options through the IPC open handler', async () => {
    const registry = new HtmlViewerDocumentRegistry(tokens());
    registerHtmlViewerDocumentsIpc(registry);
    const open = ipc.handlers.get('htmlViewerDocuments:open')!;
    const owner = renderer(12);

    const url = (await open(owner.event, REPORT, { offlineInteractive: true })) as string;
    const response = await createHtmlViewerDocumentProtocolHandler(registry)(new Request(url));

    expect(registry.read(url)).toBe(REPORT);
    expect(response.headers.get('content-security-policy')).toBe(
      buildHtmlViewerOfflineInteractiveCsp()
    );
  });
});
