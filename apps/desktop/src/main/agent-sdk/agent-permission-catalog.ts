import {
  BUILT_IN_AGENT_PERMISSION_CATALOG,
  type AgentPermissionCatalog,
} from '../../shared/agent-permissions';

export async function readAgentPermissionCatalog(): Promise<AgentPermissionCatalog> {
  return BUILT_IN_AGENT_PERMISSION_CATALOG;
}
