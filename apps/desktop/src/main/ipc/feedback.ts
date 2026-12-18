import { handleGroup } from '../../shared/ipc-contract';
import { feedbackContract } from '../../shared/ipc/feedback.contract';
import { app } from 'electron';
import { getInstallId, getDurableInstallId } from '../install-id';

import type {
  FeedbackPayload,
  FeedbackResult,
  FeedbackTelemetryOrigin,
  FeedbackReceipt,
} from '../../shared/feedback';
import {
  cancelFeedback,
  drainFeedback,
  submitFeedback,
  configureFeedbackTelemetry,
  replayFeedbackTelemetry,
} from '../feedback-queue';
import { contactEndpoint, submitContact } from '../contact-permission';
import { isCommunityBuild } from '../distribution';

export { getInstallId, getDurableInstallId, readPersistedInstallId } from '../install-id';

const DEFAULT_FEEDBACK_URL = 'https://dnaforge.com/api/feedback';

export function sendFeedback(
  payload: FeedbackPayload,
  feedbackUrl: string,
  appDataPath: string
): Promise<FeedbackResult> {
  return submitFeedback(payload, feedbackUrl, appDataPath, () => getInstallId(appDataPath));
}

export function flushPendingFeedback(feedbackUrl: string, appDataPath: string): Promise<void> {
  return drainFeedback(feedbackUrl, appDataPath);
}

export function registerFeedbackHandlers(metrics?: {
  captureOrigin(): FeedbackTelemetryOrigin | null;
  record(receipt: FeedbackReceipt, readCommitted?: () => FeedbackReceipt | null): boolean | void;
}): () => void {
  configureFeedbackTelemetry(metrics ?? null);
  if (isCommunityBuild()) {
    handleGroup(feedbackContract, {
      contactProfile: async () => null,
      submitContact: async () => false,
      send: async (): Promise<FeedbackResult> => ({ success: false, error: 'service_unavailable' }),
      cancel: (_event, id) => cancelFeedback(app.getPath('userData'), id),
    });
    return () => undefined;
  }
  const feedbackUrl = process.env['FEEDBACK_URL'] || DEFAULT_FEEDBACK_URL;
  handleGroup(feedbackContract, {
    contactProfile: async () =>
      contactEndpoint() ? getDurableInstallId(app.getPath('userData')) : null,
    submitContact: (_event, input) =>
      submitContact(input, getDurableInstallId(app.getPath('userData'))),
    send: (_event, payload) => sendFeedback(payload, feedbackUrl, app.getPath('userData')),
    cancel: (_event, id) => cancelFeedback(app.getPath('userData'), id),
  });

  void flushPendingFeedback(feedbackUrl, app.getPath('userData'));

  return () => replayFeedbackTelemetry(app.getPath('userData'));
}
