// @electron-lane linux
import { isolatedSidecarTest } from './fixtures/isolated-sidecar-session';
import { expect } from '@playwright/test';
import { execFileSync } from 'node:child_process';

const TEST_API_PORT = '8088';
const TEST_SESSION_TOKEN = 'e2e262-grant-revoke-test-token';
const TEST_AGENT_IDENTITY = 'e2e262-grant-revoke-test-id';
const TEST_GRANT_CAPABILITIES = 'debug.echo';

const test = isolatedSidecarTest(TEST_API_PORT, {
  DNAFORGE_MCP_SESSION_TOKEN: TEST_SESSION_TOKEN,
  DNAFORGE_MCP_AGENT_IDENTITY: TEST_AGENT_IDENTITY,
  DNAFORGE_MCP_GRANT_CAPABILITIES: TEST_GRANT_CAPABILITIES,
});

type McpCallBody = {
  ok: boolean;
  status?: string;
  result?: unknown;
  error?: {
    code?: string;
    message?: string;
    retriable?: boolean;
    details?: Record<string, unknown>;
  };
};

async function callEcho(apiUrl: string): Promise<{ status: number; body: McpCallBody }> {
  const res = await fetch(`${apiUrl}/mcp/call`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'X-DNAForge-Session': TEST_SESSION_TOKEN,
      'X-DNAForge-Agent-Identity': TEST_AGENT_IDENTITY,
      'X-DNAForge-Agent-Capabilities': TEST_GRANT_CAPABILITIES,
    },
    body: JSON.stringify({
      name: 'echo',
      arguments: { message: 'grant-revocation-l3' },
    }),
  });
  return { status: res.status, body: (await res.json()) as McpCallBody };
}

function revokeGrantInPlace(dbPath: string): void {
  execFileSync('sqlite3', [
    dbPath,
    `UPDATE agent_identity SET revoked=1 WHERE id='${TEST_AGENT_IDENTITY}';`,
  ]);
}

test.describe('grant revocation L3', () => {
  test('flipping revoked=1 in the SQLite blocks the very next /mcp/call', async ({
    sidecarSession: { dbPath, apiUrl },
  }) => {
    test.setTimeout(120_000);

    const active = await callEcho(apiUrl);
    expect(active.status, JSON.stringify(active.body)).toBe(200);
    expect(active.body.ok).toBe(true);

    revokeGrantInPlace(dbPath);

    const revoked = await callEcho(apiUrl);
    expect(revoked.status).toBe(401);
    expect(revoked.body.ok).toBe(false);
    expect(revoked.body.error?.code).toBe('GRANT_REVOKED');
    expect(revoked.body.error?.retriable).toBe(false);
    expect(revoked.body.error?.details?.agent_identity_id).toBe(TEST_AGENT_IDENTITY);
  });
});
