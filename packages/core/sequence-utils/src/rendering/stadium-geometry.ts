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

export function sizeStadium(
  width: number,
  height: number,
  morphToCircle: number,
  portrait: 'fit' | 'preserve-height'
): StadiumDimensions {
  const morph = Math.max(0, Math.min(1, morphToCircle));

  if (morph === 0 && (portrait === 'preserve-height' || width >= height)) {
    const radius = height / 2;
    const straightLength = Math.max(0, width - height);
    const capLength = Math.PI * radius;
    const totalLength = 2 * straightLength + 2 * capLength;

    return { width, height, radius, straightLength, totalLength };
  }

  const initialRadius = height / 2;
  const initialStraightLength = Math.max(0, width - height);
  const perimeter = 2 * initialStraightLength + 2 * Math.PI * initialRadius;

  const unscaledStraightLength = initialStraightLength * (1 - morph);
  const unscaledRadius = (perimeter - 2 * unscaledStraightLength) / (2 * Math.PI);

  const unscaledWidth = 2 * unscaledRadius + unscaledStraightLength;
  const unscaledHeight = 2 * unscaledRadius;

  const scaleX = width / unscaledWidth;
  const scaleY = height / unscaledHeight;
  const scale = Math.min(scaleX, scaleY, 1);

  const scaledRadius = unscaledRadius * scale;
  const scaledStraightLength = unscaledStraightLength * scale;
  const scaledWidth = unscaledWidth * scale;
  const scaledHeight = unscaledHeight * scale;

  return {
    width: scaledWidth,
    height: scaledHeight,
    radius: scaledRadius,
    straightLength: scaledStraightLength,
    totalLength: perimeter * scale,
  };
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

export function hitTestStadium(
  clickX: number,
  clickY: number,
  dims: StadiumDimensions,
  padding: number,
  tolerance: number
): number | null {
  const { straightLength, radius } = dims;
  const leftCenterX = padding + radius;
  const rightCenterX = padding + radius + straightLength;
  const centerY = padding + radius;
  const topY = padding;
  const bottomY = padding + 2 * radius;

  const bounds = stadiumSegmentBoundaries(dims);
  let normalizedPos: number | null = null;

  if (
    Math.abs(clickY - topY) <= tolerance &&
    clickX >= leftCenterX &&
    clickX <= rightCenterX &&
    straightLength > 0
  ) {
    const t = (clickX - leftCenterX) / straightLength;
    normalizedPos = t * bounds.topEnd;
  } else if (
    Math.abs(clickY - bottomY) <= tolerance &&
    clickX >= leftCenterX &&
    clickX <= rightCenterX &&
    straightLength > 0
  ) {
    const t = (rightCenterX - clickX) / straightLength;
    normalizedPos = bounds.rightCapEnd + t * (bounds.bottomEnd - bounds.rightCapEnd);
  } else {
    const dxRight = clickX - rightCenterX;
    const dyRight = clickY - centerY;
    const distRight = Math.sqrt(dxRight * dxRight + dyRight * dyRight);

    const dxLeft = clickX - leftCenterX;
    const dyLeft = clickY - centerY;
    const distLeft = Math.sqrt(dxLeft * dxLeft + dyLeft * dyLeft);

    if (Math.abs(distRight - radius) < tolerance && dxRight >= 0) {
      const angle = Math.atan2(dyRight, dxRight);
      const t = (angle + Math.PI / 2) / Math.PI;
      normalizedPos = bounds.topEnd + t * (bounds.rightCapEnd - bounds.topEnd);
    } else if (Math.abs(distLeft - radius) < tolerance && dxLeft <= 0) {
      const angle = Math.atan2(dyLeft, dxLeft);
      let normalizedAngle = angle;
      if (normalizedAngle < Math.PI / 2) normalizedAngle += 2 * Math.PI;
      const t = (normalizedAngle - Math.PI / 2) / Math.PI;
      normalizedPos = bounds.bottomEnd + t * (1 - bounds.bottomEnd);
    }
  }

  return normalizedPos;
}

export function forEachStadiumProjection(
  clickX: number,
  clickY: number,
  dims: StadiumDimensions,
  padding: number,
  contour: { radius: number; topY: number; bottomY: number },
  visit: (
    segment: StadiumPoint['segment'],
    normalizedPos: number,
    distSq: number,
    closestX: number,
    closestY: number
  ) => void
): void {
  const { straightLength, radius } = dims;
  const leftCenterX = padding + radius;
  const rightCenterX = leftCenterX + straightLength;
  const centerY = padding + radius;
  const { radius: offsetRadius, topY, bottomY } = contour;
  const bounds = stadiumSegmentBoundaries(dims);

  if (straightLength > 0) {
    const clampedX = Math.max(leftCenterX, Math.min(rightCenterX, clickX));
    const distSq = (clickX - clampedX) ** 2 + (clickY - topY) ** 2;
    const t = (clampedX - leftCenterX) / straightLength;
    visit('top', t * bounds.topEnd, distSq, clampedX, topY);
  }

  if (straightLength > 0) {
    const clampedX = Math.max(leftCenterX, Math.min(rightCenterX, clickX));
    const distSq = (clickX - clampedX) ** 2 + (clickY - bottomY) ** 2;
    const t = (rightCenterX - clampedX) / straightLength;
    visit(
      'bottom',
      bounds.rightCapEnd + t * (bounds.bottomEnd - bounds.rightCapEnd),
      distSq,
      clampedX,
      bottomY
    );
  }

  {
    const dx = clickX - rightCenterX;
    const dy = clickY - centerY;
    const angle = Math.atan2(dy, dx);
    const clampedAngle = Math.max(-Math.PI / 2, Math.min(Math.PI / 2, angle));
    const closestX = rightCenterX + offsetRadius * Math.cos(clampedAngle);
    const closestY = centerY + offsetRadius * Math.sin(clampedAngle);
    const distSq = (clickX - closestX) ** 2 + (clickY - closestY) ** 2;
    const t = (clampedAngle + Math.PI / 2) / Math.PI;
    visit(
      'right-cap',
      bounds.topEnd + t * (bounds.rightCapEnd - bounds.topEnd),
      distSq,
      closestX,
      closestY
    );
  }

  {
    const dx = clickX - leftCenterX;
    const dy = clickY - centerY;
    const angle = Math.atan2(dy, dx);
    let clampedAngle = angle;
    if (angle > -Math.PI / 2 && angle < Math.PI / 2) {
      clampedAngle = angle < 0 ? -Math.PI / 2 : Math.PI / 2;
    }
    const closestX = leftCenterX + offsetRadius * Math.cos(clampedAngle);
    const closestY = centerY + offsetRadius * Math.sin(clampedAngle);
    const distSq = (clickX - closestX) ** 2 + (clickY - closestY) ** 2;

    let normalizedAngle = clampedAngle;
    if (normalizedAngle < Math.PI / 2) normalizedAngle += 2 * Math.PI;
    const t = (normalizedAngle - Math.PI / 2) / Math.PI;
    visit(
      'left-cap',
      bounds.bottomEnd + t * (1 - bounds.bottomEnd),
      distSq,
      closestX,
      closestY
    );
  }
}
