import { ASSEMBLY_ANNOTATION_SCENE_RESOURCE_SCHEME } from '../shared/indexed-genome';
import { HTML_VIEWER_DOCUMENT_SCHEME } from './html-viewer-document-scheme';

export function registerPrivilegedSchemes(
  protocolApi: Pick<Electron.Protocol, 'registerSchemesAsPrivileged'>
): void {
  protocolApi.registerSchemesAsPrivileged([
    {
      scheme: ASSEMBLY_ANNOTATION_SCENE_RESOURCE_SCHEME,
      privileges: {
        standard: true,
        secure: true,
        supportFetchAPI: true,
        corsEnabled: true,
        stream: true,
      },
    },
    {
      scheme: HTML_VIEWER_DOCUMENT_SCHEME,
      privileges: { standard: true, secure: true },
    },
  ]);
}
