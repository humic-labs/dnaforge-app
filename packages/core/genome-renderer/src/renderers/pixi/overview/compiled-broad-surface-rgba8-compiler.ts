import {
  annotationDataColorsByFeatureV1,
  compileAnnotationDataAppearanceV1,
  type AnnotationDataAppearanceV1,
} from '../../../annotation-data-appearance';
import { indexedAnnotationColorForRuntimeTheme } from '../shared/annotation-runtime-theme';
import {
  BROAD_SURFACE_LANE_SLAB_ROW_COUNT_V2,
  BROAD_SURFACE_TILE_CONTENT_WIDTH_PX_V2,
  BROAD_SURFACE_X_FILTER_GUARD_PX_V2,
  COMPILED_BROAD_SURFACE_MAX_FINITE_LANE_LIMIT_V2,
  compiledBroadSurfaceCellIdV2,
  exactBroadSurfaceTilePlacementV2,
  type BroadSurfaceIsoformModeV2,
  type CompiledBroadSurfaceManifestV2,
  type ExactBroadSurfaceTilePlacementV2,
} from './bounded-annotation-broad-surface';
import { annotationPolicyLaneCenterOffsetPxV1 } from './annotation-policy-gpu-instances-v1';
import {
  PARTITIONED_TRANSCRIPT_SCENE_BINARY_V4,
  type PackedPartitionedTranscriptSceneBinaryV4,
} from './partitioned-transcript-scene-binary-v4';
import { TRANSCRIPT_GLYPH_INSTANCE_LAYOUT } from './transcript-glyph-instances';
import { unpackBpCoordinate } from './bp-coordinate-packing';
import { WasmBroadRasterizerV1 } from '../../../broad-raster/broad-raster-wasm';

export const COMPILED_BROAD_SURFACE_RGBA8_CELL_V1 = 'compiled-broad-surface-rgba8-cell.v1' as const;

const MODE_ORDER: readonly BroadSurfaceIsoformModeV2[] = Object.freeze(['canonical', 'expanded']);
const RGBA_CHANNEL_COUNT = 4;
const FLOAT_BYTES = Float32Array.BYTES_PER_ELEMENT;
const U32_BYTES = Uint32Array.BYTES_PER_ELEMENT;

interface BinarySectionView {
  readonly byteOffset: number;
  readonly byteLength: number;
  readonly count: number;
  readonly recordBytes: number;
  readonly alignmentBytes: number;
}

interface DirectPartitionView {
  readonly key: string;
  readonly partitionIndex: number;
  readonly startBp: number;
  readonly endBpExclusive: number;
  readonly firstInstance: number;
  readonly instanceCount: number;
  readonly minStartBp: number;
  readonly maxEndBp: number;
  readonly lanePrefixOffset: number;
  readonly lanePrefixCount: number;
}

interface DirectModeView {
  readonly mode: BroadSurfaceIsoformModeV2;
  readonly instanceCount: number;
  readonly maxTrackLane: number;
  readonly partitions: readonly DirectPartitionView[];
}

export interface CompiledBroadSurfaceRgba8CellV1 {
  readonly contract: typeof COMPILED_BROAD_SURFACE_RGBA8_CELL_V1;
  readonly cellId: string;
  readonly artifactKey: string;
  readonly trackId: string;
  readonly manifestFingerprint: string;
  readonly sourcePayloadSha256: string;
  readonly sourceContractSha256: string;
  readonly sourceDatasetId: string;
  readonly sourceDatasetVersion: string;
  readonly sourceAssemblyId: string;
  readonly isoformMode: BroadSurfaceIsoformModeV2;
  readonly level: number;
  readonly tileX: number;
  readonly tileSpanBp: number;
  readonly tilePlacement: ExactBroadSurfaceTilePlacementV2;
  readonly laneSlabId: string;
  readonly laneSlabIndex: number;
  readonly firstLaneRow: number;
  readonly sourceLaneRowCount: number;
  readonly paddedLaneRowCount: number;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly contentXStartPx: number;
  readonly contentXEndExclusivePx: number;
  readonly primitiveRasterizationCount: number;
  readonly transparent: boolean;
  readonly pixels: Uint8Array;
}

