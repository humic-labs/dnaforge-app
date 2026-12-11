import {
  forEachStadiumProjection,
  hitTestStadium,
  sizeStadium,
  computeOffsetPoint,
  seqPosToPoint,
  type StadiumDimensions,
} from '@waypoint/sequence-utils/rendering';
export { computeOffsetPoint, seqPosToPoint, type StadiumDimensions };
export {
  getViewOffsetForPosition,
  normalizedPosToPoint,
  type StadiumPoint,
} from '@waypoint/sequence-utils/rendering';

export function getStadiumDimensions(
  width: number,
  height: number,
  morphToCircle: number = 0
): StadiumDimensions {
  return sizeStadium(width, height, morphToCircle, 'preserve-height');
}

export function createStadiumArcPath(
  startPos: number,
  endPos: number,
  seqLength: number,
  viewOffset: number,
  dims: StadiumDimensions,
  padding: number = 0,
  arcOffset: number = 0,
  reverse: boolean = false
): string {
  const points = sampleStadiumCenterline(
    startPos,
    endPos,
    seqLength,
    viewOffset,
    dims,
    padding,
    arcOffset
  );
  if (reverse) points.reverse();
  return pointsToPolyline(points);
}

export function sampleStadiumCenterline(
  startPos: number,
  endPos: number,
  seqLength: number,
  viewOffset: number,
  dims: StadiumDimensions,
  padding: number,
  arcOffset: number
): { x: number; y: number }[] {
  let effectiveEnd = endPos;
  if (endPos < startPos) {
    effectiveEnd = endPos + seqLength;
  }
  const featureLength = effectiveEnd - startPos;
  const numSegments = Math.max(120, Math.ceil(featureLength / 3));
  const points: { x: number; y: number }[] = [];

  for (let i = 0; i <= numSegments; i++) {
    const t = i / numSegments;
    const pos = (startPos + t * featureLength) % seqLength;
    const basePoint = seqPosToPoint(pos, seqLength, viewOffset, dims, padding);
    points.push(computeOffsetPoint(basePoint, arcOffset));
  }

  return points;
}

export function pointsToPolyline(points: { x: number; y: number }[]): string {
  if (points.length < 2) return '';
  let path = `M ${points[0].x.toFixed(2)} ${points[0].y.toFixed(2)}`;
  for (let i = 1; i < points.length; i++) {
    path += ` L ${points[i].x.toFixed(2)} ${points[i].y.toFixed(2)}`;
  }
  return path;
}

export function createFilledArcWithArrow(
  startPos: number,
  endPos: number,
  seqLength: number,
  viewOffset: number,
  dims: StadiumDimensions,
  padding: number = 0,
  arcOffset: number = 0,
  strokeWidth: number = 2,
  direction: 'forward' | 'reverse' | 'none' = 'none',
  arrowSize: number = 4,
  minLengthForArrow: number = 12
): string {
  let effectiveEnd = endPos;
  const wrapsAround = endPos < startPos;
  if (wrapsAround) {
    effectiveEnd = endPos + seqLength;
  }
  const featureLength = effectiveEnd - startPos;

  if (wrapsAround && featureLength > seqLength * 0.5) {
    const path1 = createFilledArcSegment(
      startPos,
      seqLength,
      seqLength,
      viewOffset,
      dims,
      padding,
      arcOffset,
      strokeWidth,
      direction === 'reverse' ? direction : 'none',
      arrowSize,
      minLengthForArrow
    );
    const path2 = createFilledArcSegment(
      0,
      endPos,
      seqLength,
      viewOffset,
      dims,
      padding,
      arcOffset,
      strokeWidth,
      direction === 'forward' ? direction : 'none',
      arrowSize,
      minLengthForArrow
    );
    return `${path1} ${path2}`;
  }

  return createFilledArcSegment(
    startPos,
    effectiveEnd,
    seqLength,
    viewOffset,
    dims,
    padding,
    arcOffset,
    strokeWidth,
    direction,
    arrowSize,
    minLengthForArrow
  );
}

