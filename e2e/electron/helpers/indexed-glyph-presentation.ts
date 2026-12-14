import type { Page } from '@playwright/test';

/**
 * Reads and scores the nucleotide and codon glyphs the indexed genome viewer
 * presents at detail scale. The readers rely on the renderer diagnostics that
 * the app exposes when `__webglExposeForTests` is set, so they also work in a
 * packaged build where the `__test` bridge is absent.
 */

export const INDEXED_NUCLEOTIDE_GLYPH_PRESENTATION_CONTRACT =
  'indexed-nucleotide-glyph-presentation.v1';
export const INDEXED_CODON_GLYPH_PRESENTATION_CONTRACT = 'indexed-codon-glyph-presentation.v1';
const INDEXED_GLYPH_GPU_OWNERSHIP_CONTRACT = 'pixi-canvas-text-gpu-ownership.v1';
const RETAINED_LINEAR_NUCLEOTIDE_GPU_OWNERSHIP_CONTRACT =
  'retained-linear-nucleotide-gpu-ownership.v1';
const RETAINED_LINEAR_NUCLEOTIDE_OWNER = 'retained-linear-nucleotide-instances-v1';
const RETAINED_LINEAR_NUCLEOTIDE_INSTANCE_FLOATS = 15;
const APPROVED_SEQUENCE_FONT_DESCRIPTORS = new Set([
  'JetBrains Mono, monospace',
  '"JetBrains Mono", "SF Mono", "Fira Code", monospace',
]);

export interface GlyphCamera {
  readonly startBp: number | null;
  readonly endBp: number | null;
}

export interface GlyphSequenceWindow {
  readonly startBp: number | null;
  readonly length: number;
}

export interface NucleotideStrandAudit {
  readonly glyphCount?: number;
  readonly requiredViewportGlyphCount?: number;
  readonly missingViewportBpCount?: number;
  readonly hiddenViewportGlyphCount?: number;
  readonly sourceMismatchCount?: number;
  readonly unknownSubstitutionCount?: number;
  readonly fallbackFontGlyphCount?: number;
  readonly invalidTextGlyphCount?: number;
  readonly duplicateBpCount?: number;
}

export interface GlyphGpuProjection {
  readonly viewportWidth?: number | null;
  readonly viewportHeight?: number | null;
  readonly canvasWidth?: number | null;
  readonly canvasHeight?: number | null;
  readonly displayFontSize?: number | null;
  readonly projectedFontSize?: number | null;
  readonly forwardY?: number | null;
  readonly reverseY?: number | null;
}

export interface GlyphGpuOwnership {
  readonly contract?: string;
  readonly owner?: string;
  readonly supported?: boolean;
  readonly requiredGlyphCount?: number;
  readonly distinctTextCount?: number;
  readonly distinctTextureCount?: number;
  readonly missingBatchableCount?: number;
  readonly styleKeyMismatchCount?: number;
  readonly activeTextureMismatchCount?: number;
  readonly returnedTextureCount?: number;
  readonly referenceMismatchCount?: number;
  readonly activeTextureAliasCount?: number;
  readonly renderOwner?: string;
  readonly instanceCount?: number;
  readonly retainedBaseCount?: number;
  readonly bufferCapacity?: number;
  readonly meshCount?: number;
  readonly meshAttached?: boolean;
  readonly meshVisible?: boolean;
  readonly expectedBufferByteLength?: number;
  readonly gpuBufferByteLength?: number;
  readonly bufferResident?: boolean;
  readonly bufferSynchronized?: boolean;
  readonly textureResident?: boolean;
  readonly textureResourceLive?: boolean;
  readonly textureAutoGarbageCollect?: boolean;
  readonly atlasBound?: boolean;
  readonly shaderProgramOwned?: boolean;
  readonly projectionViewportWidthPx?: number;
  readonly projectionViewportHeightPx?: number;
  readonly rendererViewportWidthPx?: number;
  readonly rendererViewportHeightPx?: number;
  readonly glyphGeometryFontSizePx?: number;
  readonly displayScale?: number;
  readonly displayFontSizePx?: number;
  readonly projection?: GlyphGpuProjection | null;
}

export interface IndexedNucleotideGlyphPresentation {
  readonly contract: string | null;
  readonly genomeLengthBp: number | null;
  readonly visibleBp: number | null;
  readonly camera: GlyphCamera | null;
  readonly sequenceWindow: GlyphSequenceWindow | null;
  readonly glyphContract: string | null;
  readonly expectedFontFamily: string | null;
  readonly requiredViewportBaseCount: number | null;
  readonly sourceCoveredViewportBaseCount: number | null;
  readonly forward: NucleotideStrandAudit | null;
  readonly reverse: NucleotideStrandAudit | null;
  readonly gpu: GlyphGpuOwnership | null;
}

export interface ResidentAnnotationSelection {
  readonly pageCount: number | null;
  readonly selectionStatus: string | null;
  readonly selectedPageCount: number | null;
  readonly selectedFeatureCount: number | null;
  readonly expectedPageCount: number | null;
  readonly missingPageCount: number | null;
  readonly coverageComplete: boolean | null;
  readonly producerCoverageComplete: boolean | null;
}

