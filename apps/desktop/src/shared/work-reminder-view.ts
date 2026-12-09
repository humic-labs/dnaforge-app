import { z } from 'zod';

export const workTaskRecordIdSchema = z.string().min(1).max(200);
export const workReminderViewSchema = z
  .object({
    authority: z.enum(['local', 'fenced', 'hosted', 'unarmed', 'suspended']),
    scope: z.enum(['local', 'shared']),
    available: z.boolean(),
    epoch: z.number(),
    canOfferHandoff: z.boolean().optional(),
    canAcceptHandoff: z.boolean().optional(),
    pendingHandoff: z
      .object({ requestId: workTaskRecordIdSchema, expectedEpoch: z.number() })
      .strict()
      .optional(),
    offers: z.array(z.object({ id: workTaskRecordIdSchema, epoch: z.number() }).strict()).optional(),
    consent: z
      .object({
        inbox_enabled: z.boolean(),
        desktop_enabled: z.boolean().optional(),
        email_enabled: z.boolean(),
        revision: z.number(),
      })
      .nullable(),
    rules: z.array(
      z.object({
        id: workTaskRecordIdSchema,
        task_id: workTaskRecordIdSchema,
        role: z.enum(['start', 'deadline']),
        offset_ms: z.number(),
        day_time: z.string().nullable(),
        day_fold: z.enum(['earlier', 'later']),
        generation: z.number(),
        state: z.enum(['armed', 'retired']),
        email_enabled: z.boolean(),
        desktop_enabled: z.boolean().optional(),
      })
    ),
    inbox: z.array(
      z.object({
        id: workTaskRecordIdSchema,
        effect_key: z.string(),
        task_id: workTaskRecordIdSchema,
        state: z.enum(['unread', 'read', 'snoozed', 'dismissed']),
        revision: z.number(),
        wake_at: z.string().nullable(),
        created_at: z.string(),
        sourceCurrent: z.boolean(),
      })
    ),
    deliveries: z.array(
      z.object({
        effectKey: z.string(),
        state: z.string(),
        suppressionReason: z.string().nullable(),
        providerId: z.string().nullable(),
        admittedAt: z.string().nullable(),
      })
    ),
    subscriptions: z.array(
      z.object({
        id: workTaskRecordIdSchema,
        generation: z.number(),
        roles: z.array(z.enum(['plan', 'deadline'])),
        state: z.enum(['active', 'revoked']),
        expires_at: z.string(),
      })
    ),
  })
  .strict();
