import { session, webContents } from 'electron';
import { createSidecarRequestHeaderHandler } from '../../../apps/desktop/src/main/compute/credential-injection';
import {
  isTrustedSidecarRequestOwner,
  SIDECAR_AUTH_REQUEST_FILTER,
} from '../../../apps/desktop/src/main/sidecar-request-auth';
import { SidecarSessionAuthority } from '../../../apps/desktop/src/main/sidecar-session-authority';

function installedRendererUrl(webContentsId: number): string | null {
  const owner = webContents.fromId(webContentsId);
  if (!owner || owner.isDestroyed()) return null;
  return owner.mainFrame.url || owner.getURL() || null;
}

export interface CredentialBoundaryFixture {
  reads: string[];
  failures: string[];
  delayNextRead(): void;
  releaseRead(): void;
  restart(): void;
  revokeOwner(): void;
  restore(): void;
}

export function installCredentialBoundaryFixture(
  sidecar: string,
  webContentsId: number
): CredentialBoundaryFixture {
  const authority = new SidecarSessionAuthority({ initialToken: 'nonfunctional-session-sentinel' });
  authority.markReady(authority.snapshot().generation);
  const trustedRendererUrl = installedRendererUrl(webContentsId);
  let trustedId: number | null = webContentsId;
  let delayRead = false;
  let releaseRead: (() => void) | undefined;
  const fixture: CredentialBoundaryFixture = {
    reads: [],
    failures: [],
    delayNextRead() {
      delayRead = true;
    },
    releaseRead() {
      releaseRead?.();
      releaseRead = undefined;
    },
    restart() {
      authority.markRestarting();
      const next = authority.prepareManagedSpawn('respawn');
      authority.markReady(next.generation);
    },
    revokeOwner() {
      trustedId = null;
    },
    restore() {
      trustedId = webContentsId;
      authority.markReady(authority.snapshot().generation);
    },
  };
  session.defaultSession.webRequest.onBeforeSendHeaders(
    SIDECAR_AUTH_REQUEST_FILTER,
    createSidecarRequestHeaderHandler({
      isTrustedOwner: (details) =>
        isTrustedSidecarRequestOwner(details, trustedId, trustedRendererUrl),
      getSidecarBaseUrl: () => sidecar,
      authority,
      readCredential: async (provider) => {
        fixture.reads.push(provider);
        if (delayRead) {
          delayRead = false;
          await new Promise<void>((resolve) => {
            releaseRead = resolve;
          });
        }
        return 'nonfunctional-compute-sentinel';
      },
      onError: (_error, stage) => {
        fixture.failures.push(stage);
      },
    })
  );
  return fixture;
}
