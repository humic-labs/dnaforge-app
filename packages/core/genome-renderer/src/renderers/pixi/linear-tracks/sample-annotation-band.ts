import { Container } from 'pixi.js';
import type { ReferenceCdsPalette } from '@waypoint/sequence-utils/sequence-edit-markup';
import type { CodonInfo, IntronInfo } from '../../../biology/translation';
import type { Feature, LinearSequencePresentation, RenderState } from '../../../types';
import { IndexedAnnotationOverlay } from '../overlays/annotation-overlay';
import { LinearPathMapper } from '../shared/path-mapper';
import {
  computeUnifiedLayout,
  type UnifiedLayout,
  type UnifiedLayoutInputs,
} from '../shared/track-layout';
import { CodonTrack, renderLinearCodonCarrier } from '../tracks/codon-track';
import type { TrackPaintArgs } from './types';

export type SampleAnnotationBand = readonly {
  readonly source: Readonly<Feature>;
  readonly geometry: Readonly<
    Pick<Feature, 'start' | 'end' | 'segments' | 'exons' | 'cds' | 'lane' | 'cdsLane'>
  >;
  readonly codons: readonly CodonInfo[];
  readonly introns: readonly IntronInfo[];
}[];

export interface SampleAnnotationPresentation {
  readonly sampleAnnotations?: SampleAnnotationBand;
  readonly sampleAnnotationPalette?: ReferenceCdsPalette;
  readonly sampleShowTranslation?: boolean;
  readonly sampleAminoAcidColorScheme?: string;
}

function prepareBand(band: SampleAnnotationBand) {
  const features = band.map(({ source, geometry }) => ({ ...source, ...geometry }));
  const codingFeatures = new Map<
    number,
    { source: 'query'; codons: readonly CodonInfo[]; introns: readonly IntronInfo[] }
  >();
  let maxAnnotationLane = -1;
  let maxCdsLane = -1;
  for (let i = 0; i < features.length; i++) {
    const feature = features[i];
    if (feature.type === 'CDS') maxCdsLane = Math.max(maxCdsLane, feature.cdsLane ?? feature.lane);
    else maxAnnotationLane = Math.max(maxAnnotationLane, feature.lane);
    if (band[i].codons.length || band[i].introns.length)
      codingFeatures.set(feature.id, {
        source: 'query',
        codons: band[i].codons,
        introns: band[i].introns,
      });
  }
  return { features, codingFeatures, maxAnnotationLane, maxCdsLane };
}
const prepared = new WeakMap<SampleAnnotationBand, ReturnType<typeof prepareBand>>();
export interface SampleAnnotationFrame {
  layout: UnifiedLayout;
  height: number;
  content: ReturnType<typeof prepareBand>;
}

export function measureSampleAnnotationLayout(
  data: SampleAnnotationPresentation | null,
  inputs: UnifiedLayoutInputs
): SampleAnnotationFrame | undefined {
  const band = data?.sampleAnnotations;
  if (!band?.length) return;
  let content = prepared.get(band);
  if (!content) {
    content = prepareBand(band);
    prepared.set(band, content);
  }
  const cdsLanes = content.maxCdsLane + 1;
  const layout = computeUnifiedLayout({
    ...inputs,
    annotationLanes: content.maxAnnotationLane + 1,
    cdsLanes,
    translationLanes: cdsLanes > 0 ? 1 : 0,
  });
  return { layout, content, height: layout.annotationBandHeight };
}

export class SampleAnnotationLayer {
  readonly container = new Container();
  private readonly overlay = new IndexedAnnotationOverlay();
  private readonly translation: CodonTrack;
  private content?: SampleAnnotationFrame['content'];
  private parentPresentation?: LinearSequencePresentation;
  private data?: SampleAnnotationPresentation;
  private presentation?: LinearSequencePresentation;
  private renderer?: TrackPaintArgs['renderer'];

  constructor(parent: Container) {
    parent.addChild(this.container);
    this.container.addChild(this.overlay.container);
    this.translation = new CodonTrack(this.container);
  }

  paint(
    args: TrackPaintArgs,
    data: SampleAnnotationPresentation,
    bodyHeight: number,
    frame: SampleAnnotationFrame
  ): void {
    const context = args.cdsRendering;
    if (!context) return;
    const { layout, content } = frame;
    this.container.visible = true;
    this.container.y = bodyHeight - layout.annotationTop;
    if (this.renderer !== args.renderer) {
      this.renderer = args.renderer;
      this.overlay.setRenderer(args.renderer ?? null);
    }
    if (this.content !== content) {
      this.overlay.loadGenome({
        name: args.layoutEntry.id,
        length: args.chromosome.length,
        circular: false,
        features: content.features,
        annotationLayout: {
          maxAnnotationLane: content.maxAnnotationLane,
          maxCdsLane: content.maxCdsLane,
        },
      });
      this.content = content;
    }
    this.overlay.setLayout(layout, content);
    const parent = context.state.sequencePresentation;
    if (
      this.parentPresentation !== parent ||
      this.data !== data ||
      this.presentation?.referenceEvidenceTheme !== args.theme.mode
    ) {
      this.parentPresentation = parent;
      this.data = data;
      this.presentation = {
        ...parent,
        codingFeatures: content.codingFeatures,
        annotationColors: undefined,
        nucleotideChanges: undefined,
        aminoAcidColorScheme: data.sampleAminoAcidColorScheme ?? parent?.aminoAcidColorScheme,
        showTranslation: data.sampleShowTranslation ?? parent?.showTranslation,
        cdsComparisonLayout: 'reference-evidence',
        referenceEvidenceTheme: args.theme.mode,
        referenceEvidencePalette: data.sampleAnnotationPalette,
      };
    }
    const hover = context.state.hoveredCodon;
    const state: RenderState = {
      ...context.state,
      sequencePresentation: this.presentation,
      hoveredCodon:
        hover?.sampleTrackId === args.layoutEntry.id
          ? { ...hover, sampleTrackId: undefined }
          : null,
      selectedCodons: undefined,
    };
    const map = args.pathMapper;
    const path = LinearPathMapper.fromUnifiedLayout(
      layout,
      args.viewportWidthPx,
      1 / map.pixelsPerBp,
      map.viewStartBp,
      map.viewEndBp,
      content.maxAnnotationLane + 1,
      content.maxCdsLane + 1,
      args.viewportHeightPx
    );
    this.overlay.render(path, state, layout.annotationTop, layout.annotationHeight);
    this.translation.reset();
    if (this.presentation?.showTranslation === false || !layout.sequenceVisible) return;
    for (const feature of content.features) {
      const record = content.codingFeatures.get(feature.id);
      if (!record || !path.isFeatureVisible(feature.start, feature.end - feature.start)) continue;
      renderLinearCodonCarrier(
        this.translation,
        feature,
        record,
        path,
        layout,
        state,
        args.chromosome.length,
        this.overlay.getFeatureRenderOffset(feature)
      );
    }
  }

  hitTestCodon(x: number, y: number) {
    if (!this.container.visible) return null;
    return this.translation.hitTest(x, y - this.container.y);
  }

  destroy(): void {
    this.overlay.destroy();
    this.translation.destroy();
    this.container.destroy({ children: true });
  }
}
