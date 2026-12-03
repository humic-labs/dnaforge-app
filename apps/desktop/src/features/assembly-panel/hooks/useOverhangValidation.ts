export {
  checkGoldenGateRdFragmentCompatibility,
  checkInternalSitesInPcrRegions,
  checkDuplicateOverhangs,
  getFragmentOverhangs,
  getRegionOverhangs,
  goldenGateConflictSeverity,
  goldenGateConflictTitle,
  validateAssembly,
  validateGoldenGateAssembly,
} from '../../design/validation/golden-gate-overhangs';

export type {
  AssemblyValidationResult,
  FragmentValidationResult,
  GoldenGateConflictSeverity,
  GoldenGateDigestFragmentLike,
  OverhangConflict,
  OverhangConflictType,
} from '../../design/validation/golden-gate-overhangs';
