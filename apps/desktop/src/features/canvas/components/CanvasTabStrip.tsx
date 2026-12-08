import type { MouseEventHandler, ReactNode, Ref } from 'react';
import { isHostedBrowserRuntime } from '../../../utils/environment';

interface CanvasTabStripProps {
  panelId: string;
  children: ReactNode;
  stripRef?: Ref<HTMLDivElement>;
  onContextMenu?: MouseEventHandler<HTMLDivElement>;
  trailing?: ReactNode;
}

export function CanvasTabStrip({
  panelId,
  children,
  stripRef,
  onContextMenu,
  trailing,
}: CanvasTabStripProps) {
  return (
    <div
      role="tablist"
      data-testid={isHostedBrowserRuntime() ? 'tabbar-hosted-workspace' : `tabbar-${panelId}`}
      data-tab-bar={panelId}
      className="flex h-9 min-w-0 shrink-0 items-center bg-bg-muted"
      onContextMenu={onContextMenu}
    >
      <div
        ref={stripRef}
        className="canvas-tab-strip-scroll flex min-w-0 flex-1 self-stretch items-stretch overflow-x-auto overflow-y-hidden"
        onContextMenu={onContextMenu}
      >
        {children}
      </div>
      {trailing}
    </div>
  );
}
