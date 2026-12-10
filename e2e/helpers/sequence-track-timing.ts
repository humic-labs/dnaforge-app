export interface TrackMotionSample {
  t: number;
  drawTime: number;
  charWidth: number;
  paintMatchesState: boolean;
  submittedLayoutMatches: boolean;
  distalBands: ReadonlyArray<{
    slot: number;
    height: number;
    gap: number;
    stripeHeight: number;
    stripeTopOffset: number;
    lanes: number;
    cdsLanes: number;
  }>;
}

export function measureTrackAccommodation(samples: readonly TrackMotionSample[]) {
  for (const sample of samples) {
    if (
      !sample.paintMatchesState ||
      !sample.submittedLayoutMatches ||
      !Number.isFinite(sample.drawTime) ||
      sample.drawTime <= 0
    )
      throw new Error('Track timing requires a matching submitted scientific frame');
  }
  const zoomEnd = samples
    .slice(1)
    .reduce(
      (last, sample, i) => (sample.charWidth !== samples[i].charWidth ? sample.drawTime : last),
      0
    );
  const verticalEnd = samples.slice(1).reduce((last, sample, i) => {
    const previous = samples[i];
    const changed = sample.distalBands.some((row) => {
      const old = previous.distalBands.find((item) => item.slot === row.slot);
      return (
        old &&
        Math.max(
          Math.abs(row.height - old.height),
          Math.abs(row.gap - old.gap),
          Math.abs(row.stripeHeight - old.stripeHeight),
          Math.abs(row.stripeTopOffset - old.stripeTopOffset)
        ) > 0.01
      );
    });
    return changed ? sample.drawTime : last;
  }, 0);
  const trackCountChanges = samples.slice(1).reduce(
    (count, sample, i) =>
      count +
      sample.distalBands.filter((row) => {
        const old = samples[i].distalBands.find((item) => item.slot === row.slot);
        return old && (old.lanes !== row.lanes || old.cdsLanes !== row.cdsLanes);
      }).length,
    0
  );
  return { zoomEnd, verticalEnd, tailMs: verticalEnd - zoomEnd, trackCountChanges };
}
