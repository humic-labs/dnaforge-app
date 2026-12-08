import { useCallback, useState } from 'react';
import { captureDebugSnapshot } from '../lib/capture-debug-snapshot';

type CaptureResult = Awaited<ReturnType<typeof captureDebugSnapshot>>;

interface UseDebugSnapshotOptions {
  getAppState?: () => Record<string, unknown>;
  onCapture?: (result: CaptureResult) => void;
  onError?: (error: Error) => void;
}

interface UseDebugSnapshotResult {
  capture: (note?: string) => Promise<CaptureResult | null>;
  isCapturing: boolean;
  lastSnapshotPath: string | null;
}

export function useDebugSnapshot(options: UseDebugSnapshotOptions = {}): UseDebugSnapshotResult {
  const { getAppState = () => ({}), onCapture, onError } = options;
  const [isCapturing, setIsCapturing] = useState(false);
  const [lastSnapshotPath, setLastSnapshotPath] = useState<string | null>(null);

  const capture = useCallback(
    async (note?: string): Promise<CaptureResult | null> => {
      if (isCapturing) return null;

      setIsCapturing(true);
      try {
        const result = await captureDebugSnapshot(getAppState, note);
        setLastSnapshotPath(result.filePath);
        onCapture?.(result);

        console.log(`[DebugSnapshot] Captured to: ${result.filePath}`);
        return result;
      } catch (err) {
        const error = err instanceof Error ? err : new Error(String(err));
        console.error('[DebugSnapshot] Capture failed:', error);
        onError?.(error);
        return null;
      } finally {
        setIsCapturing(false);
      }
    },
    [isCapturing, getAppState, onCapture, onError]
  );

  return {
    capture,
    isCapturing,
    lastSnapshotPath,
  };
}