function createFilledArcSegment(
  startPos: number,
  effectiveEnd: number,
  seqLength: number,
  viewOffset: number,
  dims: StadiumDimensions,
  padding: number,
  arcOffset: number,
  strokeWidth: number,
  direction: 'forward' | 'reverse' | 'none',
  arrowSize: number,
  minLengthForArrow: number
): string {
  const numSegments = Math.max(120, Math.ceil(Math.abs(effectiveEnd - startPos) / 3));
  const halfWidth = strokeWidth / 2;
  const featureLength = effectiveEnd - startPos;

  const centerPoints: { x: number; y: number; angle: number; segment: string }[] = [];
  for (let i = 0; i <= numSegments; i++) {
    const t = i / numSegments;
    const pos = (startPos + t * featureLength) % seqLength;
    const basePoint = seqPosToPoint(pos, seqLength, viewOffset, dims, padding);
    const offsetPoint = computeOffsetPoint(basePoint, arcOffset);
    centerPoints.push({
      x: offsetPoint.x,
      y: offsetPoint.y,
      angle: basePoint.angle,
      segment: basePoint.segment,
    });
  }

  if (centerPoints.length < 2) return '';

  const outerPoints: { x: number; y: number }[] = [];
  const innerPoints: { x: number; y: number }[] = [];

  for (let i = 0; i < centerPoints.length; i++) {
    const pt = centerPoints[i];
    const perpAngle = pt.angle - Math.PI / 2;

    outerPoints.push({
      x: pt.x + halfWidth * Math.cos(perpAngle),
      y: pt.y + halfWidth * Math.sin(perpAngle),
    });
    innerPoints.push({
      x: pt.x - halfWidth * Math.cos(perpAngle),
      y: pt.y - halfWidth * Math.sin(perpAngle),
    });
  }

  const pathParts: string[] = [];

  const arrowLength = arrowSize * 1.5;

  const totalLength = outerPoints.reduce((acc, pt, i) => {
    if (i === 0) return 0;
    const prev = outerPoints[i - 1];
    return acc + Math.sqrt((pt.x - prev.x) ** 2 + (pt.y - prev.y) ** 2);
  }, 0);

  const showArrow = totalLength >= minLengthForArrow;

  if (direction === 'reverse' && showArrow) {
    const firstCenter = centerPoints[0];

    let outerBaseIdx = 0;
    let innerBaseIdx = 0;
    for (let i = 1; i < outerPoints.length; i++) {
      const dx = outerPoints[i].x - outerPoints[0].x;
      const dy = outerPoints[i].y - outerPoints[0].y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist >= arrowLength) {
        outerBaseIdx = i;
        break;
      }
    }
    for (let i = 1; i < innerPoints.length; i++) {
      const dx = innerPoints[i].x - innerPoints[0].x;
      const dy = innerPoints[i].y - innerPoints[0].y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist >= arrowLength) {
        innerBaseIdx = i;
        break;
      }
    }

    pathParts.push(`M ${firstCenter.x.toFixed(2)} ${firstCenter.y.toFixed(2)}`);
    pathParts.push(
      `L ${outerPoints[outerBaseIdx].x.toFixed(2)} ${outerPoints[outerBaseIdx].y.toFixed(2)}`
    );
    for (let i = outerBaseIdx + 1; i < outerPoints.length; i++) {
      pathParts.push(`L ${outerPoints[i].x.toFixed(2)} ${outerPoints[i].y.toFixed(2)}`);
    }
    for (let i = innerPoints.length - 1; i >= innerBaseIdx; i--) {
      pathParts.push(`L ${innerPoints[i].x.toFixed(2)} ${innerPoints[i].y.toFixed(2)}`);
    }
    pathParts.push('Z');
  } else if (direction === 'forward' && showArrow) {
    const lastCenter = centerPoints[centerPoints.length - 1];

    let outerBaseIdx = outerPoints.length - 1;
    let innerBaseIdx = innerPoints.length - 1;
    for (let i = outerPoints.length - 2; i >= 0; i--) {
      const dx = outerPoints[i].x - outerPoints[outerPoints.length - 1].x;
      const dy = outerPoints[i].y - outerPoints[outerPoints.length - 1].y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist >= arrowLength) {
        outerBaseIdx = i;
        break;
      }
    }
    for (let i = innerPoints.length - 2; i >= 0; i--) {
      const dx = innerPoints[i].x - innerPoints[innerPoints.length - 1].x;
      const dy = innerPoints[i].y - innerPoints[innerPoints.length - 1].y;
      const dist = Math.sqrt(dx * dx + dy * dy);
      if (dist >= arrowLength) {
        innerBaseIdx = i;
        break;
      }
    }

    pathParts.push(`M ${outerPoints[0].x.toFixed(2)} ${outerPoints[0].y.toFixed(2)}`);
    for (let i = 1; i <= outerBaseIdx; i++) {
      pathParts.push(`L ${outerPoints[i].x.toFixed(2)} ${outerPoints[i].y.toFixed(2)}`);
    }
    pathParts.push(`L ${lastCenter.x.toFixed(2)} ${lastCenter.y.toFixed(2)}`);
    for (let i = innerBaseIdx; i >= 0; i--) {
      pathParts.push(`L ${innerPoints[i].x.toFixed(2)} ${innerPoints[i].y.toFixed(2)}`);
    }
    pathParts.push('Z');
  } else {
    pathParts.push(`M ${outerPoints[0].x.toFixed(2)} ${outerPoints[0].y.toFixed(2)}`);
    for (let i = 1; i < outerPoints.length; i++) {
      pathParts.push(`L ${outerPoints[i].x.toFixed(2)} ${outerPoints[i].y.toFixed(2)}`);
    }
    for (let i = innerPoints.length - 1; i >= 0; i--) {
      pathParts.push(`L ${innerPoints[i].x.toFixed(2)} ${innerPoints[i].y.toFixed(2)}`);
    }
    pathParts.push('Z');
  }

  return pathParts.join(' ');
}

