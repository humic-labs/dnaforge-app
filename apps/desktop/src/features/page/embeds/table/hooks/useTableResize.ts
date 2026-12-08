import {
  useCallback,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react';

type ResizeEvent = ReactPointerEvent | ReactMouseEvent;
export type CommitSize = (index: number, size: number) => void;

export function useTableResize<T extends number | undefined>(
  axis: { coordinate: 'clientX' | 'clientY'; minimum: number; defaultSize: T },
  sizes: Record<number, number>,
  commit?: CommitSize
) {
  const [resizingIndex, setResizingIndex] = useState<number | null>(null);
  const [previewSize, setPreviewSize] = useState<number | null>(null);
  const drag = useRef({ position: 0, size: 0, latest: 0 });

  const getSize = useCallback(
    (index: number): number | T =>
      resizingIndex === index && previewSize !== null
        ? previewSize
        : (sizes[index] ?? axis.defaultSize),
    [axis, resizingIndex, previewSize, sizes]
  );

  const start = useCallback(
    (index: number, event: ResizeEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const initial =
        axis.defaultSize ??
        (event.currentTarget as HTMLElement)?.closest('tr')?.getBoundingClientRect().height ??
        axis.minimum;
      const size = sizes[index] ?? initial;
      drag.current = { position: event[axis.coordinate], size, latest: size };
      setResizingIndex(index);
      setPreviewSize(size);
      const move = (e: MouseEvent) => {
        const current = drag.current;
        current.latest = Math.max(
          axis.minimum,
          current.size + (e[axis.coordinate] - current.position)
        );
        setPreviewSize(current.latest);
      };
      const finish = () => {
        const finalSize = drag.current.latest;
        setResizingIndex(null);
        setPreviewSize(null);
        document.removeEventListener('pointermove', move);
        document.removeEventListener('pointerup', finish);
        document.removeEventListener('mousemove', move);
        document.removeEventListener('mouseup', finish);
        commit?.(index, finalSize);
      };
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', finish);
      document.addEventListener('mousemove', move);
      document.addEventListener('mouseup', finish);
    },
    [axis, sizes, commit]
  );

  return { getSize, start, resizingIndex };
}
