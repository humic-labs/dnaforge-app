import { isQualifyingMeaningfulActivity } from '../shared/meaningful-activity.generated';
import type { WorkflowActionInput } from '../shared/workflow-operation';
import type { ContactActivity } from '../shared/ipc/feedback.contract';

type Listener = (actionId: string) => void;
const listeners = new Set<Listener>();

export function onContactActivity(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function observeContactActivity(input: WorkflowActionInput, actionId: string): void {
  if (
    !listeners.size ||
    input.initiator === 'system' ||
    input.workflowOrigin === 'projection' ||
    input.recordWriteStatus === 'existing' ||
    input.agentToolName ||
    !isQualifyingMeaningfulActivity({ ...input, success: true, status: input.status ?? 'success' })
  )
    return;
  for (const listener of listeners) listener(actionId);
}

export function observeInvitation(
  key: string,
  show: (summary: ContactActivity) => void
): () => void {
  const seen = new Set<string>();
  const read = (): ContactActivity | null => {
    const raw = localStorage.getItem(key);
    if (raw === 'closed') return null;
    return raw ? JSON.parse(raw) : { days: 0, actions: 0, lastActiveAt: '' };
  };
  const initial = read();
  if (!initial) return () => {};
  if (initial.days >= 2) show(initial);
  return onContactActivity((id) => {
    if (seen.has(id)) return;
    try {
      const activity = read();
      if (!activity) return;
      const now = new Date();
      const last = new Date(activity.lastActiveAt);
      if (now < last) return;
      if (last.toDateString() !== now.toDateString()) activity.days++;
      activity.actions++;
      activity.lastActiveAt = now.toISOString();
      localStorage.setItem(key, JSON.stringify(activity));
      if (seen.size >= 1024) seen.clear();
      seen.add(id);
      if (activity.days >= 2) show(activity);
    } catch {
      return;
    }
  });
}
