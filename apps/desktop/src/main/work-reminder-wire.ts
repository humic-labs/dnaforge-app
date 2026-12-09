import { workReminderViewSchema } from '../shared/work-reminder-view';
import { z } from 'zod';
const text = z.string(),
  integer = z.number().int().nonnegative();
export const workRemoteAck = z.object({
  id: text.optional(),
  url: text.url().optional(),
  secretUnavailable: z.boolean().optional(),
  bearerNotice: text.optional(),
  state: text.optional(),
  revision: integer.optional(),
  epoch: integer.optional(),
});

const view = workReminderViewSchema.shape;
export const workRemoteView = z.object({
  canManage: z.boolean().optional(),
  canWrite: z.boolean().optional(),
  dispatch: z
    .object({
      state: z.enum(['unarmed', 'hosted', 'suspended']),
      epoch: integer,
      source_account_id: text.nullable(),
      source_kind: z.enum(['local', 'hosted']).nullable(),
      source_desktop_session_id: text.nullable(),
      source_installation_id: text.nullable(),
      local_fence_id: text.nullable(),
    })
    .nullable(),
  handoffOffers: z.array(z.object({ id: text, epoch: integer })).optional(),
  consent: view.consent
    .unwrap()
    .omit({ desktop_enabled: true })
    .extend({ revision: integer })
    .nullable(),
  rules: z.array(
    view.rules.element.omit({ desktop_enabled: true }).extend({
      id: text,
      task_id: text,
      offset_ms: integer,
      generation: integer,
    })
  ),
  inbox: z.array(view.inbox.element.extend({ id: text, task_id: text, revision: integer })),
  deliveries: view.deliveries,
  subscriptions: z.array(view.subscriptions.element.extend({ id: text, generation: integer })),
});