export interface IndexedCodonGlyphPresentation {
  readonly contract: string | null;
  readonly genomeLengthBp: number | null;
  readonly visibleBp: number | null;
  readonly camera: GlyphCamera | null;
  readonly sequenceWindow: GlyphSequenceWindow | null;
  readonly codonCarrierCount: number | null;
  readonly codonLetterCount: number | null;
  readonly codonCellCount: number | null;
  readonly codonUnknownLetterCount: number | null;
  readonly semanticCodonCount: number | null;
  readonly distinctCodonCount: number | null;
  readonly distinctAminoAcidCount: number | null;
  readonly translationMismatchCount: number | null;
  readonly resident: ResidentAnnotationSelection | null;
  readonly coordinatePageRequestCount: number | null;
  readonly legacyBodyProjectionChromCount: number | null;
  readonly visibleBodyOwners: readonly (string | null)[];
  readonly annotationBodyOwnerViolations: readonly unknown[];
  readonly gpu: GlyphGpuOwnership | null;
}

export interface GlyphPresentationScore {
  readonly status: 'pass' | 'fail';
  readonly failures: string[];
}

function glyphGpuOwnershipExpression(owner: 'nucleotide' | 'codon'): string {
  return `(() => {
    const owner = ${JSON.stringify(owner)};
    const renderer = window.__webglRenderer ?? null;
    const pixi = renderer?.app?.renderer ?? null;
    const sequenceTrack = renderer?.sequenceTrack ?? null;
    const codonTrack = renderer?.codonTrack ?? renderer?._codonTrack ?? null;
    const retainedNucleotideAudit =
      owner === 'nucleotide' &&
      typeof sequenceTrack?.getLinearNucleotideGpuOwnershipAudit === 'function'
        ? sequenceTrack.getLinearNucleotideGpuOwnershipAudit()
        : null;
    if (retainedNucleotideAudit) {
      const layer = sequenceTrack.retainedLinearNucleotideLayer;
      const active = layer?.owners?.[layer.activeOwnerIndex];
      const uniforms = active?.shader?.resources?.nucleotideUniforms?.uniforms;
      const model = renderer.getCurrentPathMapper?.()?.model;
      return {
        ...retainedNucleotideAudit,
        projection: {
          viewportWidth: uniforms?.uViewportSize?.[0] ?? null,
          viewportHeight: uniforms?.uViewportSize?.[1] ?? null,
          canvasWidth: pixi?.screen?.width ?? null,
          canvasHeight: pixi?.screen?.height ?? null,
          displayFontSize: model?.sequenceFontSize ?? null,
          projectedFontSize: uniforms && layer?.atlas
            ? uniforms.uDisplayScale * layer.atlas.glyphGeometryFontSizePx : null,
          forwardY: uniforms?.uForwardY ?? null,
          reverseY: uniforms?.uReverseY ?? null,
        },
      };
    }
    const glyphs = [];
    if (owner === 'nucleotide') {
      for (const glyph of sequenceTrack?.fwdMap?.values?.() ?? []) {
        if (glyph?.visible === true) glyphs.push(glyph);
      }
      for (const glyph of sequenceTrack?.revMap?.values?.() ?? []) {
        if (glyph?.visible === true) glyphs.push(glyph);
      }
    } else {
      const letterPool = codonTrack?.letterPool ?? [];
      const letterCount = Math.min(letterPool.length, codonTrack?.letterIndex ?? 0);
      for (let index = 0; index < letterCount; index += 1) glyphs.push(letterPool[index]);
    }
    if (!pixi) {
      return {
        contract: ${JSON.stringify(INDEXED_GLYPH_GPU_OWNERSHIP_CONTRACT)},
        owner,
        supported: false,
        requiredGlyphCount: glyphs.length,
      };
    }
    const activeTextures = pixi.canvasText?._activeTextures ?? {};
    let referenceMismatchCount = 0;
    const referenceMismatches = [];
    let activeTextureAliasCount = 0;
    const activeKeysByTextureUid = new Map();
    const visibleOwnerCounts = new Map();
    let missingBatchableCount = 0;
    let styleKeyMismatchCount = 0;
    let activeTextureMismatchCount = 0;
    let returnedTextureCount = 0;
    const glyphTexts = new Set();
    const glyphTextureUids = new Set();
    const failures = [];
    for (const glyph of glyphs) {
      const text = String(glyph?.text ?? '');
      const styleKey = String(glyph?.styleKey ?? '');
      const batchable = glyph?._gpuData?.[pixi.uid] ?? null;
      const active = activeTextures[styleKey] ?? null;
      visibleOwnerCounts.set(styleKey, (visibleOwnerCounts.get(styleKey) ?? 0) + 1);
      glyphTexts.add(text);
      if (!batchable?.texture) missingBatchableCount += 1;
      if (batchable?.currentKey !== styleKey) styleKeyMismatchCount += 1;
      if (!active || active.texture !== batchable?.texture) activeTextureMismatchCount += 1;
      if (batchable?.texture?._source?.resource == null) returnedTextureCount += 1;
      if (batchable?.texture?.uid != null) glyphTextureUids.add(batchable.texture.uid);
      const activeTextureUid = active?.texture?.uid;
      if (activeTextureUid != null) {
        const keys = activeKeysByTextureUid.get(activeTextureUid) ?? new Set();
        keys.add(styleKey);
        activeKeysByTextureUid.set(activeTextureUid, keys);
      }
      if (
        failures.length < 24 &&
        (!batchable?.texture ||
          batchable.currentKey !== styleKey ||
          !active ||
          active.texture !== batchable.texture ||
          batchable.texture?._source?.resource == null)
      ) {
        failures.push({
          text,
          styleKey,
          currentKey: batchable?.currentKey ?? null,
          textureUid: batchable?.texture?.uid ?? null,
          activeTextureUid: active?.texture?.uid ?? null,
          referenceCount: active?.usageCount ?? 0,
          resourceType: batchable?.texture?._source?.resource?.constructor?.name ?? null,
        });
      }
    }
    // Bounded by visible glyphs: every visible glyph must still hold a
    // managed texture reference.
    for (const [key, visibleOwnerCount] of visibleOwnerCounts) {
      const entry = activeTextures[key] ?? null;
      if (!entry || entry.usageCount < visibleOwnerCount) {
        referenceMismatchCount += 1;
        if (referenceMismatches.length < 24) {
          referenceMismatches.push({
            key,
            managedOwnerCount: visibleOwnerCount,
            usageCount: entry?.usageCount ?? 0,
            textureUid: entry?.texture?.uid ?? null,
          });
        }
      }
    }
    for (const keys of activeKeysByTextureUid.values()) {
      if (keys.size > 1) activeTextureAliasCount += 1;
    }
    return {
      contract: ${JSON.stringify(INDEXED_GLYPH_GPU_OWNERSHIP_CONTRACT)},
      owner,
      supported: true,
      requiredGlyphCount: glyphs.length,
      distinctTextCount: glyphTexts.size,
      distinctTextureCount: glyphTextureUids.size,
      missingBatchableCount,
      styleKeyMismatchCount,
      activeTextureMismatchCount,
      returnedTextureCount,
      referenceMismatchCount,
      referenceMismatches,
      activeTextureAliasCount,
      failures,
    };
  })()`;
}

