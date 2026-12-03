import { sha256Hex } from './sha256-sync';

export function alignmentQueryId(sessionId: string, queryPath: string): string {
  const canonical = JSON.stringify({ contract: 1, sessionId, queryPath });
  return `pairwise-query:${sha256Hex(canonical)}`;
}