export interface CompilePackedTranscriptBroadSurfaceRgba8V1Input {
  readonly packedScene: PackedPartitionedTranscriptSceneBinaryV4;
  readonly appearance?: AnnotationDataAppearanceV1;
  readonly surfaceManifest: CompiledBroadSurfaceManifestV2;
  readonly onCell: (cell: CompiledBroadSurfaceRgba8CellV1) => void | Promise<void>;
  readonly signal?: AbortSignal;
  readonly shard?:
    | { readonly index: number; readonly count: number }
    | { readonly claim: () => number };
  readonly rasterizer?: 'wasm';
  readonly roleWeights?: Readonly<Record<BroadSurfaceIsoformModeV2, Uint8Array>>;
}

export const COMPILED_BROAD_SURFACE_MAX_WEIGHTED_ROLES_V1 = 4;

export interface CompiledBroadSurfaceRgba8WorkV1 {
  readonly emittedCellCount: number;
  readonly transparentCellCount: number;
  readonly primitiveRasterizationCount: number;
  readonly pixelBufferAllocationCount: 1;
  readonly peakLivePixelBufferCount: 1;
  readonly peakLivePixelBytes: number;
}

export class CompiledBroadSurfaceRasterCancelledError extends Error {
  readonly code = 'compiled-broad-surface-raster-cancelled' as const;

  constructor() {
    super('compiled broad surface raster compilation was cancelled');
    this.name = 'CompiledBroadSurfaceRasterCancelledError';
  }
}