async function readGlyphGpuOwnership(
  page: Page,
  owner: 'nucleotide' | 'codon'
): Promise<GlyphGpuOwnership | null> {
  return (await page.evaluate(glyphGpuOwnershipExpression(owner))) as GlyphGpuOwnership | null;
}

const CODON_PRESENTATION_EXPRESSION = `(() => {
  const renderer = window.__webglRenderer ?? null;
  const debug = renderer?.getRendererDebugSnapshot?.() ?? null;
  const overlay = debug?.annotationOverlay ?? null;
  const codon = debug?.codonTrack ?? null;
  const genome = renderer?.genome ?? window.__webglGenome ?? null;
  const camera = debug?.camera ?? null;
  const sequenceWindow = genome?.sequenceWindow ?? null;
  const router = window.__assemblyDetailDebug ?? null;
  const visibleBodyOwners = (overlay?.annotationPresentationOwners ?? [])
    .filter((owner) => owner?.visible === true)
    .map((owner) => owner?.ownerId ?? null);
  return {
    contract: ${JSON.stringify(INDEXED_CODON_GLYPH_PRESENTATION_CONTRACT)},
    genomeLengthBp: genome?.length ?? null,
    visibleBp:
      Number.isFinite(camera?.viewStartBp) && Number.isFinite(camera?.viewEndBp)
        ? camera.viewEndBp - camera.viewStartBp
        : null,
    camera: camera ? {
      startBp: camera.viewStartBp ?? null,
      endBp: camera.viewEndBp ?? null,
    } : null,
    sequenceWindow: sequenceWindow ? {
      startBp: sequenceWindow.startBp ?? null,
      length: sequenceWindow.bases?.length ?? 0,
    } : null,
    codonCarrierCount: debug?.annotationCodonCarrierCount ?? null,
    codonLetterCount: codon?.letterCount ?? null,
    codonCellCount: codon?.hitCount ?? null,
    codonUnknownLetterCount: codon?.unknownLetterCount ?? null,
    semanticCodonCount: codon?.semanticCodonCount ?? null,
    distinctCodonCount: codon?.distinctCodonCount ?? null,
    distinctAminoAcidCount: codon?.distinctAminoAcidCount ?? null,
    translationMismatchCount: codon?.translationMismatchCount ?? null,
    resident: {
      pageCount: overlay?.residentAnnotationPageCount ?? null,
      selectionStatus: overlay?.residentAnnotationViewportSelectionStatus ?? null,
      selectedPageCount: overlay?.residentAnnotationViewportSelectedPageCount ?? null,
      selectedFeatureCount: overlay?.residentAnnotationViewportSelectedFeatureCount ?? null,
      expectedPageCount: overlay?.residentAnnotationViewportExpectedPageCount ?? null,
      missingPageCount: overlay?.residentAnnotationViewportMissingPageCount ?? null,
      coverageComplete: overlay?.residentAnnotationViewportCoverageComplete ?? null,
      producerCoverageComplete:
        overlay?.residentAnnotationViewportProducerCoverageComplete ?? null,
    },
    coordinatePageRequestCount: router?.coordinatePageRequestCount ?? null,
    legacyBodyProjectionChromCount: Array.isArray(router?.detailChroms)
      ? router.detailChroms.length
      : null,
    visibleBodyOwners,
    annotationBodyOwnerViolations: overlay?.annotationPresentationOwnerViolations ?? [],
  };
})()`;

