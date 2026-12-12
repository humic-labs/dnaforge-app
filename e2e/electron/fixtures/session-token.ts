import { randomUUID } from 'crypto';

export const SIDECAR_SESSION_HEADER = 'X-DNAForge-Session';

export function e2eSessionToken(): string {
  if (!process.env.DNAFORGE_MCP_SESSION_TOKEN) {
    process.env.DNAFORGE_MCP_SESSION_TOKEN = `e2e-${randomUUID()}`;
  }
  return process.env.DNAFORGE_MCP_SESSION_TOKEN;
}

export function e2eSessionHeaders(): Record<string, string> {
  return { [SIDECAR_SESSION_HEADER]: e2eSessionToken() };
}