export async function compilePackedTranscriptBroadSurfaceRgba8V1(
  input: CompilePackedTranscriptBroadSurfaceRgba8V1Input
): Promise<CompiledBroadSurfaceRgba8WorkV1> {
  if (typeof input?.onCell !== 'function') {
    throw new Error('compiled broad surface raster callback is required');
  }
  throwIfCancelled(input.signal);
  const source = validateCompilerInput(input.packedScene, input.surfaceManifest);
  const widthPx =
    input.surfaceManifest.broadTilePhysicalWidthPx +
    input.surfaceManifest.broadTileXGuardPhysicalPx * 2;
  const heightPx =
    input.surfaceManifest.laneSlabRowCount * input.surfaceManifest.laneRowTextureStridePx;
  const byteLength = checkedMultiply(
    checkedMultiply(widthPx, heightPx, 'pixel count'),
    RGBA_CHANNEL_COUNT,
    'pixel bytes'
  );
  const rasterPayload = input.appearance
    ? await compilePackedTranscriptAppearancePayloadV1(
        input.packedScene,
        input.surfaceManifest.trackId,
        input.appearance
      )
    : input.packedScene.payload;
  if (
    input.appearance &&
    (!input.surfaceManifest.artifactKey.endsWith(
      `:annotation-data-display-rgb.v1:${input.appearance.fingerprint}`
    ) ||
      input.roleWeights)
  ) {
    throw new Error('Annotation appearance does not match the broad surface identity.');
  }
  const roleWeights = input.roleWeights;
  if (roleWeights) {
    for (const isoformMode of MODE_ORDER) {
      const roles = roleWeights[isoformMode];
      if (
        !(roles instanceof Uint8Array) ||
        roles.length !== source[isoformMode].glyphSection.count ||
        roles.some((role) => role >= COMPILED_BROAD_SURFACE_MAX_WEIGHTED_ROLES_V1)
      ) {
        throw new Error('compiled broad surface role weights do not fit the scene');
      }
    }
  }
  const shard = input.shard && 'count' in input.shard ? input.shard : undefined;
  const claim = input.shard && 'claim' in input.shard ? input.shard.claim : undefined;
  if (
    shard &&
    (!Number.isSafeInteger(shard.count) ||
      shard.count < 1 ||
      !Number.isSafeInteger(shard.index) ||
      shard.index < 0 ||
      shard.index >= shard.count)
  ) {
    throw new Error('compiled broad surface raster shard is invalid');
  }
  let emittedCellCount = 0;
  let transparentCellCount = 0;
  let primitiveRasterizationCount = 0;
  let claimed = claim ? claim() : -1;
  let ordinal = 0;
  const wasm = new WasmBroadRasterizerV1(rasterPayload, widthPx, heightPx);

  try {
    for (const isoformMode of MODE_ORDER) {
      const mode = source[isoformMode];
      const slabs = input.surfaceManifest.laneSlabs[isoformMode];
      for (const level of input.surfaceManifest.levels) {
        for (let tileX = 0; tileX < level.tileCount; tileX++) {
          for (const slab of slabs) {
            const cellOrdinal = ordinal++;
            if (shard && cellOrdinal % shard.count !== shard.index) continue;
            if (claim) {
              if (cellOrdinal !== claimed) continue;
              claimed = claim();
            }
            throwIfCancelled(input.signal);
            const placement = exactBroadSurfaceTilePlacementV2({
              manifest: input.surfaceManifest,
              level: level.level,
              tileX,
            });
            const rasterized = wasm.rasterize({
              glyphs: mode.glyphSection,
              lanePrefixes: mode.lanePrefixSection,
              partitions: mode.directMode.partitions,
              maxPrimitiveSpanBp: input.packedScene.manifest.maxPrimitiveSpanBp,
              tileSpanBp: level.tileSpanBp,
              nominalStartBp: placement.nominalStartBp,
              nominalEndBpExclusive: placement.nominalEndBpExclusive,
              firstLaneRow: slab.firstLaneRow,
              sourceLaneRowCount: slab.sourceLaneRowCount,
              tilePhysicalWidthPx: input.surfaceManifest.broadTilePhysicalWidthPx,
              guardPx: input.surfaceManifest.broadTileXGuardPhysicalPx,
              dpr: input.surfaceManifest.rasterDevicePixelRatio,
              laneRowStridePx: input.surfaceManifest.laneRowTextureStridePx,
              laneRowTailGutterPx: input.surfaceManifest.laneRowTransparentTailGutterPx,
              ...(roleWeights ? { roles: roleWeights[isoformMode] } : {}),
            });
            const pixels = wasm.pixels();
            const transparent = !rasterized.wrotePixel;
            const cell: CompiledBroadSurfaceRgba8CellV1 = Object.freeze({
              contract: COMPILED_BROAD_SURFACE_RGBA8_CELL_V1,
              cellId: compiledBroadSurfaceCellIdV2({
                manifest: input.surfaceManifest,
                isoformMode,
                level: level.level,
                tileX,
                laneSlabIndex: slab.slabIndex,
              }),
              artifactKey: input.surfaceManifest.artifactKey,
              trackId: input.surfaceManifest.trackId,
              manifestFingerprint: input.surfaceManifest.manifestFingerprint,
              sourcePayloadSha256: input.packedScene.manifest.integrity.payloadSha256,
              sourceContractSha256: input.packedScene.manifest.integrity.contractSha256,
              sourceDatasetId: input.packedScene.manifest.datasetContract.datasetId,
              sourceDatasetVersion: input.packedScene.manifest.datasetContract.datasetVersion,
              sourceAssemblyId: input.packedScene.manifest.assemblyContract.assemblyId,
              isoformMode,
              level: level.level,
              tileX,
              tileSpanBp: level.tileSpanBp,
              tilePlacement: placement,
              laneSlabId: slab.slabId,
              laneSlabIndex: slab.slabIndex,
              firstLaneRow: slab.firstLaneRow,
              sourceLaneRowCount: slab.sourceLaneRowCount,
              paddedLaneRowCount: slab.paddedLaneRowCount,
              widthPx,
              heightPx,
              contentXStartPx: input.surfaceManifest.broadTileXGuardPhysicalPx,
              contentXEndExclusivePx:
                input.surfaceManifest.broadTileXGuardPhysicalPx +
                input.surfaceManifest.broadTilePhysicalWidthPx,
              primitiveRasterizationCount: rasterized.primitiveCount,
              transparent,
              pixels,
            });
            await input.onCell(cell);
            emittedCellCount++;
            primitiveRasterizationCount += rasterized.primitiveCount;
            if (transparent) transparentCellCount++;
          }
        }
      }
    }
  } finally {
    wasm.dispose();
  }

  return Object.freeze({
    emittedCellCount,
    transparentCellCount,
    primitiveRasterizationCount,
    pixelBufferAllocationCount: 1,
    peakLivePixelBufferCount: 1,
    peakLivePixelBytes: byteLength,
  });
}