export function getChevronPositions(
  startPos: number,
  endPos: number,
  seqLength: number,
  viewOffset: number,
  dims: StadiumDimensions,
  padding: number = 0,
  arcOffset: number = 0,
  direction: 'forward' | 'reverse' | 'none' = 'none'
): Array<{ x: number; y: number; angle: number }> {
  if (direction === 'none') return [];

  let effectiveEnd = endPos;
  if (endPos < startPos) {
    effectiveEnd = endPos + seqLength;
  }
  const featureLength = effectiveEnd - startPos;

  if (featureLength < 50) return [];

  const positions: Array<{ x: number; y: number; angle: number }> = [];

  const chevronOffsets = [0.12, 0.16, 0.84, 0.88];

  for (const t of chevronOffsets) {
    const pos = (startPos + t * featureLength) % seqLength;
    const basePoint = seqPosToPoint(pos, seqLength, viewOffset, dims, padding);
    const offsetPoint = computeOffsetPoint(basePoint, arcOffset);

    const angle = direction === 'forward' ? basePoint.angle : basePoint.angle + Math.PI;

    positions.push({
      x: offsetPoint.x,
      y: offsetPoint.y,
      angle,
    });
  }

  return positions;
}

export function getFeatureArcEndpoint(
  startPos: number,
  endPos: number,
  seqLength: number,
  viewOffset: number,
  dims: StadiumDimensions,
  padding: number = 0,
  arcOffset: number = 0,
  direction: 'forward' | 'reverse' | 'none' = 'forward'
): { x: number; y: number; angle: number } | null {
  if (direction === 'none') return null;

  const targetPos = direction === 'forward' ? endPos : startPos;
  const basePoint = seqPosToPoint(targetPos, seqLength, viewOffset, dims, padding);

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

  const angle = direction === 'forward' ? basePoint.angle : basePoint.angle + Math.PI;

  return {
    x: basePoint.x + offsetX,
    y: basePoint.y + offsetY,
    angle,
  };
}

export function createStadiumBackbonePath(dims: StadiumDimensions, padding: number = 0): string {
  const { straightLength, radius } = dims;

  const leftCapCenterX = padding + radius;
  const rightCapCenterX = padding + radius + straightLength;
  const _centerY = padding + radius;

  const topY = padding;
  const bottomY = padding + 2 * radius;

  if (straightLength <= 0) {
    return `
      M ${leftCapCenterX} ${topY}
      A ${radius} ${radius} 0 1 1 ${leftCapCenterX} ${bottomY}
      A ${radius} ${radius} 0 1 1 ${leftCapCenterX} ${topY}
      Z
    `.trim();
  }

  return `
    M ${leftCapCenterX} ${topY}
    L ${rightCapCenterX} ${topY}
    A ${radius} ${radius} 0 0 1 ${rightCapCenterX} ${bottomY}
    L ${leftCapCenterX} ${bottomY}
    A ${radius} ${radius} 0 0 1 ${leftCapCenterX} ${topY}
    Z
  `.trim();
}

export function clickToSeqPos(
  clickX: number,
  clickY: number,
  dims: StadiumDimensions,
  padding: number,
  seqLength: number,
  viewOffset: number,
  customTolerance?: number
): number | null {
  const normalizedPos = hitTestStadium(clickX, clickY, dims, padding, customTolerance ?? 15);
  if (normalizedPos === null) return null;

  const seqPos = (normalizedPos * seqLength + viewOffset + seqLength) % seqLength;
  return Math.round(seqPos);
}

