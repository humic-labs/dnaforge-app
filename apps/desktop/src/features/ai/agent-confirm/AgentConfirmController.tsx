import { useEffect } from 'react';

import { platform } from '../../../platform';
import {
  selectPendingApplicationPrompt,
  useApprovalPromptQueueStore,
} from './approval-prompt-queue';
import { SafeAgentApprovalDialog } from '../../../components/SafeAgentApprovalDialog';

export function AgentConfirmController() {
  const enqueueDestructive = useApprovalPromptQueueStore((state) => state.enqueueDestructive);
  const enqueueUserInput = useApprovalPromptQueueStore((state) => state.enqueueUserInput);
  const remove = useApprovalPromptQueueStore((state) => state.remove);
  const userInput = useApprovalPromptQueueStore((state) =>
    selectPendingApplicationPrompt(state.queue)
  );

  useEffect(() => {
    const confirm = platform().agentConfirm;
    if (!confirm?.onRequest) return;
    const unsubscribeRequest = confirm.onRequest((incoming) => {
      enqueueDestructive(incoming);
    });
    const unsubscribeCancel =
      confirm.onCancel?.((requestId) => {
        const entry = useApprovalPromptQueueStore.getState().byRequestId[requestId];
        if (entry?.kind === 'destructive') remove(requestId);
      }) ?? (() => {});
    const unsubscribeUserInputRequest =
      confirm.onUserInputRequest?.((incoming) => {
        enqueueUserInput(incoming);
      }) ?? (() => {});
    const unsubscribeUserInputCancel =
      confirm.onUserInputCancel?.((requestId) => {
        const entry = useApprovalPromptQueueStore.getState().byRequestId[requestId];
        if (entry?.kind === 'user-input') remove(requestId);
      }) ?? (() => {});
    return () => {
      unsubscribeRequest();
      unsubscribeCancel();
      unsubscribeUserInputRequest();
      unsubscribeUserInputCancel();
    };
  }, [enqueueDestructive, enqueueUserInput, remove]);

  if (!userInput) return null;
  const question = userInput.questions[0];
  if (!question) return null;
  const respond = (allow: boolean) => {
    const current = useApprovalPromptQueueStore.getState().byRequestId[userInput.requestId];
    if (!current || current.kind !== 'user-input') return;
    platform().agentConfirm.respondUserInput?.(userInput.requestId, {
      outcome: allow ? 'submitted' : 'cancelled',
      answers: allow ? { [question.id]: { selectedOptionIds: ['confirm'] } } : {},
    });
    remove(userInput.requestId);
  };
  return (
    <SafeAgentApprovalDialog
      key={userInput.requestId}
      title={question.header}
      body={<p className="whitespace-pre-line text-sm text-fg-muted">{question.prompt}</p>}
      allowLabel="Continue once"
      denyLabel="Cancel"
      onAllow={() => respond(true)}
      onDeny={() => respond(false)}
      testId="administration-approval"
      allowTestId="administration-approval-confirm"
      denyTestId="administration-approval-cancel"
    />
  );
}
