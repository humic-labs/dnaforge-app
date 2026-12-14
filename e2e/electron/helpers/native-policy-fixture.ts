import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { expect, type Page } from '@playwright/test';
import type { WorkspaceSyncStoragePolicy } from '@waypoint/share-bundle';

export async function startNativePolicyFixture(
  options: {
    handleSyncRequest?: (
      request: IncomingMessage,
      response: ServerResponse,
      context: {
        path: string;
        accountId: string;
        authenticated: boolean;
        policy: WorkspaceSyncStoragePolicy;
      }
    ) => Promise<boolean>;
  } = {}
) {
  const accountId = randomUUID();
  const email = `native-preview-${accountId}@example.test`;
  const accessToken = randomBytes(32).toString('base64url');
  const code = String(randomInt(100_000, 1_000_000));
  const attemptId = randomUUID();
  const requests: {
    path: string;
    authenticated: boolean;
    revision?: number;
    fileSelectionVersion?: number;
  }[] = [];
  const flows = new Map<string, { challenge: string; emailSent: boolean }>();
  const initialPolicy: WorkspaceSyncStoragePolicy = {
    schemaVersion: 1,
    policyKey: 'native-preview-contract',
    revision: 1,
    maxFileBytes: 7 * 1024 ** 3,
    maxProjectBytes: 70 * 1024 ** 3,
    maxFiles: 2000,
    storageQuotaBytes: 140 * 1024 ** 3,
  };
  let policy = { ...initialPolicy };
  const server = createServer(async (request, response) => {
    const send = (status: number, value: unknown) => {
      response.writeHead(status, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify(value));
    };
    try {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      const path = url.pathname;
      const authenticated = request.headers.authorization === `Bearer ${accessToken}`;
      if (request.method === 'GET' && path === '/api/desktop-sync/account/storage-policy') {
        const fileSelection = url.searchParams.get('fileSelectionVersion') === '1';
        requests.push({
          path,
          authenticated,
          revision: policy.revision,
          ...(fileSelection ? { fileSelectionVersion: 1 } : {}),
        });
        send(
          authenticated ? 200 : 401,
          authenticated
            ? fileSelection
              ? {
                  schema: 'dnaforge.workspace-sync-publication-policy/v1',
                  policy,
                  fileSelection: { supportedVersion: 1, requiredVersion: 0 },
                }
              : policy
            : { error: 'unauthorized' }
        );
        return;
      }
      if (
        path.startsWith('/api/desktop-sync/') &&
        (await options.handleSyncRequest?.(request, response, {
          path,
          accountId,
          authenticated,
          policy,
        }))
      )
        return;
      if (request.method !== 'POST' || !path.startsWith('/api/desktop-auth/')) {
        send(404, { error: 'not_found' });
        return;
      }
      const chunks: Buffer[] = [];
      let bytes = 0;
      for await (const chunk of request) {
        bytes += chunk.length;
        if (bytes > 4096) {
          send(413, { error: 'request_too_large' });
          return;
        }
        chunks.push(Buffer.from(chunk));
      }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if (path === '/api/desktop-auth/start') {
        if (typeof body.flow_nonce !== 'string' || typeof body.challenge_s256 !== 'string') {
          send(400, { error: 'invalid_flow' });
          return;
        }
        flows.set(body.flow_nonce, { challenge: body.challenge_s256, emailSent: false });
        send(200, { expires_at: new Date(Date.now() + 300_000).toISOString() });
        return;
      }
      const flow = flows.get(body.flow_nonce);
      if (!flow || body.email !== email) {
        send(400, { error: 'invalid_flow' });
        return;
      }
      if (path === '/api/desktop-auth/email-start') {
        flow.emailSent = true;
        send(200, { auth_attempt_id: attemptId });
        return;
      }
      if (path === '/api/desktop-auth/email-verify') {
        if (
          !flow.emailSent ||
          body.code !== code ||
          body.auth_attempt_id !== attemptId ||
          typeof body.verifier !== 'string' ||
          createHash('sha256').update(body.verifier).digest('base64url') !== flow.challenge
        ) {
          send(400, { error: 'invalid_code_or_verifier' });
          return;
        }
        flows.delete(body.flow_nonce);
        send(200, {
          access_token: accessToken,
          refresh_token: randomBytes(32).toString('base64url'),
          expires_at: new Date(Date.now() + 3_600_000).toISOString(),
          account_id: accountId,
          desktop_session_id: randomUUID(),
          email,
        });
        return;
      }
      send(404, { error: 'not_found' });
    } catch {
      send(400, { error: 'invalid_request' });
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing local fixture address');
  return {
    origin: `http://127.0.0.1:${address.port}`,
    accountId,
    initialPolicy,
    requests,
    setPolicy(next: WorkspaceSyncStoragePolicy) {
      policy = { ...next };
    },
    async signIn(page: Page) {
      await page.getByTestId('account-button').click();
      await page.getByTestId('account-sign-in').click();
      await expect(page.getByTestId('auth-email-input')).toBeVisible();
      await page.getByTestId('auth-email-input').fill(email);
      await page.getByTestId('auth-email-submit').click();
      await expect(page.getByTestId('auth-code-input')).toBeVisible();
      await page.getByTestId('auth-code-input').fill(code);
      await page.getByTestId('auth-code-submit').click();
      await expect
        .poll(() =>
          page.evaluate(async () => {
            const session = await window.electronAPI.auth.getActiveSession();
            return session?.accountId;
          })
        )
        .toBe(accountId);
      await expect(page.getByTestId('auth-flow-host')).toBeHidden();
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error ? reject(error) : resolve()))
      );
    },
  };
}
