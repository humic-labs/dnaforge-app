import type { PrimerOligoCompositionV1 } from '@waypoint/scientific-artifacts/shared/primers/oligo-modifications';

export interface SavedOligoBindingSnapshot {
  id: string;
  documentId: string;
  start: number;
  end: number;
  strand: 1 | -1;
  placement: string;
  confirmed: boolean;
  sourceDigest: string | null;
}

export interface SavedOligoSnapshot {
  oligoId: string;
  catalogNumber: string;
  name: string;
  bases: string;
  sequenceContentHash: string;
  artifactRevision: number;
  chemistry: PrimerOligoCompositionV1 | null;
  bindingSequence: string | null;
  tmC: number | null;
  tmConcentrationNm: number | null;
  tmModelLabel: string | null;
  bindings: SavedOligoBindingSnapshot[];
}
