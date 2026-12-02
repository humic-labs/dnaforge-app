import { useCallback, useEffect, useRef, useState } from 'react';
import { platform } from '../../../platform';

type SourceInput = { path: string; workspaceRoot: string; expectedSize: number };
type SourceAnchor = { offset: number; revision: string };
type Handoff =
  | { kind: 'reading' }
  | { kind: 'mapping-unavailable' }
  | { kind: 'presenting'; sessionId: string; commandId: number; anchor: SourceAnchor }
  | { kind: 'indexed' };

export function useIndexedSourcePreview({
  source,
  readySessionId,
  jumpToBase,
}: {
  source: SourceInput | null;
  readySessionId: string | null;
  jumpToBase: (start0: number) => number | undefined;
}) {
  const [anchor, setAnchor] = useState<SourceAnchor | null>(null);
  const latestAnchor = useRef<SourceAnchor | null>(null);
  const [handoff, setHandoff] = useState<Handoff>({ kind: 'reading' });
  const latestHandoff = useRef(handoff);
  latestHandoff.current = handoff;
  const setDisplayedAnchor = useCallback((next: SourceAnchor) => {
    if (
      latestAnchor.current?.offset === next.offset &&
      latestAnchor.current.revision === next.revision
    )
      return;
    latestAnchor.current = next;
    setAnchor(next);
  }, []);
  const setReadable = useCallback((readable: boolean) => {
    if (!readable) setHandoff({ kind: 'indexed' });
  }, []);
  const path = source?.path;
  const workspaceRoot = source?.workspaceRoot;
  const expectedSize = source?.expectedSize;
  const active = handoff.kind === 'reading' || handoff.kind === 'presenting';
  useEffect(() => {
    if (!path || !workspaceRoot || !expectedSize || !readySessionId || !anchor || !active) return;
    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const position = await platform().fs.mapIndexedFastaSourcePosition?.({
          path,
          workspaceRoot,
          expectedSize,
          ...anchor,
        });
        if (
          cancelled ||
          latestAnchor.current !== anchor ||
          latestHandoff.current.kind === 'indexed'
        )
          return;
        if (position == null) {
          if (anchor.offset === 0) setHandoff({ kind: 'indexed' });
          else setHandoff({ kind: 'mapping-unavailable' });
          return;
        }
        const commandId = jumpToBase(position);
        if (commandId === undefined) return;
        setHandoff({ kind: 'presenting', sessionId: readySessionId, commandId, anchor });
      } catch {
        if (!cancelled) setHandoff({ kind: 'mapping-unavailable' });
      }
    }, 75);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [active, anchor, expectedSize, jumpToBase, path, readySessionId, workspaceRoot]);

  const viewportPresented = useCallback((sessionId: string, commandId: number | null) => {
    const current = latestHandoff.current;
    if (
      current.kind === 'presenting' &&
      current.sessionId === sessionId &&
      current.commandId === commandId &&
      current.anchor === latestAnchor.current
    )
      setHandoff({ kind: 'indexed' });
  }, []);
  const enterIndexedView = useCallback(() => setHandoff({ kind: 'indexed' }), []);
  return {
    show: Boolean(source && handoff.kind !== 'indexed'),
    presenting: handoff.kind === 'presenting',
    unavailable: handoff.kind === 'mapping-unavailable',
    setDisplayedAnchor,
    setReadable,
    viewportPresented,
    enterIndexedView,
  };
}
