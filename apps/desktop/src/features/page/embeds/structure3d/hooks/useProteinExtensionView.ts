import { sha256Hex } from '@/shared/sha256-sync';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  installProteinExtension,
  listInstalledProteinExtensions,
  runProteinExtension,
  supportsProteinExtensions,
  uninstallProteinExtension,
  type InstalledProteinExtension,
} from '../installed-protein-extensions';
import type { MolstarPlugin } from '../molstar/cache';
import { getMolViewSpecCoordinates } from '../molstar/molViewSpec';
import { createProteinViewMachine } from './proteinViewMachine';

const packagesChanged = new EventTarget();

type Catalog =
  | { kind: 'loading' }
  | { kind: 'ready'; items: InstalledProteinExtension[] }
  | { kind: 'failed'; error: string };

function extensionMessage(error: unknown) {
  return error instanceof Error ? error.message : String(error);
}

export function useProteinExtensionView(plugin: MolstarPlugin | null, viewKey: string) {
  const available = supportsProteinExtensions();
  const storageKey = useMemo(
    () => `dnaforge.protein-extension.v1:${sha256Hex(viewKey)}`,
    [viewKey]
  );
  const machine = useMemo(() => createProteinViewMachine(), [storageKey, plugin, available]);
  const state = useSyncExternalStore(machine.subscribe, machine.getSnapshot);
  const [catalog, setCatalog] = useState<Catalog>({ kind: 'loading' });
  const [packageError, setPackageError] = useState<string | null>(null);
  const packageRequest = useRef(0);

  useLayoutEffect(() => {
    setPackageError(null);
    if (!available) return;
    try {
      machine.dispatch({ type: 'select', id: localStorage.getItem(storageKey) });
    } catch (error) {
      setPackageError(extensionMessage(error));
    }
    return () => {
      ++packageRequest.current;
      machine.dispatch({ type: 'select', id: null });
    };
  }, [available, machine, storageKey]);

  const select = useCallback(
    (id: string | null) => {
      ++packageRequest.current;
      machine.dispatch({ type: 'select', id });
      setPackageError(null);
      try {
        if (id) localStorage.setItem(storageKey, id);
        else localStorage.removeItem(storageKey);
      } catch (error) {
        setPackageError(extensionMessage(error));
      }
    },
    [machine, storageKey]
  );

  useEffect(() => {
    if (!available) return;
    let generation = 0;
    const refresh = (event?: Event) => {
      const serial = ++generation;
      const changed = (event as CustomEvent<string> | undefined)?.detail;
      void listInstalledProteinExtensions()
        .then((items) => {
          if (serial !== generation) return;
          setCatalog({ kind: 'ready', items });
          const current = machine.getSnapshot();
          if (current.kind !== 'native' && current.id === changed)
            machine.dispatch({ type: 'select', id: current.id });
        })
        .catch((error) => {
          if (serial === generation) {
            const message = extensionMessage(error);
            setCatalog((previous) =>
              previous.kind === 'ready' ? previous : { kind: 'failed', error: message }
            );
            setPackageError(message);
          }
        });
    };
    refresh();
    packagesChanged.addEventListener('change', refresh);
    return () => {
      ++generation;
      packagesChanged.removeEventListener('change', refresh);
    };
  }, [available, machine]);

  const selectedId = state.kind === 'native' ? null : state.id;
  const installedSelection =
    catalog.kind === 'ready' ? catalog.items.some(({ id }) => id === selectedId) : null;
  const catalogFailure = catalog.kind === 'failed' ? catalog.error : null;
  useEffect(() => {
    const signal = machine.getSignal();
    if (!plugin || !selectedId || !signal) return;
    const current = machine.getSnapshot();
    if (current.kind !== 'loading' || current.revision !== state.revision) return;
    const revision = state.revision;
    if (catalogFailure !== null) {
      machine.dispatch({ type: 'failed', revision, error: catalogFailure });
      return;
    }
    if (installedSelection === null) return;
    if (!installedSelection) {
      machine.dispatch({
        type: 'failed',
        revision,
        error: `The saved protein extension ${selectedId} is unavailable. Install it to restore this view.`,
      });
      return;
    }
    const viewer = plugin;
    const id = selectedId;
    async function activate(signal: AbortSignal) {
      const { format, text } = getMolViewSpecCoordinates(viewer);
      const { activateExtensionRender } = await import('../molstar/extension-render');
      signal.throwIfAborted();
      const result = await runProteinExtension(
        id,
        { text, filename: `structure.${format}` },
        signal
      );
      signal.throwIfAborted();
      const dispose = await activateExtensionRender(viewer, result, signal);
      if (signal.aborted) {
        dispose();
        return;
      }
      signal.addEventListener('abort', dispose, { once: true });
      machine.dispatch({ type: 'activated', revision });
    }
    void activate(signal).catch((error) => {
      if (!signal.aborted)
        machine.dispatch({ type: 'failed', revision, error: extensionMessage(error) });
    });
  }, [catalogFailure, installedSelection, machine, plugin, selectedId, state.revision]);

  const install = async (file: File) => {
    const request = ++packageRequest.current;
    try {
      const extension = await installProteinExtension(file);
      packagesChanged.dispatchEvent(new CustomEvent('change', { detail: extension.id }));
      if (request === packageRequest.current) select(extension.id);
    } catch (error) {
      if (request === packageRequest.current) setPackageError(extensionMessage(error));
    }
  };
  const uninstall = async (id: string) => {
    const request = ++packageRequest.current;
    try {
      await uninstallProteinExtension(id);
      const current = machine.getSnapshot();
      if (current.kind !== 'native' && current.id === id && request === packageRequest.current)
        select(null);
      packagesChanged.dispatchEvent(new CustomEvent('change', { detail: id }));
    } catch (error) {
      if (request === packageRequest.current) setPackageError(extensionMessage(error));
    }
  };

  return {
    available,
    installed: catalog.kind === 'ready' ? catalog.items : [],
    active: state.kind === 'active' ? state.id : null,
    selectedId,
    pending: state.kind === 'loading',
    error: packageError ?? (state.kind === 'failed' ? state.error : null),
    select,
    install,
    uninstall,
  };
}

export type ProteinExtensionView = ReturnType<typeof useProteinExtensionView>;
