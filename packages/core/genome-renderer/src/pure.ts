export type * from './shared-public-types';
export type { TrackPresentationDrag } from './tracks/types';
export { genomeFeatures } from './types';
export {
  findAnnotationTrackIdentity,
  resolveAnnotationTrackIdentity,
} from './annotation-track-identity';
export {
  annotationCodonCarrierSignature,
  isAnnotationCodonCarrier,
} from './annotation-codon-carrier';
export {
  AnnotationResidentPageStore,
  estimateAnnotationPresentationPageBytes,
} from './annotation-resident-page-store';

export {
  buildAssembly,
  chromLocalBpToGlobal,
  globalBpToChrom,
  globalRangeToSegments,
  placementForChrom,
  placementsInGlobalRange,
} from './assembly-layout';

export {
  assignFeatureLanes,
  assignFeatureLanesByType,
  type AssignFeatureLanesOptions,
} from './geometry/lane-assignment';
export {
  AnnotationTrackLayoutInputError,
  computeAnnotationTrackLayoutPlan,
} from './geometry/annotation-track-layout-plan';
export {
  ANNOTATION_CANONICAL_IDENTITY_V2,
  annotationCanonicalIdentityV2,
} from './geometry/annotation-canonical-identity-v2';

export {
  DARK_RNA_FAMILY_COLORS,
  DEFAULT_FEATURE_COLOR,
  FEATURE_TYPE_COLORS,
  TRANSCRIPT_COLORS,
  annotationTypeAccentColor,
  annotationTypeBadgeStyle,
  featureTypeColor,
  isNonCodingTranscriptType,
  isTranscriptSourceType,
  rnaAccentColorForMode,
  rnaCanonicalSourceColor,
  rnaColorFamilyForType,
  transcriptColorForMode,
} from './feature-colors';
export {
  TRACK_MANAGEMENT_HEADER_MIN_HEIGHT_PX,
  TRACK_MANAGEMENT_STACKED_CONTROL_MIN_HEIGHT_PX,
  TRACK_STACK_ABOVE_ZONE_PAD_PX,
  TRACK_STACK_END_CONTROL_HEIGHT_PX,
} from './track-stack-layout-contract';

export {
  PREPACKED_ANNOTATION_BAR_HEIGHT_PX,
  PREPACKED_ANNOTATION_GEOMETRY_TOKEN,
  PREPACKED_ANNOTATION_INTERACTION_TOKEN,
  PREPACKED_ANNOTATION_LANE_TOKEN,
  PREPACKED_ANNOTATION_MAPPER_TOKEN,
  PREPACKED_ANNOTATION_PARTITION_SPAN_BP,
  prepackedAnnotationSceneArtifactKey,
  PREPACKED_ANNOTATION_VIEWPORT_DETAIL_V1,
} from './renderers/pixi/overview/prepacked-annotation-scene';
export {
  PREBUILT_ANNOTATION_RASTER_LANE_ARTIFACT_V1,
  PREBUILT_ANNOTATION_RASTER_LANE_PROJECTION_V1,
  PREBUILT_ANNOTATION_RASTER_PRESENTATION_V1,
  PREBUILT_ANNOTATION_RASTER_SOURCE_PLACEMENT_V1,
  PREBUILT_ANNOTATION_RASTERIZER_V1,
  isPrebuiltAnnotationRasterLaneProjectionV1,
  isPrebuiltAnnotationRasterPresentationReceiptV1,
  prebuiltAnnotationRasterPresentationArtifactKeyV1,
} from './renderers/pixi/overview/prebuilt-annotation-raster-contract';
export {
  buildPartitionedTranscriptScene,
  type GpuReadyPartitionedTranscriptScene,
  type PartitionedTranscriptScene,
  type TranscriptInstancePartition,
} from './renderers/pixi/overview/partitioned-transcript-scene';

export {
  ANNOTATION_SCENE_BINARY_V1,
  ANNOTATION_SCENE_PRIMITIVE_RECORD_BYTES,
  packAnnotationSceneBinaryV1,
  unpackAnnotationSceneBinaryV1,
  validateAnnotationSceneBinaryV1,
} from './renderers/pixi/overview/annotation-scene-binary-v1';

