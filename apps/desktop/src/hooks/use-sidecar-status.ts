import { useCallback, useEffect, useRef, useState } from 'react';
import { platform } from '../platform';
import {
  describeLocalComputeStatus,
  type LocalComputeViewState,
} from '../shared/sidecar-status-view';

const RECONCILE_INTERVAL_MS = 1000;

function useSidecarStatusState(initial = 'starting'): {
  readonly status: string;
  readonly revision: number;
} {
  const [state, setState] = useState<{ readonly status: string; readonly revision: number }>({
    status: initial,
    revision: 0,
  });
  const statusRef = useRef(state.status);
  const revisionRef = useRef(state.revision);
  const pushVersionRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;

    const applyStatus = (next: string) => {
      if (next === statusRef.current) return;
      statusRef.current = next;
      revisionRef.current += 1;
      setState({ status: next, revision: revisionRef.current });
    };

    const reconcile = () => {
      if (statusRef.current === 'ready' || statusRef.current === 'unavailable') return;
      const version = pushVersionRef.current;

      try {
        const p = platform();

        p.config
          ?.getSidecarStatus?.()
          .then((s) => {
            if (!cancelled && s && pushVersionRef.current === version) applyStatus(s);
          })
          .catch(() => undefined);
      } catch {
        return;
      }
    };

    try {
      const p = platform();

      if (p?.on) {
        unsubscribe = p.on('sidecar:status', (...args: unknown[]) => {
          pushVersionRef.current += 1;
          applyStatus(args[0] as string);
        });
      }
    } catch {
      unsubscribe = undefined;
    }

    reconcile();

    const interval = window.setInterval(reconcile, RECONCILE_INTERVAL_MS);

    return () => {
      cancelled = true;
      window.clearInterval(interval);
      unsubscribe?.();
    };
  }, []);

  return state;
}

export function useSidecarStatus(initial = 'starting'): string {
  return useSidecarStatusState(initial).status;
}

export interface LocalComputeRecoveryState {
  readonly status: string;
  readonly view: LocalComputeViewState;
  readonly restarting: boolean;
  readonly restartFailed: boolean;
  readonly restart: () => Promise<void>;
}

export function useLocalComputeRecovery(initial = ''): LocalComputeRecoveryState {
  const { status, revision } = useSidecarStatusState(initial);
  const view = describeLocalComputeStatus(status);
  const [restartRequested, setRestartRequested] = useState(false);
  const [restartFailed, setRestartFailed] = useState(false);
  const restartRequestedRef = useRef(false);
  const restartAttemptRef = useRef(0);
  const restartStartRevisionRef = useRef(0);
  const revisionRef = useRef(revision);
  revisionRef.current = revision;

  useEffect(() => {
    if (view.phase === 'ready') {
      if (!restartRequestedRef.current || revision > restartStartRevisionRef.current) {
        restartAttemptRef.current += 1;
        restartRequestedRef.current = false;
        setRestartRequested(false);
        setRestartFailed(false);
      }
    } else if (
      restartRequestedRef.current &&
      revision > restartStartRevisionRef.current &&
      (view.phase === 'offline' || view.phase === 'stopped')
    ) {
      restartAttemptRef.current += 1;
      restartRequestedRef.current = false;
      setRestartRequested(false);
      setRestartFailed(true);
    }
  }, [view.phase, revision]);

  const restart = useCallback(async () => {
    const attempt = ++restartAttemptRef.current;
    restartStartRevisionRef.current = revisionRef.current;
    restartRequestedRef.current = true;
    setRestartRequested(true);
    setRestartFailed(false);

    try {
      const next = await platform().config.restartSidecar();
      if (restartAttemptRef.current !== attempt) return;
      const nextView = describeLocalComputeStatus(next);
      if (
        nextView.phase === 'offline' ||
        nextView.phase === 'stopped' ||
        nextView.phase === 'unavailable'
      ) {
        restartRequestedRef.current = false;
        setRestartRequested(false);
        setRestartFailed(true);
      } else if (nextView.phase === 'ready') {
        restartRequestedRef.current = false;
        setRestartRequested(false);
        setRestartFailed(false);
      }
    } catch {
      if (restartAttemptRef.current !== attempt) return;
      restartRequestedRef.current = false;
      setRestartRequested(false);
      setRestartFailed(true);
    }
  }, []);

  return {
    status,
    view,
    restarting: restartRequested || view.phase === 'restarting',
    restartFailed,
    restart,
  };
}
