import { Container, Graphics, TextStyle } from 'pixi.js';
import {
  REFERENCE_CDS_PALETTES,
  referenceCdsEffect,
  type ReferenceCdsPalette,
} from '@waypoint/sequence-utils/sequence-edit-markup';
import type { CodonInfo } from '../../../biology/translation';
import type { Feature } from '../../../types';
import { TextPool } from '../shared/text-pool';
import { ANNOTATION_BAR_HEIGHT, ANNOTATION_LANE_TOTAL, LABEL_FONT_FAMILY } from '../shared/theme';
import { CodonTrack } from '../tracks/codon-track';
import type { TrackPaintArgs } from './types';

export type SampleAnnotationBand = readonly {
  readonly feature: Feature;
  readonly codons: readonly CodonInfo[];
}[];

export interface SampleAnnotationPresentation {
  readonly sampleAnnotations?: SampleAnnotationBand;
  readonly sampleAnnotationPalette?: ReferenceCdsPalette;
  readonly sampleShowTranslation?: boolean;
  readonly sampleAminoAcidColorScheme?: string;
}

interface BandLayout {
  offsets: number[];
  lanes: number;
  translatedHeight: number;
}

const layouts = new WeakMap<SampleAnnotationBand, BandLayout>();

function layout(band: SampleAnnotationBand): BandLayout {
  const cached = layouts.get(band);
  if (cached) return cached;
  const lanes: boolean[] = [];
  for (const { feature, codons } of band) {
    lanes[feature.lane] = Boolean(lanes[feature.lane] || codons.length);
  }
  const offsets: number[] = [];
  let translatedHeight = 0;
  for (let lane = 0; lane < lanes.length; lane++) {
    offsets.push(translatedHeight);
    translatedHeight += (lanes[lane] ? 2 : 1) * ANNOTATION_LANE_TOTAL;
  }
  const result = { offsets, lanes: lanes.length, translatedHeight };
  layouts.set(band, result);
  return result;
}

export function sampleAnnotationHeight(
  band?: SampleAnnotationBand,
  showTranslation = true
): number {
  if (!band?.length) return 0;
  const sizes = layout(band);
  return showTranslation ? sizes.translatedHeight : sizes.lanes * ANNOTATION_LANE_TOTAL;
}

type Effect = NonNullable<ReturnType<typeof referenceCdsEffect>> | 'unchanged';
type Run = { start: number; end: number; effect: Effect };

const overviewCache = new WeakMap<readonly CodonInfo[], Run[]>();

function overviewRuns(codons: readonly CodonInfo[]): readonly Run[] {
  const cached = overviewCache.get(codons);
  if (cached) return cached;
  const runs: Run[] = [];
  for (const codon of codons) {
    const effect = referenceCdsEffect(codon.mutation) ?? 'unchanged';
    const last = runs.at(-1);
    if (last?.effect === effect && last.end === codon.startBp) last.end = codon.endBp;
    else if (last?.effect === effect && last.start === codon.endBp) last.start = codon.startBp;
    else runs.push({ start: codon.startBp, end: codon.endBp, effect });
  }
  overviewCache.set(codons, runs);
  return runs;
}

export class SampleAnnotationLayer {
  readonly container = new Container();
  private readonly bars = new Graphics();
  private readonly labels: TextPool;
  private readonly translation: CodonTrack;

  constructor(parent: Container) {
    parent.addChild(this.container);
    this.container.addChild(this.bars);
    this.translation = new CodonTrack(this.container);
    this.labels = new TextPool(
      this.container,
      new TextStyle({
        fontFamily: LABEL_FONT_FAMILY,
        fontSize: 10,
        fill: 0xffffff,
      })
    );
  }