interface ValidatedModeSource {
  readonly directMode: DirectModeView;
  readonly glyphSection: BinarySectionView;
  readonly lanePrefixSection: BinarySectionView;
}

function validateCompilerInput(
  packed: PackedPartitionedTranscriptSceneBinaryV4,
  surface: CompiledBroadSurfaceManifestV2
): Readonly<Record<BroadSurfaceIsoformModeV2, ValidatedModeSource>> {
  const firstLevel = surface?.levels?.[0];
  if (!firstLevel) {
    throw new Error('compiled broad surface manifest has no raster levels');
  }
  exactBroadSurfaceTilePlacementV2({ manifest: surface, level: firstLevel.level, tileX: 0 });
  if (!packed || packed.manifest?.schema !== PARTITIONED_TRANSCRIPT_SCENE_BINARY_V4) {
    throw new Error('compiled broad surface source must be a V4 transcript scene');
  }
  if (
    !(packed.payload instanceof Uint8Array) ||
    packed.payload.byteLength !== packed.manifest.byteLength
  ) {
    throw new Error('compiled broad surface source payload dimensions are invalid');
  }
  if (packed.manifest.assemblyContract.assemblyLengthBp !== surface.genomeLengthBp) {
    throw new Error('compiled broad surface source/manifest genome identity mismatch');
  }
  if (
    surface.broadTilePhysicalWidthPx !== BROAD_SURFACE_TILE_CONTENT_WIDTH_PX_V2 ||
    surface.broadTileXGuardPhysicalPx !== BROAD_SURFACE_X_FILTER_GUARD_PX_V2 ||
    surface.laneSlabRowCount !== BROAD_SURFACE_LANE_SLAB_ROW_COUNT_V2
  ) {
    throw new Error('compiled broad surface physical dimensions are invalid');
  }
  if (
    packed.manifest.directContract.glyphRecordBytes !== TRANSCRIPT_GLYPH_INSTANCE_LAYOUT.strideBytes
  ) {
    throw new Error('compiled broad surface source glyph layout is invalid');
  }
  const dataView = new DataView(
    packed.payload.buffer,
    packed.payload.byteOffset,
    packed.payload.byteLength
  );
  const validated = {} as Record<BroadSurfaceIsoformModeV2, ValidatedModeSource>;
  for (const modeName of MODE_ORDER) {
    const directMode = packed.manifest.directContract[modeName] as DirectModeView;
    const glyphSection = packed.manifest.sections[`${modeName}Glyphs`] as BinarySectionView;
    const lanePrefixSection = packed.manifest.sections[
      `${modeName}LanePrefixes`
    ] as BinarySectionView;
    validateSection(
      glyphSection,
      packed.payload.byteLength,
      directMode.instanceCount,
      TRANSCRIPT_GLYPH_INSTANCE_LAYOUT.strideBytes,
      `${modeName} glyphs`
    );
    validateSection(
      lanePrefixSection,
      packed.payload.byteLength,
      directMode.partitions.reduce((sum, partition) => sum + partition.lanePrefixCount, 0),
      U32_BYTES,
      `${modeName} lane prefixes`
    );
    const sourceLaneRows = directMode.maxTrackLane + 1;
    const rasterLaneRows = Math.min(
      sourceLaneRows,
      COMPILED_BROAD_SURFACE_MAX_FINITE_LANE_LIMIT_V2
    );
    if (directMode.mode !== modeName || rasterLaneRows !== surface.laneRowCounts[modeName]) {
      throw new Error(`compiled broad surface ${modeName} lane identity mismatch`);
    }
    validateDirectModeRecords(
      dataView,
      glyphSection,
      lanePrefixSection,
      directMode,
      packed.manifest.assemblyContract.assemblyLengthBp,
      packed.manifest.maxPrimitiveSpanBp
    );
    validated[modeName] = { directMode, glyphSection, lanePrefixSection };
  }
  return Object.freeze(validated);
}

