import type { FeedbackPayload, FeedbackResult } from '../feedback';
import { defineGroup, invoke, type ClientOf } from './contract';

export type ContactActivity = { days: number; actions: number; lastActiveAt: string };
export type ContactSubmission = {
  installationId: string;
  accountId: string | null;
  email: string;
} & ({ consent: true; activity: ContactActivity } | { code: string });

export const feedbackContract = defineGroup('feedback', {
  contactProfile: invoke<[], string | null>(),
  submitContact: invoke<[submission: ContactSubmission], boolean>(),
  send: invoke<[payload: FeedbackPayload], FeedbackResult>(),
  cancel: invoke<[id: string], FeedbackResult>(),
});

export type FeedbackPort = ClientOf<typeof feedbackContract>;
