import { describe, expect, it } from 'vitest';
import { BUILT_IN_AGENT_PERMISSION_CATALOG } from '../../../shared/agent-permissions';
import { readAgentPermissionCatalog } from '../agent-permission-catalog';

describe('agent permission catalog', () => {
  it('returns the built-in permission catalog without probing external CLIs', async () => {
    await expect(readAgentPermissionCatalog()).resolves.toBe(BUILT_IN_AGENT_PERMISSION_CATALOG);
  });
});
