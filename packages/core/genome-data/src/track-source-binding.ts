import { z } from 'zod';

const key = z.string().min(1);
export const referenceFrameSchema = z
  .object({ kind: z.literal('reference-bases'), referenceId: key })
  .strict();
export const alignmentFrameSchema = z
  .object({ kind: z.literal('alignment-columns'), referenceId: key, axisRevision: key })
  .strict();
export const readFrameSchema = z
  .object({ kind: z.literal('read-bases'), referenceId: key, readId: key })
  .strict();
export type ReferenceFrame = z.infer<typeof referenceFrameSchema>;
export type AlignmentFrame = z.infer<typeof alignmentFrameSchema>;
export type ReadFrame = z.infer<typeof readFrameSchema>;
export type TrackCoordinateFrame = ReferenceFrame | AlignmentFrame | ReadFrame;
export const referenceFrame = (referenceId: string): ReferenceFrame => ({
  kind: 'reference-bases',
  referenceId,
});
export const alignmentFrame = (referenceId: string, axisRevision: string): AlignmentFrame => ({
  kind: 'alignment-columns',
  referenceId,
  axisRevision,
});
export const readFrame = (referenceId: string, readId: string): ReadFrame => ({
  kind: 'read-bases',
  referenceId,
  readId,
});

const coordinates = {
  'reference-sequence': 'reference-bases',
  'sanger-trace': 'trace-samples-at-read-calls',
  'aligned-read': 'alignment-columns',
  'sample-consensus': 'alignment-columns',
  features: 'reference-intervals',
  'base-measurements': 'reference-bases',
  peaks: 'reference-intervals',
  'quantitative-signal': 'reference-intervals',
  variants: 'reference-intervals',
  'aligned-reads': 'reference-intervals',
  cytobands: 'reference-intervals',
  'signal-and-reads': 'reference-intervals',
} as const;
type SourceKind = keyof typeof coordinates;
type DisplayFrame<K extends SourceKind> = K extends 'sanger-trace'
  ? TrackCoordinateFrame
  : K extends 'quantitative-signal' ? ReferenceFrame | AlignmentFrame
  : K extends 'aligned-read' | 'sample-consensus'
    ? AlignmentFrame
    : ReferenceFrame;

export function bindTrackSource<K extends SourceKind, F extends DisplayFrame<NoInfer<K>>>(
  sourceKind: K,
  frame: F
) {
  return { sourceKind, nativeCoordinates: coordinates[sourceKind], frame };
}
export function sourceBindingSchema<K extends SourceKind, F extends z.ZodTypeAny>(
  kind: K,
  frame: F
) {
  return z
    .object({ sourceKind: z.literal(kind), nativeCoordinates: z.literal(coordinates[kind]), frame })
    .strict();
}

export function equalTrackFrames(a: TrackCoordinateFrame, b: TrackCoordinateFrame): boolean {
  if (a.referenceId !== b.referenceId) return false;
  switch (a.kind) {
    case 'reference-bases':
      return b.kind === a.kind;
    case 'read-bases':
      return b.kind === a.kind && b.readId === a.readId;
    case 'alignment-columns':
      return b.kind === a.kind && b.axisRevision === a.axisRevision;
  }
}
