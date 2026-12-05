import { CheckIcon, ChevronRightIcon, PlusIcon, HistoryIcon } from '@/components/icons';
import { useCanvasStore } from '../../canvas/store';
import type { SavedViewsOrigin } from '../../canvas/types';
import { rememberSavedViewsOrigin } from '../hooks/useDrawerState';
import { describeSavedView } from './saved-view-description';
import { ActionMenu } from '../../../components/ActionMenu';
import { RecordedAlignmentDetails } from '../../alignment-manager/public/recorded-alignment-details';
import { toUserMessage } from '@waypoint/user-messages';
import { resolveWorkspaceScope } from '../../../db/workspace-catalog';
import { useWorkspaceStore } from '../../../stores/workspaceStore';
import { getTrackViewControl } from '../track-view-control';
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import { sequenceDocumentKey } from '../../../shared/managed-sequence-document';
import {
  hasRetainedSessionView,
  type SavedTrackView,
  type TrackViewList,
} from '../../../shared/track-view';
import { listSidebarTrackViews, TRACK_VIEW_LIBRARY_CHANGED } from '../track-view-library';
import { editSavedTrackView, type SavedViewEdit } from '../saved-track-view-actions';
import { beginTrackViewNavigation } from '../open-track-view';
import { saveCurrentSequenceTrackView } from '../sequence-track-view';

import { useVerificationStore } from '../../alignment-manager/store';
import { openSessionTrackView } from '../../alignment-manager/public/session-track-view';

type Props = SavedViewsOrigin & { tabId: string; readOnly: boolean };
type Editor = { type: 'create' } | { type: 'rename'; saved: SavedTrackView } | { type: 'link' };
const savedDate = new Intl.DateTimeFormat(undefined, {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
});
const savedDateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'long', timeStyle: 'long' });
const actionClass =
  'rounded px-2 py-1 text-xs font-medium text-fg-muted wp-interactive focus-visible:outline-accent disabled:opacity-50';

