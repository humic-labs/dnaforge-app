import { sha256Hex } from '../../shared/sha256';
import { parseGenBankFull, resolveSequenceGeneticCode } from '@waypoint/sequence-utils';
import type { ManagedSequenceContentSummary } from '../../shared/managed-sequence-document';

const MAX_PRODUCT_SUMMARIES = 256;
const summaries = new Map<string, ManagedSequenceContentSummary>();

export async function readSequenceProductSummary(
  content: string
): Promise<ManagedSequenceContentSummary> {
  const hash = await sha256Hex(content);
  let summary = summaries.get(hash);
  if (summary) {
    summaries.delete(hash);
  } else {
    const sequence = parseGenBankFull(content, { featurePolicy: 'preserve' });
    summary = {
      length: sequence.length,
      topology: sequence.circular ? 'circular' : 'linear',
      geneticCode: resolveSequenceGeneticCode(sequence).code,
    };
  }
  summaries.set(hash, summary);
  if (summaries.size > MAX_PRODUCT_SUMMARIES) summaries.delete(summaries.keys().next().value!);
  return summary;
}

export interface SequenceProductSummaryRequest {
  id: number;
  content: string;
}

export type SequenceProductSummaryResponse =
  | { id: number; summary: ManagedSequenceContentSummary }
  | { id: number; error: { name: string; message: string } };
