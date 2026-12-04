import { z } from 'zod';
import { parseAnnotationTrackLayout } from '@waypoint/genome-data/annotation-catalog';

const position = z.number().int().nonnegative();
const range = z.object({ start: position, end: position }).strict();
const catalog = z.unknown().transform((value, ctx) => {
  const layout = parseAnnotationTrackLayout(value);
  if (layout.ok) return layout.layout;
  ctx.addIssue({ code: 'custom', message: layout.error });
  return z.NEVER;
});
export const sequencePresentationSchema = z
  .object({
    sequenceAnnotationCatalogLayout: catalog.optional(),
    hiddenAnnotationKeys: z.array(z.string()).max(100000).optional(),
    sequenceOrientation: z.enum(['forward', 'reverse-complement']).optional(),
    sequenceOriginOffset: position.optional(),
    sequenceRendererVisibility: z.enum(['sequence', 'both', 'map']).optional(),
    sequenceViewMode: z.enum(['2d', '1d', 'tracks']).optional(),
    sequenceMapShape: z.enum(['circular', 'linear']).optional(),
    sequenceMapLayout: z.enum(['vertical', 'horizontal']).optional(),
    sequenceMapPlacement: z.enum(['left', 'right', 'top', 'bottom']).optional(),
    sequenceMapPaneWidth: z.number().finite().nullable().optional(),
    sequenceViewportCenterBp: z.number().finite().nullable().optional(),
    sequenceViewportZoomLevel: z.number().finite().positive().nullable().optional(),
    sequenceRanges: z.array(range).max(5000).nullable().optional(),
    selection: range.nullable().optional(),
    sequenceShowAnnotations: z.boolean().optional(),
    sequenceShowTranslation: z.boolean().optional(),
    sequenceShowReverseComplement: z.boolean().optional(),
    sequenceShowPrimers: z.boolean().optional(),
    sequenceShowResidueNumbers: z.boolean().optional(),
    sequenceAnnotationColorMode: z.string().min(1).max(100).optional(),
  })
  .strict();
export function captureSequencePresentation(value: Record<string, unknown>) {
  return sequencePresentationSchema.parse(
    Object.fromEntries(
      Object.keys(sequencePresentationSchema.shape)
        .filter((key) => value[key] != null)
        .map((key) => [key, value[key]])
    )
  );
}
