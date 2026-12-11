import { useCallback, useRef, useState } from 'react';

import { useFileChange } from '../../hooks/useFileChange';

type ScientificDocumentFileWatcherOptions = {
  filePath: string;
  isDirty: boolean;
  onReload: (discardChanges: boolean) => Promise<boolean>;
};

type ScientificDocumentFileWatcherResult = {
  externalChangePending: boolean;
  acceptExternalChange: () => void;
  dismissExternalChange: () => void;
  suppressNextChange: () => void;
};

const SELF_WRITE_SUPPRESS_MS = 1_200;

export function useScientificDocumentFileWatcher({
  filePath,
  isDirty,
  onReload,
}: ScientificDocumentFileWatcherOptions): ScientificDocumentFileWatcherResult {
  const [externalChangePending, setExternalChangePending] = useState(false);
  const onReloadRef = useRef(onReload);
  const suppressUntilRef = useRef(0);
  onReloadRef.current = onReload;

  const reload = useCallback((discardChanges = false) => {
    setExternalChangePending(false);
    void onReloadRef.current(discardChanges).then((adopted) => setExternalChangePending(!adopted));
  }, []);

  const suppressNextChange = useCallback(() => {
    suppressUntilRef.current = Date.now() + SELF_WRITE_SUPPRESS_MS;
  }, []);

  useFileChange(filePath, () => {
    if (Date.now() < suppressUntilRef.current) return;
    if (isDirty) setExternalChangePending(true);
    else reload();
  });

  return {
    externalChangePending,
    acceptExternalChange: () => reload(true),
    dismissExternalChange: useCallback(() => setExternalChangePending(false), []),
    suppressNextChange,
  };
}
