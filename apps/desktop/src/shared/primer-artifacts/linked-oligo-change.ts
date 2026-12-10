import { withUserMessage } from '@waypoint/user-messages';
import type { PrimerOligoCompositionV1 } from '@waypoint/scientific-artifacts/shared/primers/oligo-modifications';

export type LinkedOligoUseKind =
  | 'assembly-draft'
  | 'finalized-assembly'
  | 'finalized-assembly-unreadable'
  | 'finalized-assemblies-unchecked';

export interface LinkedOligoUse {
  key: string;
  kind: LinkedOligoUseKind;
  label: string;
}

export interface LinkedOligoContent {
  name: string;
  bases: string;
  oligo: PrimerOligoCompositionV1 | null;
}

export type LinkedOligoOutcome =
  | { kind: 'content'; before: LinkedOligoContent; after: LinkedOligoContent }
  | { kind: 'removed' }
  | { kind: 'replaced' };

export interface LinkedOligoChange {
  oligoId: string;
  outcome: LinkedOligoOutcome;
  acknowledgedLinkedUses: readonly string[];
}

export type LinkedOligoChangeGuard = (change: LinkedOligoChange) => Promise<void>;

export class LinkedOligoChangeUnconfirmedError extends Error {
  constructor(
    readonly oligoId: string,
    readonly uses: readonly LinkedOligoUse[]
  ) {
    super(
      `Saved oligo ${oligoId} is used by ${uses.map((use) => use.label).join('; ')}. Acknowledge these uses to change it.`
    );
    this.name = 'LinkedOligoChangeUnconfirmedError';
    withUserMessage(this, 'oligo.linkedChangeUnconfirmed');
  }
}

export const refuseLinkedOligoChangeOutsideRenderer: LinkedOligoChangeGuard = async () => {
  throw new Error('Saved oligo edits run in the app window, where assembly links are known.');
};