const NUCLEOTIDE_PRESENTATION_EXPRESSION = `(() => {
  const renderer = window.__webglRenderer ?? null;
  const debug = renderer?.getRendererDebugSnapshot?.() ?? null;
  const genome = renderer?.genome ?? window.__webglGenome ?? null;
  const camera = debug?.camera ?? null;
  const sequenceWindow = genome?.sequenceWindow ?? null;
  const audit =
    Number.isFinite(camera?.viewStartBp) &&
    Number.isFinite(camera?.viewEndBp) &&
    typeof renderer?.sequenceTrack?.getLinearNucleotidePresentationAudit === 'function'
      ? renderer.sequenceTrack.getLinearNucleotidePresentationAudit(
          camera.viewStartBp,
          camera.viewEndBp,
          genome?.sequence,
          sequenceWindow ?? undefined
        )
      : null;
  return {
    contract: audit?.contract ?? null,
    genomeLengthBp: genome?.length ?? null,
    visibleBp:
      Number.isFinite(camera?.viewStartBp) && Number.isFinite(camera?.viewEndBp)
        ? camera.viewEndBp - camera.viewStartBp
        : null,
    camera: camera ? {
      startBp: camera.viewStartBp ?? null,
      endBp: camera.viewEndBp ?? null,
    } : null,
    sequenceWindow: sequenceWindow ? {
      startBp: sequenceWindow.startBp ?? null,
      length: sequenceWindow.bases?.length ?? 0,
    } : null,
    glyphContract: audit?.glyphContract ?? null,
    expectedFontFamily: audit?.expectedFontFamily ?? null,
    requiredViewportBaseCount: audit?.requiredViewportBaseCount ?? null,
    sourceCoveredViewportBaseCount: audit?.sourceCoveredViewportBaseCount ?? null,
    forward: audit?.forward ?? null,
    reverse: audit?.reverse ?? null,
  };
})()`;

export async function readIndexedCodonGlyphPresentation(
  page: Page
): Promise<IndexedCodonGlyphPresentation> {
  const snapshot = (await page.evaluate(CODON_PRESENTATION_EXPRESSION)) as Omit<
    IndexedCodonGlyphPresentation,
    'gpu'
  >;
  return { ...snapshot, gpu: await readGlyphGpuOwnership(page, 'codon') };
}

export async function readIndexedNucleotideGlyphPresentation(
  page: Page
): Promise<IndexedNucleotideGlyphPresentation> {
  const snapshot = (await page.evaluate(NUCLEOTIDE_PRESENTATION_EXPRESSION)) as Omit<
    IndexedNucleotideGlyphPresentation,
    'gpu'
  >;
  return { ...snapshot, gpu: await readGlyphGpuOwnership(page, 'nucleotide') };
}

const finite = (value: number | null | undefined): value is number =>
  typeof value === 'number' && Number.isFinite(value);
const orNaN = (value: number | null | undefined): number => (finite(value) ? value : NaN);

function sequenceWindowCoversCamera(
  sequenceWindow: GlyphSequenceWindow | null,
  startBp: number | null | undefined,
  endBp: number | null | undefined
): boolean {
  const sequenceStartBp = sequenceWindow?.startBp;
  const sequenceLength = sequenceWindow?.length;
  return (
    finite(sequenceStartBp) &&
    finite(sequenceLength) &&
    sequenceLength > 0 &&
    finite(startBp) &&
    finite(endBp) &&
    sequenceStartBp <= startBp &&
    sequenceStartBp + sequenceLength >= endBp
  );
}

