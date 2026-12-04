import { expect, it, vi } from 'vitest';
import {
  alignmentFrame,
  bindTrackSource,
  referenceFrame,
  type TrackInstance,
} from '@waypoint/genome-data';
import { renderTrackInstance } from './render-track-instance';
import { publishTrackInstanceData } from './track-instance-payload';

it('keeps a quantitative payload bound to its reference assembly through rendering', () => {
  const frame = referenceFrame('assembly-A');
  const track = {
    kind: 'quantitative',
    id: 'row',
    label: 'Signal',
    sourceId: 'bigwig',
    binding: bindTrackSource('quantitative-signal', frame),
    visible: true,
  } satisfies TrackInstance;
  expect(
    renderTrackInstance(track, { assemblyId: 'chr1', referenceId: 'assembly-A', order: 0 }).binding
  ).toEqual(track.binding);
  expect(() => renderTrackInstance(track, { assemblyId: 'assembly-B', order: 0 })).toThrow(
    /reference/
  );
  const renderer = { setTrackData: vi.fn() };
  const payload = { records: [{ chrom: 'chr1', start: 1, end: 3, value: -2 }] };
  expect(() =>
    publishTrackInstanceData(renderer, track, payload, referenceFrame('assembly-B'))
  ).toThrow(/frame/);
  expect(() =>
    // @ts-expect-error A genomic quantitative track cannot accept columns of an alignment.
    publishTrackInstanceData(renderer, track, payload, alignmentFrame('assembly-A', 'axis:1'))
  ).toThrow(/frame/);
  expect(renderer.setTrackData).not.toHaveBeenCalled();
  publishTrackInstanceData(renderer, track, payload, frame);
  expect(renderer.setTrackData).toHaveBeenCalledWith('row', payload);
});
