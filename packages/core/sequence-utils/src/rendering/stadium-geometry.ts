export interface StadiumDimensions {
  width: number;
  height: number;
  radius: number;
  straightLength: number;
  totalLength: number;
}

export interface StadiumPoint {
  x: number;
  y: number;
  angle: number;
  segment: 'top' | 'right-cap' | 'bottom' | 'left-cap';
}

export function stadiumSegmentBoundaries(dims: StadiumDimensions) {
  const { straightLength, radius, totalLength } = dims;
  const capLength = Math.PI * radius;
  return {
    topEnd: straightLength / totalLength,
    rightCapEnd: (straightLength + capLength) / totalLength,
    bottomEnd: (2 * straightLength + capLength) / totalLength,
    leftCapEnd: 1.0,
  };
}

export function normalizedPosToPoint(
  normalizedPos: number,
  dims: StadiumDimensions,
  padding: number = 0
): StadiumPoint {
  const pos = ((normalizedPos % 1) + 1) % 1;
  const { straightLength, radius } = dims;
  const bounds = stadiumSegmentBoundaries(dims);

  const leftCenterX = padding + radius;
  const rightCenterX = padding + radius + straightLength;
  const centerY = padding + radius;
  const topY = padding;
  const bottomY = padding + 2 * radius;

  if (straightLength > 0 && pos < bounds.topEnd) {
    const t = pos / bounds.topEnd;
    return { x: leftCenterX + t * straightLength, y: topY, angle: 0, segment: 'top' };
  } else if (pos < bounds.rightCapEnd) {
    const t =
      bounds.topEnd > 0
        ? (pos - bounds.topEnd) / (bounds.rightCapEnd - bounds.topEnd)
        : pos / bounds.rightCapEnd;
    const angle = -Math.PI / 2 + t * Math.PI;
    return {
      x: rightCenterX + radius * Math.cos(angle),
      y: centerY + radius * Math.sin(angle),
      angle: angle + Math.PI / 2,
      segment: 'right-cap',
    };
  } else if (straightLength > 0 && pos < bounds.bottomEnd) {
    const t = (pos - bounds.rightCapEnd) / (bounds.bottomEnd - bounds.rightCapEnd);
    return { x: rightCenterX - t * straightLength, y: bottomY, angle: Math.PI, segment: 'bottom' };
  } else {
    const t = bounds.bottomEnd < 1 ? (pos - bounds.bottomEnd) / (1 - bounds.bottomEnd) : 0;
    const angle = Math.PI / 2 + t * Math.PI;
    return {
      x: leftCenterX + radius * Math.cos(angle),
      y: centerY + radius * Math.sin(angle),
      angle: angle + Math.PI / 2,
      segment: 'left-cap',
    };
  }
}

export function seqPosToPoint(
  seqPos: number,
  seqLength: number,
  viewOffset: number,
  dims: StadiumDimensions,
  padding: number = 0
): StadiumPoint {
  const normalizedPos = ((seqPos - viewOffset) / seqLength + 1) % 1;
  return normalizedPosToPoint(normalizedPos, dims, padding);
}

export function computeOffsetPoint(
  basePoint: StadiumPoint,
  arcOffset: number
): { x: number; y: number } {
  let offsetX = 0;
  let offsetY = 0;

  if (basePoint.segment === 'top') {
    offsetY = arcOffset;
  } else if (basePoint.segment === 'bottom') {
    offsetY = -arcOffset;
  } else {
    const outwardAngle = basePoint.angle - Math.PI / 2;
    offsetX = -arcOffset * Math.cos(outwardAngle);
    offsetY = -arcOffset * Math.sin(outwardAngle);
  }

  return { x: basePoint.x + offsetX, y: basePoint.y + offsetY };
}

export function getViewOffsetForPosition(
  targetPos: number,
  seqLength: number,
  viewContextNormalizedPos: number = 0.125
): number {
  return (targetPos - viewContextNormalizedPos * seqLength + seqLength) % seqLength;
}
