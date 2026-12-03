// @vitest-environment node
import { expect, it, vi } from 'vitest';
import { ASSEMBLY_ANNOTATION_SCENE_RESOURCE_SCHEME } from '../shared/indexed-genome';
import { HTML_VIEWER_DOCUMENT_SCHEME } from './html-viewer-document-scheme';
import { registerPrivilegedSchemes } from './privileged-schemes';

it('registers every custom scheme in the single call Electron allows', () => {
  const registerSchemesAsPrivileged = vi.fn();

  registerPrivilegedSchemes({ registerSchemesAsPrivileged });

  expect(registerSchemesAsPrivileged).toHaveBeenCalledTimes(1);
  expect(registerSchemesAsPrivileged.mock.calls[0][0]).toEqual([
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
    { scheme: HTML_VIEWER_DOCUMENT_SCHEME, privileges: { standard: true, secure: true } },
  ]);
});