export {
  BOUNDED_ANNOTATION_ARTIFACT_IDENTITY_V1,
  annotationTrackArtifactKeyV1,
  createAnnotationTrackArtifactIdentityV1,
  type AnnotationTrackArtifactIdentityInputV1,
  type AnnotationTrackArtifactIdentityV1,
} from './renderers/pixi/overview/bounded-annotation-artifact-contract';
export {
  BOUNDED_ANNOTATION_PHYSICAL_BUDGET_V2,
  BOUNDED_ANNOTATION_PLANNING_AUTHORITY_V2,
  BROAD_SURFACE_ADJACENT_MIP_BLEND_V1,
  BROAD_SURFACE_GUTTERED_ROW_AND_X_SAMPLING_V2,
  BROAD_SURFACE_LANE_ROW_CSS_HEIGHT_PX_V2,
  BROAD_SURFACE_LANE_ROW_TRANSPARENT_TAIL_GUTTER_CSS_PX_V2,
  BROAD_SURFACE_LANE_SLAB_ROW_COUNT_V2,
  BROAD_SURFACE_LEVEL_ORDER_FINEST_FIRST_V1,
  BROAD_SURFACE_MAX_RASTER_MAGNIFICATION_X_EXCLUSIVE_V2,
  BROAD_SURFACE_NATIVE_DYADIC_SELECTION_V1,
  BROAD_SURFACE_PREFETCH_RING_V2,
  BROAD_SURFACE_SUPPORTED_RASTER_DEVICE_PIXEL_RATIOS_V2,
  BROAD_SURFACE_TILE_CONTENT_WIDTH_PX_V2,
  BROAD_SURFACE_X_FILTER_GUARD_PX_V2,
  COMPILED_BROAD_SURFACE_ADMISSION_PROVENANCE_V1,
  COMPILED_BROAD_SURFACE_MAX_FINITE_LANE_LIMIT_V2,
  COMPILED_BROAD_SURFACE_MANIFEST_V2,
  admitCompiledBroadSurfaceManifestV2,
  buildCompiledBroadSurfaceManifestV2,
  classifyBroadSurfaceObservationV2,
  compiledBroadSurfaceCellIdV2,
  compiledBroadSurfaceHandoffSpanBpV2,
  compiledBroadSurfaceOwnsViewportV2,
  deriveBoundedAnnotationPhysicalBudgetV2,
  deriveBroadSurfaceMipSelectionV2,
  deriveBroadSurfacePresentationPlanV2,
  exactBroadSurfaceTilePlacementV2,
  exactBroadSurfaceXCropV2,
  exactLaneSlabCropV2,
  selectCompiledBroadSurfaceRasterVariantV2,
  type BroadSurfaceArtifactRequiredV2,
  type BroadSurfaceActiveLevelBudgetV2,
  type BroadSurfaceActiveLevelPlanV2,
  type BroadSurfaceDetailRequiredV2,
  type BroadSurfaceIsoformModeV2,
  type BroadSurfaceMipRoleV2,
  type BroadSurfaceMipSelectionV2,
  type BroadSurfaceObservationV2,
  type BroadSurfacePhysicalBudgetV2,
  type BroadSurfacePlanResultV2,
  type BroadSurfacePresentationPlanV2,
  type BroadSurfaceTrackBudgetV2,
  type CommittedVisibleBroadTrackV2,
  type CompiledBroadSurfaceLaneSlabV2,
  type CompiledBroadSurfaceLevelV2,
  type CompiledBroadSurfaceViewportOwnershipInputV2,
  type ExactBroadSurfaceTilePlacementV2,
  type ExactBroadSurfaceXCropV2,
  type ExactLaneSlabCropV2,
} from './renderers/pixi/overview/bounded-annotation-broad-surface';
export {
  ANNOTATION_POLICY_ABSENT_LANE,
  ANNOTATION_POLICY_FEATURE_RECORD_BYTES,
  ANNOTATION_POLICY_PROJECTION_V1,
  buildAnnotationPolicyProjectionTableV1,
  decodeAnnotationPolicyProjectionFeatureV1,
  projectAnnotationPolicyV1,
  validateAnnotationPolicyProjectionTableV1,
  visitAnnotationPolicyProjectionV1,
} from './renderers/pixi/overview/annotation-policy-projection-v1';
export {
  ANNOTATION_POLICY_GPU_ABSENT_LANE,
  ANNOTATION_POLICY_GPU_INSTANCE_LAYOUT,
  ANNOTATION_POLICY_GPU_INSTANCES_V1,
  ANNOTATION_POLICY_GPU_MAX_EXACT_LANE,
  annotationPolicyLaneCenterOffsetPxV1,
  buildAnnotationPolicyGpuInstanceDataV1,
  resolveAnnotationPolicyGpuInstanceV1,
  validateAnnotationPolicyGpuInstanceDataV1,
} from './renderers/pixi/overview/annotation-policy-gpu-instances-v1';
export {
  ANNOTATION_POLICY_DIRECT_SUBMISSION_BANK_V1,
  assertAnnotationPolicyDirectSubmissionBankV1,
  buildAnnotationPolicyDirectFineTileBankFromValidatedStreamsV1,
  buildAnnotationPolicyDirectFineTileBankV1,
  buildAnnotationPolicyDirectSubmissionBankFromProjectionV1,
  buildAnnotationPolicyDirectSubmissionBankV1,
  directFineTileInstanceCountForLaneLimitV1,
  directSubmissionInstanceCountForLaneLimitV1,
  planAnnotationPolicyDirectSubmissionV1,
} from './renderers/pixi/overview/annotation-policy-direct-submission-bank-v1';
export {
  ANNOTATION_POLICY_DIRECT_FINE_INDEX_V1,
  assertAnnotationPolicyDirectFineIndexV1,
  buildAnnotationPolicyDirectFineIndexV1,
  materializeAnnotationPolicyDirectFineTileV1,
} from './renderers/pixi/overview/annotation-policy-direct-fine-index-v1';
export {
  PARTITIONED_TRANSCRIPT_SCENE_BINARY_V4,
  packGpuReadyPartitionedTranscriptSceneBinaryV4,
  resealPartitionedTranscriptSceneBinaryDatasetContractV4,
  unpackPartitionedTranscriptSceneBinaryV4,
  validatePartitionedTranscriptSceneBinaryV4,
  type PartitionedTranscriptSceneRoleSidecarV1,
} from './renderers/pixi/overview/partitioned-transcript-scene-binary-v4';
export {
  PARTITIONED_TRANSCRIPT_SCENE_RANGE_CATALOG_V1,
  assertPartitionedTranscriptSceneRangeCatalogV1,
  buildPartitionedTranscriptSceneRangeCatalogV1,
  resealPartitionedTranscriptSceneRangeCatalogV1,
} from './renderers/pixi/overview/partitioned-transcript-scene-range-catalog-v1';
export {
  PARTITIONED_TRANSCRIPT_SCENE_DETAIL_PACKET_V1,
  bindPartitionedTranscriptSceneDetailInteractionV1,
  bindTrustedPartitionedTranscriptSceneDetailInteractionV1,
  packPartitionedTranscriptSceneDetailPacketV1,
  planPartitionedTranscriptSceneDetailPartitionsV1,
  isTrustedPartitionedTranscriptSceneDetailPacketAdmissionV1,
  isTrustedPartitionedTranscriptSceneDetailInteractionAdmissionV1,
  slicePartitionedTranscriptSceneDetailRolesV1,
  unpackPartitionedTranscriptSceneDetailPacketV1,
} from './renderers/pixi/overview/partitioned-transcript-scene-detail-packet-v1';
export {
  COMPILED_BROAD_SURFACE_RGBA8_CELL_V1,
  CompiledBroadSurfaceRasterCancelledError,
  compilePackedTranscriptBroadSurfaceRgba8V1,
  compilePackedTranscriptAppearancePayloadV1,
  COMPILED_BROAD_SURFACE_MAX_WEIGHTED_ROLES_V1,
  type CompilePackedTranscriptBroadSurfaceRgba8V1Input,
  type CompiledBroadSurfaceRgba8CellV1,
  type CompiledBroadSurfaceRgba8WorkV1,
} from './renderers/pixi/overview/compiled-broad-surface-rgba8-compiler';
export {
  PrepackedAnnotationSceneCompileError,
  compilePrepackedAnnotationScene,
} from './renderers/pixi/overview/compile-prepacked-annotation-scene';
export {
  INDEXED_ANNOTATION_COLOR_BASIS_THEME,
  indexedAnnotationColorForRuntimeTheme,
  indexedAnnotationRuntimeThemeUniforms,
} from './renderers/pixi/shared/annotation-runtime-theme';
export {
  AnnotationRolePaletteBuilderV1,
  isAnnotationColorRoleKeyV1,
  packAnnotationRolePaletteMat4V1,
  resolveAnnotationRoleColorV1,
} from './annotation-role-palette';
export {
  TRANSCRIPT_PAGE_LANE_STEP_PX,
  TranscriptPageBundleCompileError,
  compileResidentAnnotationPageBundle,
  compileTranscriptPageBundle,
} from './renderers/pixi/overview/compile-transcript-page-bundle';
export {
  PREPACKED_ANNOTATION_INTERACTION_FEATURE_RECORD_BYTES,
  PREPACKED_ANNOTATION_INTERACTION_INDEX_V2,
  buildPrepackedAnnotationInteractionIndexV2,
  decodePrepackedAnnotationInteractionFeatureV2,
  findPrepackedAnnotationFeatureByCanonicalIdentityV2,
  findPrepackedAnnotationFeatureByRendererIdV2,
  forEachPrepackedAnnotationFeaturePrimitiveV2,
  projectPrepackedAnnotationFeatureLookupIndexV2,
  prepackedAnnotationInteractionFeatureEndBpV2,
  prepackedAnnotationInteractionFeatureStartBpV2,
  queryPrepackedAnnotationInteractionIndexV2,
  validatePrepackedAnnotationFeatureLookupIndexV2,
  validatePrepackedAnnotationInteractionIndexV2,
  validatePrepackedAnnotationInteractionVisualCouplingV2,
  type DecodedPrepackedAnnotationInteractionFeatureV2,
  type PrepackedAnnotationFeatureLookupIndexV2,
  type PrepackedAnnotationInteractionFeatureInputV2,
  type PrepackedAnnotationInteractionIndexV2,
} from './renderers/pixi/overview/prepacked-annotation-interaction-index-v2';
export type {
  AnnotationSceneAssemblyContractV1,
  AnnotationSceneBinaryManifestV1,
  AnnotationSceneDatasetContractV1,
  AnnotationSceneGeometryContractV1,
  AnnotationSceneJsonValue,
  AnnotationScenePrimitiveV1,
  AnnotationShapeFamilyV1,
  PackedAnnotationSceneBinaryV1,
  PackAnnotationSceneBinaryV1Input,
  UnpackedAnnotationSceneBinaryV1,
} from './renderers/pixi/overview/annotation-scene-binary-v1';
export {
  COMPILED_BROAD_ANNOTATION_INTERACTION_BINARY_V1,
  TRUSTED_MAIN_COMPILED_BROAD_ANNOTATION_INTERACTION_VALIDATION_V1,
  packCompiledBroadAnnotationInteractionBinaryV1,
  unpackCompiledBroadAnnotationInteractionBinaryV1,
  unpackTrustedMainValidatedCompiledBroadAnnotationInteractionBinaryV1,
  validateCompiledBroadAnnotationInteractionBinaryV1,
  type CompiledBroadAnnotationInteractionBinaryManifestV1,
  type CompiledBroadAnnotationInteractionSourceSceneV1,
  type PackCompiledBroadAnnotationInteractionBinaryV1Input,
  type PackedCompiledBroadAnnotationInteractionBinaryV1,
  type UnpackedCompiledBroadAnnotationInteractionBinaryV1,
} from './renderers/pixi/overview/compiled-broad-annotation-interaction-binary-v1';
export * from './contact-projection';
export * from './comparison-projection';
export * from './annotation-data-appearance';
