export const HTML_VIEWER_DOCUMENT_SCHEME = 'waypoint-html-viewer';
export const HTML_VIEWER_DOCUMENT_ORIGIN = `${HTML_VIEWER_DOCUMENT_SCHEME}://document`;

export function isHtmlViewerDocumentUrl(url: string): boolean {
  return url.startsWith(`${HTML_VIEWER_DOCUMENT_SCHEME}:`);
}