function validateSection(
  section: BinarySectionView | undefined,
  payloadBytes: number,
  expectedCount: number,
  expectedRecordBytes: number,
  label: string
): void {
  if (
    !section ||
    !Number.isSafeInteger(section.byteOffset) ||
    section.byteOffset < 0 ||
    !Number.isSafeInteger(section.alignmentBytes) ||
    section.alignmentBytes < 1 ||
    section.byteOffset % section.alignmentBytes !== 0 ||
    section.count !== expectedCount ||
    section.recordBytes !== expectedRecordBytes ||
    section.byteLength !== checkedMultiply(expectedCount, expectedRecordBytes, label) ||
    section.byteOffset + section.byteLength > payloadBytes
  ) {
    throw new Error(`compiled broad surface ${label} section is invalid`);
  }
}

function validateDirectModeRecords(
  view: DataView,
  glyphs: BinarySectionView,
  prefixes: BinarySectionView,
  mode: DirectModeView,
  assemblyLengthBp: number,
  maxPrimitiveSpanBp: number
): void {
  const glyphScratch = createDecodedGlyph();
  let expectedFirstInstance = 0;
  let expectedPrefixOffset = 0;
  let previousPartitionIndex = -1;
  for (const partition of mode.partitions) {
    if (
      partition.partitionIndex <= previousPartitionIndex ||
      partition.firstInstance !== expectedFirstInstance ||
      partition.lanePrefixOffset !== expectedPrefixOffset ||
      partition.lanePrefixCount < 1 ||
      partition.lanePrefixCount > mode.maxTrackLane + 2 ||
      partition.startBp < 0 ||
      partition.endBpExclusive <= partition.startBp ||
      partition.minStartBp < partition.startBp ||
      partition.maxEndBp > assemblyLengthBp ||
      partition.maxEndBp < partition.minStartBp
    ) {
      throw new Error(`compiled broad surface ${mode.mode} partition identity is invalid`);
    }
    const prefixCount = partition.lanePrefixCount;
    let previous = readPrefix(view, prefixes, partition.lanePrefixOffset);
    if (previous !== 0) {
      throw new Error(`compiled broad surface ${mode.mode} lane prefix is invalid`);
    }
    for (let local = 1; local < prefixCount; local++) {
      const next = readPrefix(view, prefixes, partition.lanePrefixOffset + local);
      if (next < previous || next > partition.instanceCount) {
        throw new Error(`compiled broad surface ${mode.mode} lane prefix is invalid`);
      }
      const lane = local - 1;
      let previousStartBp = -1;
      for (let relativeRecord = previous; relativeRecord < next; relativeRecord++) {
        const record = validateGlyphRecord(
          view,
          glyphs,
          partition.firstInstance + relativeRecord,
          lane,
          assemblyLengthBp,
          maxPrimitiveSpanBp,
          glyphScratch
        );
        if (record.startBp < previousStartBp) {
          throw new Error(`compiled broad surface ${mode.mode} lane order is invalid`);
        }
        previousStartBp = record.startBp;
      }
      previous = next;
    }
    if (previous !== partition.instanceCount) {
      throw new Error(`compiled broad surface ${mode.mode} lane prefix is incomplete`);
    }
    expectedFirstInstance += partition.instanceCount;
    expectedPrefixOffset += partition.lanePrefixCount;
    previousPartitionIndex = partition.partitionIndex;
  }
  if (expectedFirstInstance !== mode.instanceCount || expectedPrefixOffset !== prefixes.count) {
    throw new Error(`compiled broad surface ${mode.mode} direct bank is incomplete`);
  }
}

