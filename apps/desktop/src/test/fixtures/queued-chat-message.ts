import { buildAssistantTurnRouteSnapshot } from '../../features/ai/assistant-routes';
import type { QueuedChatMessage } from '../../features/ai/orchestration/chat-store-types';
import { providerRouteFixture } from './assistant-routes';

export function queuedChatMessage(
  id: string,
  content: string,
  createdAt = Date.now()
): QueuedChatMessage {
  const routeSelection = providerRouteFixture('anthropic', 'claude-sonnet-4-6');
  return {
    id,
    content,
    createdAt,
    workspacePath: '/workspace',
    referenceIds: [],
    routeSelection,
    routeSnapshot: buildAssistantTurnRouteSnapshot(routeSelection),
  };
}
