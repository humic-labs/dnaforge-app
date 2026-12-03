import { defineGroup, invoke, type ClientOf } from './contract';

export const htmlViewerDocumentsContract = defineGroup('htmlViewerDocuments', {
  open: invoke<[html: string], string>(),
  close: invoke<[url: string], void>(),
});

export type HtmlViewerDocumentsPort = ClientOf<typeof htmlViewerDocumentsContract>;
