import { codonEdgeShift } from '@waypoint/sequence-utils/rendering';
import type { CodonEdge } from '../../../biology/codon-edges';
import type { Pos2, Pos3 } from '../shared/path-types';

export type CodonCellGeometry = {
  pts: number[];
  startPos: Pos3;
  endPos: Pos3;
  midPos: Pos3;
  leftEdge: CodonEdge;
  rightEdge: CodonEdge;
  visualStartBp?: number;
};

export function buildLinearCellGeometry(
  x1: number,
  x2: number,
  cy: number,
  startPos: Pos3,
  endPos: Pos3,
  midPos: Pos3,
  halfH: number,
  depth: number,
  dir: 1 | -1,
  leftEdge: CodonEdge,
  rightEdge: CodonEdge
): CodonCellGeometry {
  const top = cy - halfH;
  const bot = cy + halfH;
  const points = [x1, top, x2, top];
  const right = codonEdgeShift(rightEdge, 'right', dir);
  const left = codonEdgeShift(leftEdge, 'left', dir);
  if (right) points.push(x2 + right * depth, cy);
  points.push(x2, bot, x1, bot);
  if (left) points.push(x1 + left * depth, cy);

  return { pts: points, startPos, endPos, midPos, leftEdge, rightEdge };
}

export function orderCellsForStrip(
  cells: CodonCellGeometry[],
  featureStartBoundaryBp: number,
  genomeLength: number
): CodonCellGeometry[] {
  if (cells.length <= 1) return cells;
  return [...cells].sort((a, b) => {
    const aDist = unwrappedDistanceFrom(
      featureStartBoundaryBp,
      a.visualStartBp ?? featureStartBoundaryBp,
      genomeLength
    );
    const bDist = unwrappedDistanceFrom(
      featureStartBoundaryBp,
      b.visualStartBp ?? featureStartBoundaryBp,
      genomeLength
    );
    return aDist - bDist;
  });
}

function unwrappedDistanceFrom(startBp: number, bp: number, genomeLength: number): number {
  if (genomeLength <= 0) return bp - startBp;
  let unwrapped = bp;
  while (unwrapped < startBp - 1e-6) unwrapped += genomeLength;
  return unwrapped - startBp;
}

export function buildOuterStripPoints(
  cells: CodonCellGeometry[],
  halfH: number,
  depth: number,
  dir: 1 | -1
): number[] {
  const first = cells[0];
  const last = cells[cells.length - 1];
  const pts: number[] = [];

  pushPoint(pts, offsetNormal(first.startPos, -halfH));
  for (const cell of cells) pushPoint(pts, offsetNormal(cell.endPos, -halfH));
  const right = codonEdgeShift(last.rightEdge, 'right', dir);
  if (right) pushPoint(pts, offsetTangent(last.endPos, right * depth));
  pushPoint(pts, offsetNormal(last.endPos, halfH));

  for (let i = cells.length - 1; i >= 0; i--) {
    pushPoint(pts, offsetNormal(cells[i].startPos, halfH));
  }
  const left = codonEdgeShift(first.leftEdge, 'left', dir);
  if (left) pushPoint(pts, offsetTangent(first.startPos, left * depth));
  return pts;
}

export function offsetNormal(pos: Pos3, distance: number): Pos2 {
  return {
    x: pos.x - Math.sin(pos.angle) * distance,
    y: pos.y + Math.cos(pos.angle) * distance,
  };
}

export function offsetTangent(pos: Pos3, distance: number): Pos2 {
  return {
    x: pos.x + Math.cos(pos.angle) * distance,
    y: pos.y + Math.sin(pos.angle) * distance,
  };
}

function pushPoint(points: number[], point: Pos2): void {
  points.push(point.x, point.y);
}
