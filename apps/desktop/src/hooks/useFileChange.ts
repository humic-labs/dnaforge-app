import { useEffect, useRef } from 'react';
import { watchFile } from '../platform/file-watch';

export function useFileChange(
  path: string,
  changed: () => void,
  unavailable = (error: unknown) => console.warn('Failed to watch file:', path, error)
): void {
  const callbacks = useRef({ changed, unavailable });
  callbacks.current = { changed, unavailable };
  useEffect(() => {
    if (!path) return;
    let active = true;
    const watch = watchFile(path, () => callbacks.current.changed());
    void watch.ready.catch((error) => {
      if (active) callbacks.current.unavailable(error);
    });
    return () => {
      active = false;
      watch.stop();
    };
  }, [path]);
}