export function classifyIndexedNucleotideGlyphPresentation(
  snapshot: IndexedNucleotideGlyphPresentation,
  { genomeLengthBp }: { readonly genomeLengthBp: number }
): GlyphPresentationScore {
  const failures: string[] = [];
  if (snapshot?.contract !== INDEXED_NUCLEOTIDE_GLYPH_PRESENTATION_CONTRACT) {
    failures.push('nucleotide-presentation-contract-invalid');
  }
  if (snapshot?.genomeLengthBp !== genomeLengthBp) {
    failures.push('nucleotide-presentation-complete-genome-identity-invalid');
  }
  const startBp = snapshot?.camera?.startBp;
  const endBp = snapshot?.camera?.endBp;
  if (!finite(startBp) || !finite(endBp) || endBp <= startBp) {
    failures.push('nucleotide-presentation-camera-invalid');
  }
  const visibleBp = snapshot?.visibleBp;
  if (!finite(visibleBp) || visibleBp <= 0 || visibleBp > 2_000) {
    failures.push('nucleotide-presentation-detail-span-invalid');
  }
  if (
    !Number.isSafeInteger(snapshot?.sequenceWindow?.length) ||
    !sequenceWindowCoversCamera(snapshot?.sequenceWindow ?? null, startBp, endBp)
  ) {
    failures.push('nucleotide-presentation-sequence-window-missing');
  }
  if (snapshot?.glyphContract !== 'reference-sequence-text-v1') {
    failures.push('nucleotide-presentation-glyph-contract-invalid');
  }
  if (!APPROVED_SEQUENCE_FONT_DESCRIPTORS.has(snapshot?.expectedFontFamily ?? '')) {
    failures.push('nucleotide-presentation-font-contract-invalid');
  }
  const required = snapshot?.requiredViewportBaseCount;
  if (!Number.isSafeInteger(required) || orNaN(required) < 1) {
    failures.push('nucleotide-presentation-required-base-count-invalid');
  }
  if (
    !Number.isSafeInteger(snapshot?.sourceCoveredViewportBaseCount) ||
    snapshot.sourceCoveredViewportBaseCount !== required
  ) {
    failures.push('nucleotide-presentation-source-coverage-incomplete');
  }
  for (const [name, strand] of [
    ['forward', snapshot?.forward],
    ['reverse', snapshot?.reverse],
  ] as const) {
    if (!strand || typeof strand !== 'object') {
      failures.push(`nucleotide-presentation-${name}-audit-missing`);
      continue;
    }
    if (!Number.isSafeInteger(strand.glyphCount) || orNaN(strand.glyphCount) < orNaN(required)) {
      failures.push(`nucleotide-presentation-${name}-glyph-count-insufficient`);
    }
    if (strand.requiredViewportGlyphCount !== required) {
      failures.push(`nucleotide-presentation-${name}-required-count-invalid`);
    }
    if (strand.missingViewportBpCount !== 0) {
      failures.push(`nucleotide-presentation-${name}-bases-missing`);
    }
    if (strand.hiddenViewportGlyphCount !== 0) {
      failures.push(`nucleotide-presentation-${name}-glyph-hidden`);
    }
    if (strand.sourceMismatchCount !== 0) {
      failures.push(`nucleotide-presentation-${name}-source-mismatch`);
    }
    if (strand.unknownSubstitutionCount !== 0) {
      failures.push(`nucleotide-presentation-${name}-unknown-substitution`);
    }
    if (strand.fallbackFontGlyphCount !== 0) {
      failures.push(`nucleotide-presentation-${name}-font-fallback`);
    }
    if (strand.invalidTextGlyphCount !== 0) {
      failures.push(`nucleotide-presentation-${name}-text-invalid`);
    }
    if ('duplicateBpCount' in strand && strand.duplicateBpCount !== 0) {
      failures.push(`nucleotide-presentation-${name}-coordinate-duplicate`);
    }
  }
  const gpu = snapshot?.gpu;
  if (
    gpu?.contract !== RETAINED_LINEAR_NUCLEOTIDE_GPU_OWNERSHIP_CONTRACT ||
    gpu?.supported !== true
  ) {
    failures.push('nucleotide-presentation-gpu-ownership-audit-missing');
  } else {
    const projection = gpu.projection;
    if (
      !projection ||
      !(orNaN(projection.canvasWidth) > 0 && orNaN(projection.canvasHeight) > 0) ||
      projection.viewportWidth !== projection.canvasWidth ||
      projection.viewportHeight !== projection.canvasHeight ||
      !(
        orNaN(projection.forwardY) > 0 &&
        orNaN(projection.reverseY) > orNaN(projection.forwardY) &&
        orNaN(projection.reverseY) < orNaN(projection.canvasHeight)
      ) ||
      !(orNaN(projection.displayFontSize) > 0) ||
      !finite(projection.projectedFontSize) ||
      Math.abs(projection.projectedFontSize - orNaN(projection.displayFontSize)) > 0.01
    ) {
      failures.push('nucleotide-presentation-gpu-projection-invalid');
    }
    const expectedGpuGlyphCount =
      Number(snapshot?.forward?.glyphCount ?? 0) + Number(snapshot?.reverse?.glyphCount ?? 0);
    if (
      gpu.owner !== 'nucleotide' ||
      gpu.renderOwner !== RETAINED_LINEAR_NUCLEOTIDE_OWNER ||
      gpu.requiredGlyphCount !== expectedGpuGlyphCount ||
      !Number.isSafeInteger(gpu.instanceCount) ||
      !Number.isSafeInteger(gpu.retainedBaseCount) ||
      orNaN(gpu.instanceCount) < expectedGpuGlyphCount ||
      orNaN(gpu.retainedBaseCount) * 2 !== gpu.instanceCount ||
      orNaN(gpu.instanceCount) > orNaN(gpu.bufferCapacity)
    ) {
      failures.push('nucleotide-presentation-gpu-owner-count-invalid');
    }
    if (gpu.meshCount !== 1 || gpu.meshAttached !== true || gpu.meshVisible !== true) {
      failures.push('nucleotide-presentation-gpu-mesh-owner-invalid');
    }
    if (
      !Number.isSafeInteger(gpu.bufferCapacity) ||
      orNaN(gpu.bufferCapacity) < expectedGpuGlyphCount ||
      !Number.isSafeInteger(gpu.expectedBufferByteLength) ||
      gpu.expectedBufferByteLength !==
        orNaN(gpu.bufferCapacity) *
          RETAINED_LINEAR_NUCLEOTIDE_INSTANCE_FLOATS *
          Float32Array.BYTES_PER_ELEMENT ||
      gpu.gpuBufferByteLength !== gpu.expectedBufferByteLength ||
      gpu.bufferResident !== true ||
      gpu.bufferSynchronized !== true
    ) {
      failures.push('nucleotide-presentation-gpu-buffer-owner-invalid');
    }
    if (
      gpu.textureResident !== true ||
      gpu.textureResourceLive !== true ||
      gpu.textureAutoGarbageCollect !== false ||
      gpu.atlasBound !== true
    ) {
      failures.push('nucleotide-presentation-gpu-atlas-owner-invalid');
    }
    if (gpu.shaderProgramOwned !== true) {
      failures.push('nucleotide-presentation-gpu-program-owner-invalid');
    }
    const viewportPairs = [
      [gpu.projectionViewportWidthPx, gpu.rendererViewportWidthPx],
      [gpu.projectionViewportHeightPx, gpu.rendererViewportHeightPx],
    ] as const;
    if (
      viewportPairs.some(
        ([projection, screen]) =>
          !finite(projection) ||
          !finite(screen) ||
          projection <= 0 ||
          screen <= 0 ||
          Math.abs(projection - screen) > 0.01
      )
    ) {
      failures.push('nucleotide-presentation-gpu-viewport-mismatch');
    }
    if (
      !finite(gpu.glyphGeometryFontSizePx) ||
      gpu.glyphGeometryFontSizePx <= 0 ||
      !finite(gpu.displayScale) ||
      gpu.displayScale <= 0 ||
      !finite(gpu.displayFontSizePx) ||
      gpu.displayFontSizePx <= 0 ||
      Math.abs(gpu.displayScale * gpu.glyphGeometryFontSizePx - gpu.displayFontSizePx) > 0.0001
    ) {
      failures.push('nucleotide-presentation-gpu-glyph-scale-mismatch');
    }
  }
  return { status: failures.length === 0 ? 'pass' : 'fail', failures };
}

