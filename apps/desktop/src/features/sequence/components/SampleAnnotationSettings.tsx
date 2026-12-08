import { useMemo } from 'react';
import type { Feature, SampleAnnotationBand } from '@waypoint/genome-renderer';
import { MenuNativeSelect } from '@waypoint/ui-components';
import {
  REFERENCE_CDS_EFFECT_LABELS,
  referenceCdsEffect,
  type ReferenceCdsPalette,
} from '@waypoint/sequence-utils/sequence-edit-markup';

const FRAMESHIFT_STYLES = ['Copper', 'Blue', 'Classic orange'] as const;
export type FrameshiftStyle = (typeof FRAMESHIFT_STYLES)[number];

type NavigationFeature = Pick<Feature, 'id' | 'start' | 'end' | 'displayName'>;

export function FeatureJump({
  features,
  onJump,
}: {
  features: readonly NavigationFeature[];
  onJump: (feature: NavigationFeature) => void;
}) {
  return (
    <MenuNativeSelect
      density="compact"
      aria-label="Jump to feature"
      defaultValue=""
      onChange={(event) => {
        const feature = features.find((f) => String(f.id) === event.currentTarget.value);
        if (feature) onJump(feature);
        event.currentTarget.value = '';
      }}
    >
      <option value="" disabled>
        Jump to feature…
      </option>
      {features.map((feature) => (
        <option key={feature.id} value={feature.id}>
          {feature.displayName}
        </option>
      ))}
    </MenuNativeSelect>
  );
}

export function MutationLegend({ entries }: { entries: readonly (readonly [string, number])[] }) {
  if (!entries.length) return null;
  return (
    <div
      className="flex flex-wrap items-center gap-x-3 gap-y-1 text-fg-muted"
      aria-label="Protein mutation markup"
    >
      {entries.map(([label, color]) => (
        <span key={label} className="flex items-center gap-1">
          <span
            className="h-2 w-2 rounded-sm"
            style={{ backgroundColor: '#' + color.toString(16).padStart(6, '0') }}
          />
          {label}
        </span>
      ))}
    </div>
  );
}

export function SampleAnnotationSettings({
  band,
  palette,
  style,
  onStyleChange,
  onJump,
}: {
  band: SampleAnnotationBand;
  palette: ReferenceCdsPalette;
  style: FrameshiftStyle;
  onStyleChange: (style: FrameshiftStyle) => void;
  onJump: (feature: NavigationFeature) => void;
}) {
  const entries = useMemo(() => {
    const effects = new Set<keyof typeof REFERENCE_CDS_EFFECT_LABELS>();
    for (const annotation of band) {
      for (const codon of annotation.codons) {
        const effect = referenceCdsEffect(codon.mutation);
        if (effect) effects.add(effect);
      }
    }
    return [...effects].map(
      (effect) => [REFERENCE_CDS_EFFECT_LABELS[effect], palette[effect]] as const
    );
  }, [band, palette]);
  const features = useMemo(
    () =>
      band.map(({ source, geometry }) => ({
        id: source.id,
        displayName:
          source.displayName === source.type
            ? source.type
            : source.displayName + ' · ' + source.type,
        start: geometry.start,
        end: geometry.end,
      })),
    [band]
  );
  return (
    <fieldset className="flex min-w-0 flex-col gap-2 border-t border-border pt-2">
      <legend className="pr-2 font-medium">Sample annotations</legend>
      <FeatureJump features={features} onJump={onJump} />
      <MutationLegend entries={entries} />
      {import.meta.env.DEV && (
        <label className="flex flex-wrap items-center justify-between gap-1">
          Frameshift color (all samples)
          <select
            value={style}
            onChange={(event) => {
              const choice = FRAMESHIFT_STYLES.find((value) => value === event.currentTarget.value);
              if (choice) onStyleChange(choice);
            }}
            className="rounded border border-border bg-bg px-1 py-0.5 text-fg"
          >
            {FRAMESHIFT_STYLES.map((choice) => (
              <option key={choice}>{choice}</option>
            ))}
          </select>
        </label>
      )}
    </fieldset>
  );
}