function validateGlyphRecord(
  view: DataView,
  section: BinarySectionView,
  recordIndex: number,
  lane: number,
  assemblyLengthBp: number,
  maxPrimitiveSpanBp: number,
  glyphScratch: DecodedGlyph
): DecodedGlyph {
  const record = readGlyph(view, section, recordIndex, glyphScratch);
  const expectedOffset = Math.fround(annotationPolicyLaneCenterOffsetPxV1(lane));
  if (
    !Number.isSafeInteger(record.startBp) ||
    !Number.isSafeInteger(record.endBp) ||
    record.startBp < 0 ||
    record.endBp <= record.startBp ||
    record.endBp > assemblyLengthBp ||
    record.endBp - record.startBp > maxPrimitiveSpanBp ||
    record.offsetCenter !== expectedOffset ||
    !Number.isFinite(record.halfH) ||
    record.halfH <= 0 ||
    (record.dirSign !== -1 && record.dirSign !== 0 && record.dirSign !== 1) ||
    !Number.isFinite(record.cdsFade) ||
    record.cdsFade < 0 ||
    record.color.some((value) => !Number.isFinite(value) || value < 0 || value > 1)
  ) {
    throw new Error('compiled broad surface source glyph record is invalid');
  }
  return record;
}

interface DecodedGlyph {
  startBp: number;
  endBp: number;
  offsetCenter: number;
  halfH: number;
  dirSign: number;
  cdsFade: number;
  color: [number, number, number, number];
}

function createDecodedGlyph(): DecodedGlyph {
  return {
    startBp: 0,
    endBp: 0,
    offsetCenter: 0,
    halfH: 0,
    dirSign: 0,
    cdsFade: 0,
    color: [0, 0, 0, 0],
  };
}

function readGlyph(
  view: DataView,
  section: BinarySectionView,
  recordIndex: number,
  target: DecodedGlyph
): DecodedGlyph {
  if (recordIndex < 0 || recordIndex >= section.count) {
    throw new Error('compiled broad surface glyph index is outside its section');
  }
  const base = section.byteOffset + recordIndex * TRANSCRIPT_GLYPH_INSTANCE_LAYOUT.strideBytes;
  target.startBp = unpackBpCoordinate(
    view.getFloat32(base + TRANSCRIPT_GLYPH_INSTANCE_LAYOUT.bpStartChunk * FLOAT_BYTES, true),
    view.getFloat32(base + TRANSCRIPT_GLYPH_INSTANCE_LAYOUT.bpStartDelta * FLOAT_BYTES, true)
  );
  target.endBp = unpackBpCoordinate(
    view.getFloat32(base + TRANSCRIPT_GLYPH_INSTANCE_LAYOUT.bpEndChunk * FLOAT_BYTES, true),
    view.getFloat32(base + TRANSCRIPT_GLYPH_INSTANCE_LAYOUT.bpEndDelta * FLOAT_BYTES, true)
  );
  target.offsetCenter = view.getFloat32(
    base + TRANSCRIPT_GLYPH_INSTANCE_LAYOUT.offsetCenter * FLOAT_BYTES,
    true
  );
  target.halfH = view.getFloat32(base + TRANSCRIPT_GLYPH_INSTANCE_LAYOUT.halfH * FLOAT_BYTES, true);
  target.dirSign = view.getFloat32(
    base + TRANSCRIPT_GLYPH_INSTANCE_LAYOUT.dirSign * FLOAT_BYTES,
    true
  );
  target.cdsFade = view.getFloat32(
    base + TRANSCRIPT_GLYPH_INSTANCE_LAYOUT.cdsFade * FLOAT_BYTES,
    true
  );
  target.color[0] = view.getFloat32(
    base + TRANSCRIPT_GLYPH_INSTANCE_LAYOUT.color * FLOAT_BYTES,
    true
  );
  target.color[1] = view.getFloat32(
    base + (TRANSCRIPT_GLYPH_INSTANCE_LAYOUT.color + 1) * FLOAT_BYTES,
    true
  );
  target.color[2] = view.getFloat32(
    base + (TRANSCRIPT_GLYPH_INSTANCE_LAYOUT.color + 2) * FLOAT_BYTES,
    true
  );
  target.color[3] = view.getFloat32(
    base + (TRANSCRIPT_GLYPH_INSTANCE_LAYOUT.color + 3) * FLOAT_BYTES,
    true
  );
  return target;
}

