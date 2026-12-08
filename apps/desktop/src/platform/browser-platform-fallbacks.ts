import type { PlatformBridge } from './types';
import { desktopUnavailable } from './unavailable-bridge';

export function createBrowserPlatformFallbacks() {
  return {
    hostedAi: {
      readIncludedAllowance: async () => ({ status: 'unavailable', code: 'not_configured' }),
    },
    molecularCatalog: {
      register: async () =>
        desktopUnavailable('The shared structure catalog requires the desktop app.'),
      list: async () => [],
      load: async () =>
        desktopUnavailable('The shared structure catalog requires the desktop app.'),
    },
    administration: {
      execute: async () => ({
        kind: 'failed',
        code: 'ADMINISTRATION_UNAVAILABLE',
        message: 'Native administration is unavailable in this runtime.',
        stateChanged: false,
      }),
      onChanged: () => () => {},
    },
    app: {
      reportDirtyState: () => undefined,
      saveAllDone: () => undefined,
    },
    workspaceMutations: { onLifecycle: () => () => undefined },
    agentTools: {
      onCall: () => () => undefined,
      onCancel: () => () => undefined,
      respond: () => undefined,
    },
    largeFileImportDialog: {
      onRequest: () => () => undefined,
      onCancel: () => () => undefined,
      respond: () => undefined,
    },
    conversationLedger: {
      appendEvent: async () => ({ ok: false, event: null }),
      unlinkConversation: async () => ({ ok: true }),
    },
    analytics: {
      getRuntimeConfig: async () => null,
      writeTableNotebookReceipt: async () => false,
      getOptIn: async () => false,
      persistConsent: async () => undefined,
      syncContext: async () => ({
        accepted: false,
        authority: {
          actorKind: 'unknown',
          executionMode: 'interactive',
          impersonated: false,
        },
      }),
      setConsent: async () => undefined,
    },
  } satisfies Partial<PlatformBridge>;
}

export function createBrowserFastaFallbacks() {
  return {
    assertCanonicalSequenceSource: async () =>
      desktopUnavailable(
        'FASTA_KIND_UNSUPPORTED: Canonical FASTA source authority requires Electron.'
      ),
    getFastaKindReadAuthority: async () =>
      desktopUnavailable('FASTA_KIND_UNSUPPORTED: Native FASTA kind authority requires Electron.'),
    getFastaKindAuthority: async () =>
      desktopUnavailable('FASTA_KIND_UNSUPPORTED: Native FASTA kind inspection requires Electron.'),
    classifyFasta: async () =>
      desktopUnavailable('FASTA_KIND_UNSUPPORTED: Native FASTA classification requires Electron.'),
  } satisfies Partial<PlatformBridge['db']>;
}

export function createBrowserComputeProviderFallbacks(providerMessage: string) {
  return {
    recoverLegacyResult: async () =>
      desktopUnavailable('Compute recovery is only available in the desktop app.'),
    listProviders: async () => [],
    installManifest: async () => ({
      ok: false,
      kind: 'sidecar_unavailable',
      message: 'Custom compute endpoints are only available in the desktop app.',
    }),
    removeCustomProvider: async () => ({
      ok: false,
      kind: 'not_found',
      message: 'Custom compute endpoints are only available in the desktop app.',
    }),
    connect: async () => ({
      ok: false,
      kind: 'sidecar_unavailable',
      message: providerMessage,
    }),
    test: async () => ({
      ok: false,
      kind: 'sidecar_unavailable',
      message: providerMessage,
    }),
    disconnect: async (providerId) => ({ ok: true, providerId, removed: false }),
  } satisfies Partial<PlatformBridge['compute']>;
}
