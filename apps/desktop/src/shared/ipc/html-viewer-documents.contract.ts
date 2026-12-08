import { defineGroup, invoke, type ClientOf } from './contract';

export interface HtmlViewerDocumentOpenOptions {
  readonly offlineInteractive?: boolean;
}

export const htmlViewerDocumentsContract = defineGroup('htmlViewerDocuments', {
  open: invoke<[html: string, options?: HtmlViewerDocumentOpenOptions], string>(),
  close: invoke<[url: string], void>(),
});

export type HtmlViewerDocumentsPort = ClientOf<typeof htmlViewerDocumentsContract>;
