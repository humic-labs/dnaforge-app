import { useRef, useState } from 'react';

type Widths = Record<string, number>;
const minimumWidth = 48;

export function useStoredColumnWidths(storageKey: string, defaults: Widths = {}) {
  const [widths, setWidths] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}');
      const valid = Object.entries(saved).filter(
        ([, width]) => typeof width === 'number' && Number.isFinite(width) && width >= minimumWidth
      );
      return { ...defaults, ...Object.fromEntries(valid) } as Widths;
    } catch {
      return defaults;
    }
  });
  const latest = useRef(widths);

  function update(next: Widths) {
    latest.current = next;
    setWidths(next);
  }

  return {
    widths,
    resize(key: string, width: number) {
      update({ ...latest.current, [key]: Math.max(minimumWidth, width) });
    },
    save() {
      localStorage.setItem(storageKey, JSON.stringify(latest.current));
    },
    reset() {
      update(defaults);
      localStorage.removeItem(storageKey);
    },
  };
}

export type StoredColumnWidths = ReturnType<typeof useStoredColumnWidths>;

export function ColumnWidthHandle({
  sizing,
  column,
  defaultWidth,
  label,
  testId,
}: {
  sizing: StoredColumnWidths;
  column: string;
  defaultWidth: number;
  label?: string;
  testId?: string;
}) {
  const drag = useRef<{ pointerId: number; startX: number; width: number } | null>(null);
  return (
    <span
      role="separator"
      aria-label={label}
      aria-orientation="vertical"
      data-testid={testId}
      title="Drag to resize"
      onPointerDown={(event) => {
        event.preventDefault();
        event.stopPropagation();
        if (drag.current) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = {
          pointerId: event.pointerId,
          startX: event.clientX,
          width: sizing.widths[column] ?? defaultWidth,
        };
      }}
      onPointerMove={(event) => {
        const active = drag.current;
        if (active?.pointerId === event.pointerId)
          sizing.resize(column, active.width + event.clientX - active.startX);
      }}
      onPointerUp={(event) => {
        if (drag.current?.pointerId !== event.pointerId) return;
        drag.current = null;
        sizing.save();
      }}
      onLostPointerCapture={(event) => {
        if (drag.current?.pointerId === event.pointerId) drag.current = null;
      }}
      className="group absolute right-0 top-0 z-10 flex h-full w-2 translate-x-full cursor-col-resize justify-center"
    >
      <span className="h-full w-0.5 rounded-full bg-fg-subtle/40 transition-colors group-hover:bg-accent" />
    </span>
  );
}
