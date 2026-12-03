import { useApprovalPromptQueueStore } from './approval-prompt-queue';

export function AgentWaitingBadge() {
  const waiting = useApprovalPromptQueueStore((state) => state.queue.length > 0);
  if (!waiting) return null;
  return (
    <span
      role="status"
      aria-label="An agent is waiting for your answer"
      title="An agent is waiting for your answer"
      className="ml-1 inline-block h-2 w-2 flex-shrink-0 rounded-full bg-amber-500"
      data-testid="agent-waiting-badge"
    />
  );
}
