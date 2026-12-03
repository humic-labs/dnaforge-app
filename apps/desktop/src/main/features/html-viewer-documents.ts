import { randomBytes } from 'node:crypto';
import { session } from 'electron';
import { handleGroup } from '../../shared/ipc-contract';
import { htmlViewerDocumentsContract } from '../../shared/ipc/html-viewer-documents.contract';
import {
  HTML_VIEWER_DOCUMENT_ORIGIN,
  HTML_VIEWER_DOCUMENT_SCHEME,
} from '../html-viewer-document-scheme';
import { RendererOwnerLifecycle } from '../renderer-owner-lifecycle';
import { buildHtmlViewerDocumentCsp } from '../security';
import type { MainFeature } from './main-feature';

const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function tokenFromDocumentUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.protocol !== `${HTML_VIEWER_DOCUMENT_SCHEME}:` || url.host !== 'document') return null;
    const token = url.pathname.slice(1);
    return TOKEN_PATTERN.test(token) ? token : null;
  } catch {
    return null;
  }
}

export class HtmlViewerDocumentRegistry {
  private readonly documents = new Map<
    string,
    { readonly html: string; readonly ownerId: number }
  >();

  constructor(
    private readonly createToken: () => string = () => randomBytes(32).toString('base64url')
  ) {}

  open(ownerId: number, html: string): string {
    if (typeof html !== 'string') throw new TypeError('An HTML viewer document must be text.');
    const token = this.createToken();
    if (!TOKEN_PATTERN.test(token) || this.documents.has(token)) {
      throw new Error('Unable to allocate an HTML viewer document.');
    }
    this.documents.set(token, { html, ownerId });
    return `${HTML_VIEWER_DOCUMENT_ORIGIN}/${token}`;
  }

  read(url: string): string | null {
    const token = tokenFromDocumentUrl(url);
    return token === null ? null : (this.documents.get(token)?.html ?? null);
  }

  close(ownerId: number, url: string): void {
    const token = tokenFromDocumentUrl(url);
    if (token !== null && this.documents.get(token)?.ownerId === ownerId) {
      this.documents.delete(token);
    }
  }

  releaseOwner(ownerId: number): void {
    for (const [token, entry] of this.documents) {
      if (entry.ownerId === ownerId) this.documents.delete(token);
    }
  }
}

export function createHtmlViewerDocumentProtocolHandler(
  registry: HtmlViewerDocumentRegistry
): (request: Request) => Promise<Response> {
  return async (request) => {
    const html = request.method === 'GET' ? registry.read(request.url) : null;
    if (html === null) {
      return new Response(null, { status: 404, headers: { 'cache-control': 'no-store' } });
    }
    return new Response(html, {
      status: 200,
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': buildHtmlViewerDocumentCsp(),
        'cross-origin-embedder-policy': 'require-corp',
        'cross-origin-resource-policy': 'cross-origin',
        'referrer-policy': 'no-referrer',
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
      },
    });
  };
}

export function registerHtmlViewerDocumentsIpc(registry: HtmlViewerDocumentRegistry): () => void {
  const owners = new RendererOwnerLifecycle((sender) => registry.releaseOwner(sender.id));
  return handleGroup(htmlViewerDocumentsContract, {
    open: async (event, html) => {
      owners.register(event.sender);
      return registry.open(event.sender.id, html);
    },
    close: async (event, url) => {
      registry.close(event.sender.id, url);
    },
  });
}

const htmlViewerDocuments = new HtmlViewerDocumentRegistry();

export const htmlViewerDocumentsFeature: MainFeature = {
  id: 'html-viewer-documents',
  prepare: () => {
    session.defaultSession.protocol.handle(
      HTML_VIEWER_DOCUMENT_SCHEME,
      createHtmlViewerDocumentProtocolHandler(htmlViewerDocuments)
    );
  },
  registerIpc: () => registerHtmlViewerDocumentsIpc(htmlViewerDocuments),
};