function readPrefix(view: DataView, section: BinarySectionView, index: number): number {
  if (index < 0 || index >= section.count) {
    throw new Error('compiled broad surface lane prefix index is invalid');
  }
  return view.getUint32(section.byteOffset + index * U32_BYTES, true);
}

function throwIfCancelled(signal: AbortSignal | undefined): void {
  if (signal?.aborted) throw new CompiledBroadSurfaceRasterCancelledError();
}

function checkedMultiply(left: number, right: number, label: string): number {
  const value = left * right;
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`compiled broad surface ${label} overflow`);
  }
  return value;
}

export async function compilePackedTranscriptAppearancePayloadV1(
  packed: Pick<PackedPartitionedTranscriptSceneBinaryV4, 'manifest' | 'payload'>,
  trackType: string,
  appearance: AnnotationDataAppearanceV1
): Promise<Uint8Array> {
  const validated = await compileAnnotationDataAppearanceV1(appearance);
  if (
    validated.fingerprint !== appearance.fingerprint ||
    !packed.manifest.sourceAnnotationAliases
  ) {
    throw new Error('Annotation appearance requires the exact compiled source aliases.');
  }
  const colors = annotationDataColorsByFeatureV1(packed.manifest.sourceAnnotationAliases, {
    colors: new Map(validated.colors),
    missingColor: validated.missingColor,
  });
  const payload = packed.payload.slice();
  for (const mode of ['expanded', 'canonical'] as const) {
    const glyphs = packed.manifest.sections[`${mode}Glyphs`];
    const features = packed.manifest.sections[`${mode}FeatureIndices`];
    const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
    for (let instance = 0; instance < glyphs.count; instance++) {
      const featureIndex = view.getUint32(features.byteOffset + instance * 4, true);
      const offset =
        glyphs.byteOffset +
        instance * TRANSCRIPT_GLYPH_INSTANCE_LAYOUT.strideBytes +
        TRANSCRIPT_GLYPH_INSTANCE_LAYOUT.color * 4;
      const sourceColor =
        (Math.round(view.getFloat32(offset, true) * 255) << 16) |
        (Math.round(view.getFloat32(offset + 4, true) * 255) << 8) |
        Math.round(view.getFloat32(offset + 8, true) * 255);
      const color =
        colors.get(featureIndex) ??
        validated.missingColor ??
        indexedAnnotationColorForRuntimeTheme(sourceColor, trackType, validated.themeMode);
      view.setFloat32(offset, ((color >>> 16) & 255) / 255, true);
      view.setFloat32(offset + 4, ((color >>> 8) & 255) / 255, true);
      view.setFloat32(offset + 8, (color & 255) / 255, true);
    }
  }
  return payload;
}
