import { z } from 'zod';
import { LinkedOligoChangeUnconfirmedError } from '../../../shared/primer-artifacts/linked-oligo-change';

export const acknowledgedLinkedUsesSchema = z
  .array(z.string().min(1))
  .max(500)
  .optional()
  .describe(
    'Keys of the assemblies using this oligo, copied from a LINKED_OLIGO_UNCONFIRMED failure. Send them only after showing those assemblies to the user and the user confirms the change.'
  );

export const LINKED_OLIGO_TOOL_NOTE =
  'If assemblies use the oligo and the change alters its name, bases or chemistry, or removes it, the call fails with LINKED_OLIGO_UNCONFIRMED and lists those assemblies; show them to the user and repeat the call with acknowledgedLinkedUses only after the user confirms.';

export function linkedOligoRefusal(error: unknown) {
  if (!(error instanceof LinkedOligoChangeUnconfirmedError)) return null;
  return {
    code: 'LINKED_OLIGO_UNCONFIRMED',
    error: `${error.message} Show these assemblies to the user; repeat the call with acknowledgedLinkedUses set to their keys only after the user confirms.`,
    retriable: false,
    stateChanged: false as const,
    partialEffects: [],
    details: {
      linkedUses: error.uses.map((use) => ({ key: use.key, kind: use.kind, label: use.label })),
    },
  };
}
