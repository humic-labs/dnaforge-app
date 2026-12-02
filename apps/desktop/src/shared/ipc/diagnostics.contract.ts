import { defineGroup, send } from './contract';

export const diagnosticsContract = defineGroup(
  'diagnostics',
  {
    reportRendererError: send<
      [payload: { errorClass: string; source: 'error' | 'unhandledrejection' }]
    >().channel('diagnostics:renderer-error'),
    sendBreadcrumbs: send<[lines: string[]]>().channel('diagnostics:breadcrumbs'),
  },
  { mount: 'root' }
);