export function closestSeqPosOnBackbone(
  clickX: number,
  clickY: number,
  dims: StadiumDimensions,
  padding: number,
  seqLength: number,
  viewOffset: number
): number {
  let bestDistSq: number | undefined;
  let bestPosition = 0;
  const contour = { radius: dims.radius, topY: padding, bottomY: padding + 2 * dims.radius };
  forEachStadiumProjection(clickX, clickY, dims, padding, contour, (_segment, normalizedPos, distSq) => {
    if (bestDistSq === undefined || distSq < bestDistSq) {
      bestDistSq = distSq;
      bestPosition = normalizedPos;
    }
  });
  const seqPos = (bestPosition * seqLength + viewOffset + seqLength) % seqLength;
  return Math.round(seqPos);
}

export function createFilledHighlightArc(
  startPos: number,
  endPos: number,
  seqLength: number,
  viewOffset: number,
  dims: StadiumDimensions,
  padding: number = 0,
  innerOffset: number = 0,
  outerOffset: number = -20
): string {
  let effectiveEnd = endPos;
  const wrapsAround = endPos < startPos;
  if (wrapsAround) {
    effectiveEnd = endPos + seqLength;
  }
  const featureLength = effectiveEnd - startPos;

  if (wrapsAround && featureLength > seqLength * 0.5) {
    const path1 = createFilledHighlightArcSegment(
      startPos,
      seqLength,
      seqLength,
      viewOffset,
      dims,
      padding,
      innerOffset,
      outerOffset
    );
    const path2 = createFilledHighlightArcSegment(
      0,
      endPos,
      seqLength,
      viewOffset,
      dims,
      padding,
      innerOffset,
      outerOffset
    );
    return `${path1} ${path2}`;
  }

  return createFilledHighlightArcSegment(
    startPos,
    effectiveEnd,
    seqLength,
    viewOffset,
    dims,
    padding,
    innerOffset,
    outerOffset
  );
}

function createFilledHighlightArcSegment(
  startPos: number,
  effectiveEnd: number,
  seqLength: number,
  viewOffset: number,
  dims: StadiumDimensions,
  padding: number,
  innerOffset: number,
  outerOffset: number
): string {
  const numSegments = Math.max(120, Math.ceil(Math.abs(effectiveEnd - startPos) / 3));
  const featureLength = effectiveEnd - startPos;

  const innerPoints: { x: number; y: number }[] = [];
  const outerPoints: { x: number; y: number }[] = [];

  for (let i = 0; i <= numSegments; i++) {
    const t = i / numSegments;
    const pos = (startPos + t * featureLength) % seqLength;
    const basePoint = seqPosToPoint(pos, seqLength, viewOffset, dims, padding);

    const innerPt = computeOffsetPoint(basePoint, innerOffset);
    innerPoints.push(innerPt);

    const outerPt = computeOffsetPoint(basePoint, outerOffset);
    outerPoints.push(outerPt);
  }

  if (innerPoints.length < 2) return '';

  const pathParts: string[] = [];
  pathParts.push(`M ${outerPoints[0].x.toFixed(2)} ${outerPoints[0].y.toFixed(2)}`);
  for (let i = 1; i < outerPoints.length; i++) {
    pathParts.push(`L ${outerPoints[i].x.toFixed(2)} ${outerPoints[i].y.toFixed(2)}`);
  }
  for (let i = innerPoints.length - 1; i >= 0; i--) {
    pathParts.push(`L ${innerPoints[i].x.toFixed(2)} ${innerPoints[i].y.toFixed(2)}`);
  }
  pathParts.push('Z');

  return pathParts.join(' ');
}

export function getFeatureLabelPosition(
  startPos: number,
  endPos: number,
  seqLength: number,
  viewOffset: number,
  dims: StadiumDimensions,
  padding: number = 0,
  arcOffset: number = 0,
  labelOffset: number = 12
): { x: number; y: number; angle: number; segment: string } {
  let effectiveEnd = endPos;
  if (endPos < startPos) {
    effectiveEnd = endPos + seqLength;
  }
  const featureLength = effectiveEnd - startPos;

  const midPos = (startPos + featureLength / 2) % seqLength;
  const basePoint = seqPosToPoint(midPos, seqLength, viewOffset, dims, padding);

  const arcPoint = computeOffsetPoint(basePoint, arcOffset);

  const outwardAngle = basePoint.angle - Math.PI / 2;
  const labelX = arcPoint.x + labelOffset * Math.cos(outwardAngle);
  const labelY = arcPoint.y + labelOffset * Math.sin(outwardAngle);

  return {
    x: labelX,
    y: labelY,
    angle: basePoint.angle,
    segment: basePoint.segment,
  };
}
