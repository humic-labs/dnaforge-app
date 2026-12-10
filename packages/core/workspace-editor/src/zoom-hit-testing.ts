import type { SequenceLayout, WorkspaceEditorConfig } from './types';
import { getPositionFromCoordinates } from './useSequenceLayout';
import { computeLineTrackPositions } from './line-track-layout';
import { paintedRowBackgroundBounds } from './row-background-geometry';
import {
  absoluteRowIndexForY,
  bpForAbsoluteRowIndex,
  getScrollYForSequencePosition,
} from './layout-utils';

export function bpAtCursor(
  layout: SequenceLayout | null,
  config: WorkspaceEditorConfig | null,
  container: HTMLElement | null,
  clientX: number,
  clientY: number
): number | null {
  if (!container || !layout?.lines?.length || !config) return null;
  const rect = container.getBoundingClientRect();
  const x = clientX - rect.left;
  const yBase = container.scrollTop + (clientY - rect.top);
  const direct = getPositionFromCoordinates(x, yBase, layout, config);
  if (direct !== null && direct !== undefined) return direct;
  const maxDy = Math.max(60, Math.ceil((config.rowHeight ?? 20) * 3));
  for (let dy = 1; dy <= maxDy; dy++) {
    const up = getPositionFromCoordinates(x, yBase - dy, layout, config);
    if (up !== null && up !== undefined) return up;
    const down = getPositionFromCoordinates(x, yBase + dy, layout, config);
    if (down !== null && down !== undefined) return down;
  }
  return null;
}

function findLineForContentY(layout: SequenceLayout, y: number): SequenceLayout['lines'][0] | null {
  const rowGap = layout.summary?.rowGapPx ?? 32;
  for (let idx = 0; idx < layout.lines.length; idx++) {
    const line = layout.lines[idx];
    const nextLine = layout.lines[idx + 1];
    const lineEnd = nextLine ? nextLine.y : layout.totalHeight;
    if (y >= line.y && y < lineEnd) {
      return nextLine && y >= nextLine.y - rowGap ? nextLine : line;
    }
  }
  return null;
}

function normalizeBp(position: number, layout: SequenceLayout): number {
  const seqLen = layout.sequenceLength || layout.summary?.seqLength || 0;
  if (seqLen <= 0) return Math.max(0, position);
  if (layout.isCircular || layout.summary?.isCircular) {
    return ((position % seqLen) + seqLen) % seqLen;
  }
  return Math.max(0, Math.min(seqLen - 1, position));
}

export function bpAtCursorForZoom(
  layout: SequenceLayout | null,
  config: WorkspaceEditorConfig | null,
  container: HTMLElement | null,
  clientX: number,
  clientY: number
): number | null {
  if (!container || !layout?.lines?.length || !config) return null;

  const rect = container.getBoundingClientRect();
  const x = clientX - rect.left;
  if (x < config.marginLeft || config.charWidth <= 0) return null;

  const y = container.scrollTop + (clientY - rect.top);
  let paintedLine: SequenceLayout['lines'][0] | undefined;
  if (config.overviewLod !== true && config.lodLevel !== 'density') {
    for (let i = layout.lines.length - 1; i >= 0; i--) {
      const line = layout.lines[i];
      const bounds = paintedRowBackgroundBounds(computeLineTrackPositions(line, config));
      if (y >= bounds.y && y < bounds.y + bounds.height) {
        paintedLine = line;
        break;
      }
    }
  }
  const direct = getPositionFromCoordinates(
    x,
    y,
    paintedLine ? { ...layout, lines: [paintedLine] } : layout,
    config
  );
  if (direct !== null && direct !== undefined) return normalizeBp(direct, layout);

  let rowStart: number | null = null;
  let charsInRow = 0;
  let rowXOffset = 0;

  if (paintedLine) {
    rowStart = paintedLine.startPos;
    charsInRow = paintedLine.sequence.length;
    rowXOffset = paintedLine.xOffset ?? 0;
  } else if (layout.summary?.rowYOffsets?.length) {
    const rowIndex = absoluteRowIndexForY(y, layout.summary);
    const line = layout.lines.find((row) => row.lineIndex === rowIndex);
    rowStart = line?.startPos ?? bpForAbsoluteRowIndex(rowIndex, layout.summary);
    charsInRow = line?.sequence.length ?? layout.summary.cpr;
    rowXOffset = line?.xOffset ?? 0;
  } else {
    const line = findLineForContentY(layout, y);
    if (!line) return null;
    rowStart = line.startPos;
    charsInRow = line.sequence.length;
    rowXOffset = line.xOffset ?? 0;
  }

  if (rowStart === null || rowStart < 0 || charsInRow <= 0) return null;
  const xInSequence = x - config.marginLeft - rowXOffset;
  const charIndex = Math.max(
    0,
    Math.min(charsInRow - 1, Math.round(xInSequence / config.charWidth))
  );
  return normalizeBp(rowStart + charIndex, layout);
}

export function rowTopForBp(layout: SequenceLayout | null, bp: number): number | null {
  if (!layout?.lines?.length) return null;
  return getScrollYForSequencePosition(bp, layout, true);
}