export function classifyIndexedCodonGlyphPresentation(
  snapshot: IndexedCodonGlyphPresentation,
  {
    genomeLengthBp,
    minimumDistinctCodonCount = 1,
    minimumDistinctAminoAcidCount = 1,
  }: {
    readonly genomeLengthBp: number;
    readonly minimumDistinctCodonCount?: number;
    readonly minimumDistinctAminoAcidCount?: number;
  }
): GlyphPresentationScore {
  const failures: string[] = [];
  if (snapshot?.contract !== INDEXED_CODON_GLYPH_PRESENTATION_CONTRACT) {
    failures.push('codon-presentation-contract-invalid');
  }
  if (snapshot?.genomeLengthBp !== genomeLengthBp) {
    failures.push('codon-presentation-complete-genome-identity-invalid');
  }
  const startBp = snapshot?.camera?.startBp;
  const endBp = snapshot?.camera?.endBp;
  if (!finite(startBp) || !finite(endBp) || endBp <= startBp) {
    failures.push('codon-presentation-camera-invalid');
  }
  const visibleBp = snapshot?.visibleBp;
  if (!finite(visibleBp) || visibleBp < 80 || visibleBp > 900) {
    failures.push('codon-presentation-detail-span-invalid');
  }
  if (!sequenceWindowCoversCamera(snapshot?.sequenceWindow ?? null, startBp, endBp)) {
    failures.push('codon-presentation-sequence-window-missing');
  }
  if (!Number.isSafeInteger(snapshot?.codonCarrierCount) || orNaN(snapshot.codonCarrierCount) < 1) {
    failures.push('codon-presentation-cds-carriers-missing');
  }
  if (!Number.isSafeInteger(snapshot?.codonCellCount) || orNaN(snapshot.codonCellCount) < 1) {
    failures.push('codon-presentation-chevron-cells-missing');
  }
  if (!Number.isSafeInteger(snapshot?.codonLetterCount) || orNaN(snapshot.codonLetterCount) < 1) {
    failures.push('codon-presentation-amino-acid-letters-missing');
  }
  if (
    !Number.isSafeInteger(snapshot?.codonUnknownLetterCount) ||
    !Number.isSafeInteger(snapshot?.codonLetterCount) ||
    orNaN(snapshot.codonUnknownLetterCount) >= orNaN(snapshot.codonLetterCount)
  ) {
    failures.push('codon-presentation-amino-acids-unknown-only');
  }
  if (snapshot?.semanticCodonCount !== snapshot?.codonLetterCount) {
    failures.push('codon-presentation-semantic-letter-count-mismatch');
  }
  if (
    !Number.isSafeInteger(snapshot?.distinctCodonCount) ||
    orNaN(snapshot.distinctCodonCount) < minimumDistinctCodonCount
  ) {
    failures.push('codon-presentation-source-codon-diversity-missing');
  }
  if (
    !Number.isSafeInteger(snapshot?.distinctAminoAcidCount) ||
    orNaN(snapshot.distinctAminoAcidCount) < minimumDistinctAminoAcidCount
  ) {
    failures.push('codon-presentation-amino-acid-diversity-missing');
  }
  if (snapshot?.translationMismatchCount !== 0) {
    failures.push('codon-presentation-translation-mismatch');
  }
  const resident = snapshot?.resident;
  if (!Number.isSafeInteger(resident?.pageCount) || orNaN(resident?.pageCount) < 1) {
    failures.push('codon-presentation-resident-pages-missing');
  }
  if (resident?.selectionStatus !== 'ready') {
    failures.push('codon-presentation-resident-selection-not-ready');
  }
  if (
    !Number.isSafeInteger(resident?.selectedPageCount) ||
    orNaN(resident?.selectedPageCount) < 1
  ) {
    failures.push('codon-presentation-selected-pages-missing');
  }
  if (
    !Number.isSafeInteger(resident?.selectedFeatureCount) ||
    orNaN(resident?.selectedFeatureCount) < 1
  ) {
    failures.push('codon-presentation-selected-features-missing');
  }
  if (resident?.missingPageCount !== 0) {
    failures.push('codon-presentation-resident-pages-incomplete');
  }
  if (resident?.coverageComplete !== true || resident?.producerCoverageComplete !== true) {
    failures.push('codon-presentation-producer-coverage-incomplete');
  }
  if (
    !Number.isSafeInteger(snapshot?.coordinatePageRequestCount) ||
    orNaN(snapshot.coordinatePageRequestCount) < 1
  ) {
    failures.push('codon-presentation-coordinate-page-request-missing');
  }
  if (snapshot?.legacyBodyProjectionChromCount !== 0) {
    failures.push('codon-presentation-legacy-body-projection-admitted');
  }
  if (!Array.isArray(snapshot?.visibleBodyOwners) || snapshot.visibleBodyOwners.length !== 1) {
    failures.push('codon-presentation-body-owner-cardinality-invalid');
  }
  if (
    !Array.isArray(snapshot?.annotationBodyOwnerViolations) ||
    snapshot.annotationBodyOwnerViolations.length > 0
  ) {
    failures.push('codon-presentation-body-owner-violation');
  }
  const gpu = snapshot?.gpu;
  if (gpu?.contract !== INDEXED_GLYPH_GPU_OWNERSHIP_CONTRACT || gpu?.supported !== true) {
    failures.push('codon-presentation-gpu-ownership-audit-missing');
  } else {
    if (gpu.owner !== 'codon' || gpu.requiredGlyphCount !== snapshot?.codonLetterCount) {
      failures.push('codon-presentation-gpu-owner-count-invalid');
    }
    for (const [field, failure] of [
      ['missingBatchableCount', 'codon-presentation-gpu-batchable-missing'],
      ['styleKeyMismatchCount', 'codon-presentation-gpu-style-key-mismatch'],
      ['activeTextureMismatchCount', 'codon-presentation-gpu-texture-owner-mismatch'],
      ['returnedTextureCount', 'codon-presentation-gpu-texture-returned-while-visible'],
      ['referenceMismatchCount', 'codon-presentation-gpu-reference-count-mismatch'],
      ['activeTextureAliasCount', 'codon-presentation-gpu-texture-alias'],
    ] as const) {
      if (gpu[field] !== 0) failures.push(failure);
    }
    if (
      Number.isSafeInteger(gpu.distinctTextCount) &&
      orNaN(gpu.distinctTextCount) > 1 &&
      (!Number.isSafeInteger(gpu.distinctTextureCount) || orNaN(gpu.distinctTextureCount) < 2)
    ) {
      failures.push('codon-presentation-gpu-distinct-glyph-collapse');
    }
    if (gpu.distinctTextCount !== snapshot?.distinctAminoAcidCount) {
      failures.push('codon-presentation-semantic-gpu-diversity-mismatch');
    }
  }
  return { status: failures.length === 0 ? 'pass' : 'fail', failures };
}

