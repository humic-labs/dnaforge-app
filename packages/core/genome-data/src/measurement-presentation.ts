import { z } from 'zod';
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/u);
const finite = z.number().finite();
const scaleSchema = z
  .object({
    kind: z.literal('continuous'),
    domain: z.tuple([finite, finite]),
    colors: z.array(hex).min(2).max(32),
    missingColor: hex,
    transform: z.enum(['linear', 'log10']),
    quantization: z.number().int().min(1).max(256).optional(),
  })
  .strict()
  .superRefine((scale, context) => {
    if (
      scale.domain[0] >= scale.domain[1] ||
      (scale.transform === 'log10' && scale.domain[0] <= 0)
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Choose an increasing valid color domain.',
      });
    }
  });
const styleSchema = z
  .object({
    geometry: z.enum(['bars', 'band', 'points', 'arcs', 'matrix']),
    colorScale: scaleSchema,
  })
  .strict();
export const measurementPresentationSchema = z
  .object({
    sampleId: z.string().trim().min(1).max(512),
    style: styleSchema,
    annotationColors: z.boolean(),
    signalVisible: z.boolean(),
  })
  .strict();