export function SequenceSavedTrackViews(current: Props) {
  const { readOnly, tabId } = current;
  const tab = useCanvasStore((state) =>
    Object.values(state.panels)
      .flatMap((panel) => panel.tabs)
      .find((t) => t.id === tabId)
  );
  const origin = tab?.savedViewsOrigin ?? current;
  const { indexedViewer, referencePath, reference, referenceName, workspaceRoot, length } = origin;
  const selectId = useId();
  const sequenceId = sequenceDocumentKey(reference);
  const pinnedProject = useWorkspaceStore((store) =>
    store.folders.some((folder) => folder.path === workspaceRoot && folder.pinned)
  );
  const history = useVerificationStore((store) => store.verificationState[sequenceId]);
  useEffect(() => {
    if (
      !referencePath ||
      indexedViewer ||
      reference.kind === 'indexed-sequence' ||
      /\.(ab1|abi)$/i.test(referencePath)
    )
      return;
    const owner = useVerificationStore.getState();
    owner.registerReferenceSource(sequenceId, referencePath);
    if (owner.verificationState[sequenceId]) return;
    let active = true;
    void owner.loadSidecar(sequenceId).catch((cause) => {
      if (active) setError(toUserMessage(cause, 'tracks.loadFailed'));
    });
    return () => {
      active = false;
    };
  }, [sequenceId, referencePath, reference.kind, indexedViewer]);
  const [library, setLibrary] = useState<TrackViewList | null>(null);
  const [projectScope, setProjectScope] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [archived, setArchived] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [name, setName] = useState('');
  const [inspectSession, setInspectSession] = useState<string | null>(null);
  const [rowMenu, setRowMenu] = useState<{ path: string; x: number; y: number } | null>(null);
  const rowTrigger = useRef<HTMLButtonElement>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [opening, setOpening] = useState<string | null>(null);
  const selectionRequest = useRef(0);
  const loadId = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++loadId.current;
    try {
      const [result, scope] = await Promise.all([
        listSidebarTrackViews(workspaceRoot),
        workspaceRoot ? resolveWorkspaceScope(workspaceRoot) : Promise.resolve('personal'),
      ]);
      if (request !== loadId.current) return;
      setLibrary(result);
      if (request === loadId.current) {
        setProjectScope(scope);
        if (!scope)
          setError('The project could not be identified. Reopen it to recover saved alignments.');
      }
    } catch (cause) {
      if (request === loadId.current) setError(toUserMessage(cause, 'tracks.loadFailed'));
    }
  }, [workspaceRoot]);
  useEffect(() => {
    void refresh();
    window.addEventListener(TRACK_VIEW_LIBRARY_CHANGED, refresh);
    return () => {
      ++loadId.current;
      window.removeEventListener(TRACK_VIEW_LIBRARY_CHANGED, refresh);
    };
  }, [refresh]);

  const entries = (library?.views ?? []).map((saved) => {
    const state = saved.document.state ?? {
      archived: false,
      associations: [
        { sequenceId: saved.document.reference.assemblyId, role: 'reference' as const },
        ...(saved.legacyInputSequenceIds ?? []).map((sequenceId) => ({
          sequenceId,
          role: 'input' as const,
        })),
      ],
    };
    return {
      saved,
      state,
      roles: state.associations.filter((a) => a.sequenceId === sequenceId).map((a) => a.role),
    };
  });
  const matching = entries.filter(
    (item) =>
      item.roles.length &&
      item.state.archived === archived &&
      (!item.saved.workspaceRoot || item.saved.workspaceRoot === workspaceRoot)
  );
  const menuEntry = matching.find(({ saved }) => saved.path === rowMenu?.path);
  const representedSessions = new Set(
    entries
      .filter(
        ({ saved }) =>
          saved.document.reference.assemblyId === sequenceId &&
          (!saved.workspaceRoot || saved.workspaceRoot === workspaceRoot)
      )
      .map(({ saved }) => saved.document.sequenceView?.alignment?.sessionId)
  );
  const previousSessions = (history?.sessions ?? []).filter(
    (session) =>
      projectScope &&
      !representedSessions.has(session.id) &&
      !hasRetainedSessionView(library, projectScope, sequenceId, session.id) &&
      Boolean(session.archived) === archived
  );
  const canWrite = !pinnedProject && !!library;
  const linkable = entries.filter(
    (item) =>
      !item.roles.length &&
      !item.state.archived &&
      (!item.saved.workspaceRoot || item.saved.workspaceRoot === workspaceRoot)
  );
  const run = async (operation: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await operation();
      setEditor(null);
      await refresh();
    } catch (cause) {
      setError(toUserMessage(cause, 'tracks.loadFailed'));
    } finally {
      setBusy(false);
    }
  };
  const edit = async (saved: SavedTrackView, change: SavedViewEdit) => {
    const result = await editSavedTrackView(saved, change);
    if (result.warning) setError(result.warning);
    if (result.saved.reconciliation === 'saved-copy')
      setError('The view changed elsewhere. Your edits were saved in a recovered copy.');
  };
  const originForNavigation = () => {
    rememberSavedViewsOrigin(tabId, {
      indexedViewer,
      referencePath,
      reference,
      referenceName,
      workspaceRoot,
      length,
    });
    return beginTrackViewNavigation(tabId);
  };
  const select = async (
    key: string,
    show: (openView: ReturnType<typeof beginTrackViewNavigation>) => Promise<unknown>
  ) => {
    const request = ++selectionRequest.current;
    setOpening(key);
    setError('');
    setEditor(null);
    try {
      await show(originForNavigation());
    } catch (cause) {
      if (request === selectionRequest.current) setError(toUserMessage(cause, 'tracks.loadFailed'));
    } finally {
      if (request === selectionRequest.current) setOpening(null);
    }
  };
  const selected = matching.find(
    ({ saved }) =>
      saved.document.id === tab?.trackView?.document.id &&
      saved.workspaceRoot === tab.trackView.workspaceRoot
  );
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!editor || !name.trim()) return;
    if (editor.type === 'rename') void run(() => edit(editor.saved, { type: 'rename', name }));
    if (editor.type === 'create')
      void run(async () => {
        if (current.indexedViewer || current.reference.kind === 'indexed-sequence') {
          const control = getTrackViewControl(tabId);
          if (!control) throw new Error('Wait for the reference to finish loading before saving.');
          const current = control.inspect();
          const openCopy = current.path ? originForNavigation() : undefined;
          const result = await control.save({
            name: name.trim(),
            mode: current.path ? 'copy' : 'save',
            expectedRevision: current.revision,
            presentCopy: false,
          });
          if (!result.ok) throw new Error(result.error);
          if (result.warning) setError(result.warning);
          await openCopy?.(result.saved.path, result.saved.document.id, current.revision);
          return;
        }
        const openView = originForNavigation();
        const saved = await saveCurrentSequenceTrackView({
          name: name.trim(),
          reference: current.reference,
          referenceName: current.referenceName,
          length: current.length,
          workspaceRoot: current.workspaceRoot,
          tabId,
        });
        await openView(saved.path, saved.document.id);
      });
  };

  if (inspectSession)
    return (
      <RecordedAlignmentDetails
        documentId={sequenceId}
        sessionId={inspectSession}
        readOnly={readOnly}
        onBack={() => setInspectSession(null)}
      />
    );
  return (
    <section
      aria-label="Saved Track Views"
      className="flex min-h-0 flex-col gap-3 p-3 text-fg"
      data-testid="sequence-saved-track-views"
    >
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold tracking-tight">Saved Track Views</h2>
          <p title={referenceName} className="mt-0.5 truncate text-xs text-fg-muted">
            {referenceName}
          </p>
        </div>
        <button
          type="button"
          className={actionClass}
          aria-pressed={archived}
          onClick={() => {
            setArchived(!archived);
            setEditor(null);
            setHistoryOpen(false);
          }}
        >
          {archived ? 'Back to views' : 'Archived'}
        </button>
      </header>
      {!archived && (
        <div className="flex items-center gap-1 border-b border-border pb-3">
          <button
            type="button"
            disabled={busy || !canWrite}
            className={actionClass + ' inline-flex items-center gap-1 bg-bg-subtle !text-fg'}
            onClick={() => {
              setEditor({ type: 'create' });
              setName(current.referenceName);
            }}
          >
            <PlusIcon className="h-3 w-3" />
            Save current view
          </button>
          <button
            type="button"
            disabled={busy || !canWrite}
            className={actionClass}
            onClick={() => setEditor({ type: 'link' })}
          >
            Link existing view
          </button>
        </div>
      )}
      {editor?.type === 'link' && (
        <div className="grid gap-1 rounded bg-bg-subtle p-2">
          <label className="text-xs font-medium" htmlFor={selectId}>
            Choose a saved view
          </label>
          <select
            id={selectId}
            value=""
            disabled={busy || !canWrite}
            onChange={(event) => {
              const target = linkable.find((item) => item.saved.path === event.target.value);
              if (target) void run(() => edit(target.saved, { type: 'link', sequenceId }));
            }}
          >
            <option value="">{linkable.length ? 'Select a view…' : 'No other saved views'}</option>
            {linkable.map(({ saved }) => (
              <option value={saved.path} key={saved.path}>
                {saved.document.name}
              </option>
            ))}
          </select>
          <button type="button" className={actionClass} onClick={() => setEditor(null)}>
            Cancel
          </button>
        </div>
      )}
      {editor && editor.type !== 'link' && (
        <form onSubmit={submit} className="flex flex-wrap gap-1">
          <input
            aria-label="View name"
            autoFocus
            maxLength={200}
            required
            value={name}
            className="min-w-0 flex-1 rounded bg-bg-subtle px-2 py-1 text-sm"
            onChange={(e) => setName(e.target.value)}
          />
          <button disabled={busy || !canWrite || !name.trim()} className={actionClass}>
            Save
          </button>
          <button type="button" className={actionClass} onClick={() => setEditor(null)}>
            Cancel
          </button>
        </form>
      )}
      {error && (
        <p role="alert" className="text-xs text-fg-muted">
          {error}
        </p>
      )}
      {library?.errors.map((issue) => (
        <p key={issue.name} role="alert" className="text-xs text-fg-muted">
          {toUserMessage(issue, 'tracks.loadFailed')}
        </p>
      ))}
      {!matching.length && (
        <p role="status" className="py-2 text-xs text-fg-muted">
          {!library
            ? 'Loading views…'
            : archived
              ? 'No archived views for this sequence.'
              : 'No saved views for this sequence.'}
        </p>
      )}
      <ul aria-label={archived ? 'Archived views' : 'Saved views'} className="-mx-1 space-y-0.5">
        {matching.map(({ saved, roles }) => {
          const active = selected?.saved.path === saved.path;
          const updated = new Date(saved.document.updatedAt);
          const lastSaved = 'Last saved ' + savedDateTime.format(updated);
          const related = !roles.includes('reference') && saved.document.reference.name;
          return (
            <li key={saved.path}>
              <button
                type="button"
                aria-current={active ? 'true' : undefined}
                disabled={busy}
                className={
                  'group flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-left focus-visible:outline-accent ' +
                  (active ? 'bg-accent/10' : 'wp-interactive')
                }
                aria-haspopup={canWrite ? 'menu' : undefined}
                onContextMenu={(event) => {
                  if (!canWrite) return;
                  event.preventDefault();
                  rowTrigger.current = event.currentTarget;
                  setRowMenu({ path: saved.path, x: event.clientX, y: event.clientY });
                }}
                onKeyDown={(event) => {
                  if (
                    !canWrite ||
                    (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10'))
                  )
                    return;
                  event.preventDefault();
                  const bounds = event.currentTarget.getBoundingClientRect();
                  rowTrigger.current = event.currentTarget;
                  setRowMenu({ path: saved.path, x: bounds.left, y: bounds.bottom });
                }}
                onClick={() =>
                  void select(saved.path, (openView) => openView(saved.path, saved.document.id))
                }
              >
                <span className="grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-2">
                  <span className="truncate text-sm font-medium text-fg">
                    {saved.document.name}
                  </span>
                  <time
                    dateTime={saved.document.updatedAt}
                    title={lastSaved}
                    aria-label={lastSaved}
                    className="whitespace-nowrap text-xs tabular-nums text-fg-muted"
                  >
                    {savedDate.format(updated)}
                  </time>
                  <span className="col-span-2 mt-0.5 text-xs leading-4 text-fg-muted">
                    {opening === saved.path
                      ? 'Opening…'
                      : describeSavedView(
                          saved,
                          history?.sessions.find(
                            (session) =>
                              session.id === saved.document.sequenceView?.alignment?.sessionId
                          )?.tracks
                        )}
                  </span>
                  {related && (
                    <span className="col-span-2 truncate text-xs text-fg-muted">
                      {'Reference · ' + related}
                    </span>
                  )}
                </span>
                {active ? (
                  <span
                    className="flex w-4 shrink-0 justify-center text-accent"
                    title="Current view"
                  >
                    <CheckIcon size={15} />
                  </span>
                ) : (
                  <span
                    aria-hidden="true"
                    className="flex w-4 shrink-0 justify-center text-fg-muted opacity-50 group-hover:opacity-100"
                  >
                    <ChevronRightIcon size={13} />
                  </span>
                )}
              </button>
            </li>
          );
        })}
      </ul>
      {rowMenu && menuEntry && canWrite && (
        <ActionMenu
          open
          label={menuEntry.saved.document.name}
          anchorPoint={rowMenu}
          anchorRef={rowTrigger}
          onClose={() => setRowMenu(null)}
          entries={[
            {
              id: 'rename',
              label: 'Rename',
              onSelect: () => {
                setName(menuEntry.saved.document.name);
                setEditor({ type: 'rename', saved: menuEntry.saved });
              },
            },
            {
              id: 'archive',
              label: archived ? 'Restore' : 'Archive',
              onSelect: () =>
                void run(() => edit(menuEntry.saved, { type: archived ? 'restore' : 'archive' })),
            },
            ...(menuEntry.roles.includes('explicit')
              ? [
                  {
                    id: 'unlink',
                    label: 'Unlink from sequence',
                    onSelect: () =>
                      void run(() => edit(menuEntry.saved, { type: 'unlink', sequenceId })),
                  },
                ]
              : []),
          ]}
        />
      )}
      {!!previousSessions.length && (
        <div className="border-t border-border pt-2">
          <button
            type="button"
            aria-expanded={historyOpen}
            className={actionClass + ' flex w-full items-center gap-2 text-left'}
            onClick={() => setHistoryOpen(!historyOpen)}
          >
            <HistoryIcon size={14} />
            <span className="flex-1">Alignment history</span>
            <span className="tabular-nums">{previousSessions.length}</span>
          </button>
          {historyOpen && (
            <ul aria-label="Recorded alignments" className="mt-1">
              {previousSessions.map((session) => (
                <li key={session.id}>
                  <button
                    type="button"
                    disabled={busy || !library}
                    className="flex w-full items-center justify-between rounded-md px-2.5 py-2 text-left wp-interactive"
                    onClick={() => {
                      if (!canWrite || !projectScope || !session.tracks.length) {
                        setInspectSession(session.id);
                        return;
                      }
                      void select(session.id, (openView) =>
                        openSessionTrackView({
                          reference,
                          referencePath,
                          referenceLength: length,
                          workspaceRoot,
                          session,
                          openView,
                        })
                      );
                    }}
                  >
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{session.name}</span>
                      <span className="text-xs text-fg-muted">
                        {opening === session.id
                          ? 'Opening…'
                          : session.tracks.length
                            ? session.tracks.length +
                              ' aligned ' +
                              (session.tracks.length === 1 ? 'read' : 'reads')
                            : 'No aligned reads'}{' '}
                        ·{' '}
                        {new Date(session.createdAt).toLocaleDateString(undefined, {
                          month: 'short',
                          day: 'numeric',
                          year: 'numeric',
                        })}
                      </span>
                    </span>
                    <ChevronRightIcon size={13} />
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
