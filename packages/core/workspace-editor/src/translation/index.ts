export {
  getCodonsForSingleCDS,
  contiguousCodonRangeForLine,
  getCodonsForLine,
  getDraftCodonsForCDS,
  getDeletedCodons,
  getFrameshiftRanges,
  getAlignmentCodonsForCDS,
  computeAllAlignmentCodons,
  filterAlignmentCodonsForLine,
  getCachedSplicedSequence,
  resolveResidueIndex,
} from './codon-calculator';

export type { CodonInfo, DraftCodonInfo, AlignmentCodonInfo } from './codon-calculator';

export { buildSplicedCodingSequence, isSplicedCDS } from './spliced-coding-sequence';
export type { SplicedCodingSequence, IntronInfo } from './types';

export { getCDSTranslation, aminoAcidCreationBlockedReason } from './cds-translation';
export type { AminoAcidCreationBlockReason } from './cds-translation';