/**
 * Sets the indexed viewer camera to [start, end] and waits until the renderer
 * reports that range and has completed a frame after the request. Uses the
 * workspace viewer bridge when present and otherwise sets the renderer camera
 * directly, which is the only route in a packaged build.
 */
export async function setIndexedViewport(
  page: Page,
  {
    start,
    end,
    toleranceBp = 2,
    waitMs = 5_000,
  }: {
    readonly start: number;
    readonly end: number;
    readonly toleranceBp?: number;
    readonly waitMs?: number;
  }
): Promise<{ start: number; end: number }> {
  type PresentationObservation = {
    contract: string | null;
    verdict: string | null;
    visibleLiveInstanceCount: number | null;
    instanceId: string | null;
    instanceCreatedAt: number | null;
    operationContract: string | null;
    completedFrameEpoch: number | null;
  };
  const readPresentation = (): Promise<PresentationObservation> =>
    page.evaluate(() => {
      const runtime = window as unknown as {
        __webglRendererOperationSnapshot?: () => {
          contract?: string;
          verdict?: string;
          visibleLiveInstanceCount?: number;
          instanceId?: string;
          instanceCreatedAt?: number;
          operationOracle?: { contract?: string; completedFrameEpoch?: number } | null;
        } | null;
      };
      const bridge = runtime.__webglRendererOperationSnapshot?.() ?? null;
      const operation = bridge?.operationOracle ?? null;
      return {
        contract: bridge?.contract ?? null,
        verdict: bridge?.verdict ?? null,
        visibleLiveInstanceCount: bridge?.visibleLiveInstanceCount ?? null,
        instanceId: bridge?.instanceId ?? null,
        instanceCreatedAt: bridge?.instanceCreatedAt ?? null,
        operationContract: operation?.contract ?? null,
        completedFrameEpoch: operation?.completedFrameEpoch ?? null,
      };
    });
  const readRange = () =>
    page.evaluate(() => {
      const runtime = window as unknown as {
        __webglRenderer?: {
          getCurrentPathMapper?: () => { model?: { viewStartBp: number; viewEndBp: number } };
        };
        __test?: {
          workspaceViewer?: { getLastViewportRange?: () => { start: number; end: number } | null };
        };
      };
      const model = runtime.__webglRenderer?.getCurrentPathMapper?.()?.model;
      return model
        ? { start: model.viewStartBp, end: model.viewEndBp }
        : (runtime.__test?.workspaceViewer?.getLastViewportRange?.() ?? null);
    });
  const setRendererCamera = () =>
    page.evaluate(
      ({ startBp, endBp }) => {
        const runtime = window as unknown as {
          __webglRenderer?: {
            genome?: { length?: number };
            setViewCenterBp?: (bp: number, state: unknown) => void;
          };
          __webglGenome?: { length?: number };
          __webglState?: { zoom: number };
          __webglFireCameraChange?: (reason: 'scroll' | 'zoom') => void;
        };
        const renderer = runtime.__webglRenderer;
        const state = runtime.__webglState;
        const length = renderer?.genome?.length ?? runtime.__webglGenome?.length;
        const visibleBp = endBp - startBp;
        if (!renderer || !state || !(Number(length) > 0) || !(visibleBp > 0)) return false;
        state.zoom = Number(length) / visibleBp;
        renderer.setViewCenterBp?.((startBp + endBp) / 2, state);
        runtime.__webglFireCameraChange?.('zoom');
        return true;
      },
      { startBp: start, endBp: end }
    );

  const before = await readPresentation();
  const bridged = await page.evaluate(
    ({ startBp, endBp }) => {
      const viewer = (
        window as unknown as {
          __test?: { workspaceViewer?: { setViewport?: (range: object) => void } };
        }
      ).__test?.workspaceViewer;
      if (!viewer?.setViewport) return false;
      viewer.setViewport({ start: startBp, end: endBp });
      return true;
    },
    { startBp: start, endBp: end }
  );
  if (!bridged && !(await setRendererCamera())) {
    throw new Error('Neither the viewport bridge nor the renderer camera is available.');
  }

  const deadline = Date.now() + waitMs;
  let rendererCameraRetried = false;
  let last: { range: unknown; presentation: PresentationObservation } | null = null;
  while (Date.now() < deadline) {
    const range = await readRange();
    const presentation = await readPresentation();
    last = { range, presentation };
    const sameRenderer =
      presentation.instanceId === before.instanceId &&
      presentation.instanceCreatedAt === before.instanceCreatedAt;
    const completed = presentation.completedFrameEpoch;
    const presentedAfterRequest =
      presentation.contract === 'active-pixi-linear-renderer-operation-snapshot.v1' &&
      presentation.verdict === 'exactly-one' &&
      presentation.visibleLiveInstanceCount === 1 &&
      presentation.operationContract === 'pixi-linear-renderer-operation-snapshot.v1' &&
      Number.isSafeInteger(completed) &&
      Number(completed) > 0 &&
      (sameRenderer
        ? Number.isSafeInteger(before.completedFrameEpoch) &&
          Number(completed) > Number(before.completedFrameEpoch)
        : before.instanceId === null);
    if (
      range &&
      Math.abs(range.start - start) <= toleranceBp &&
      Math.abs(range.end - end) <= toleranceBp &&
      presentedAfterRequest
    ) {
      return range;
    }
    if (!rendererCameraRetried && Date.now() > deadline - waitMs / 2) {
      rendererCameraRetried = true;
      await setRendererCamera();
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(
    `Timed out setting and presenting viewport ${start}-${end}: ` +
      JSON.stringify({ requested: { start, end, toleranceBp, waitMs }, before, last })
  );
}