  paint(args: TrackPaintArgs, data: SampleAnnotationPresentation, top: number): void {
    this.container.visible = true;
    this.container.y = top;
    this.labels.reset();
    this.translation.reset();
    this.bars.clear();
    const band = data.sampleAnnotations;
    if (!band) return;
    const sizes = layout(band);
    const map = args.pathMapper;
    const showTranslation = data.sampleShowTranslation !== false;
    const context = args.cdsRendering;
    const detail = context && showTranslation ? context.detailProgress : 0;
    const palette = data.sampleAnnotationPalette ?? REFERENCE_CDS_PALETTES[args.theme.mode];
    const state = context && {
      ...context.state,
      hoveredCodon:
        context.state.hoveredCodon?.sampleTrackId === args.layoutEntry.id
          ? { ...context.state.hoveredCodon, sampleTrackId: undefined }
          : null,
      selectedCodons: undefined,
      sequencePresentation: {
        ...context.state.sequencePresentation,
        aminoAcidColorScheme: data.sampleAminoAcidColorScheme,
        cdsComparisonLayout: 'reference-evidence' as const,
        referenceEvidencePalette: palette,
      },
    };

    for (const { feature, codons } of band) {
      const left = Math.max(0, map.bpLeftX(feature.start));
      const right = Math.min(args.viewportWidthPx, map.bpLeftX(feature.end));
      if (right <= left) continue;
      const y = showTranslation
        ? sizes.offsets[feature.lane]
        : feature.lane * ANNOTATION_LANE_TOTAL;
      const midY = y + ANNOTATION_BAR_HEIGHT / 2;
      const segments = feature.segments?.length
        ? feature.segments
        : [{ start: feature.start + 1, end: feature.end }];
      let labelPlaced = false;
      for (const segment of segments) {
        const x = map.bpLeftX(segment.start - 1);
        const end = map.bpLeftX(segment.end);
        const blockLeft = Math.max(0, x);
        const blockRight = Math.min(args.viewportWidthPx, end);
        if (blockRight <= blockLeft) continue;
        const tip = Math.min(5, (blockRight - blockLeft) / 2);
        const forward = feature.direction === 'forward' && end <= args.viewportWidthPx ? tip : 0;
        const reverse = feature.direction === 'reverse' && x >= 0 ? tip : 0;
        this.bars
          .poly([
            blockLeft + reverse,
            y,
            blockRight - forward,
            y,
            blockRight,
            midY,
            blockRight - forward,
            y + ANNOTATION_BAR_HEIGHT,
            blockLeft + reverse,
            y + ANNOTATION_BAR_HEIGHT,
            blockLeft,
            midY,
          ])
          .fill({ color: feature.color, alpha: 0.32 });
        if (
          !labelPlaced &&
          feature.displayName &&
          blockRight - blockLeft >= feature.displayName.length * 6 + 12
        ) {
          const text = this.labels.acquire();
          text.text = feature.displayName;
          text.position.set(blockLeft + 6, midY);
          text.anchor.set(0, 0.5);
          text.tint = args.theme.mode === 'dark' ? 0xe2e8f0 : 0x243149;
          labelPlaced = true;
        }
      }
      if (!showTranslation || !codons.length) continue;
      const codonY = y + ANNOTATION_LANE_TOTAL;
      if (detail < 1) {
        for (const run of overviewRuns(codons)) {
          const x = Math.max(left, map.bpLeftX(run.start));
          const end = Math.min(right, map.bpLeftX(run.end));
          if (end > x)
            this.bars
              .rect(x, codonY, end - x, ANNOTATION_BAR_HEIGHT)
              .fill({ color: palette[run.effect], alpha: 1 - detail });
        }
      }
      if (detail > 0 && state)
        this.translation.renderCodons(
          feature,
          codons,
          map,
          codonY + ANNOTATION_BAR_HEIGHT / 2 - map.fwdStrandTop,
          args.chromosome.length,
          state,
          detail,
          0,
          ANNOTATION_BAR_HEIGHT / 2
        );
    }
  }

  hitTestCodon(x: number, y: number) {
    if (!this.container.visible || y < this.container.y) return null;
    return this.translation.hitTest(x, y - this.container.y);
  }

  destroy(): void {
    this.translation.destroy();
    this.labels.destroy();
    this.container.destroy({ children: true });
  }
}
