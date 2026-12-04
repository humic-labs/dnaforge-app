import { AttachAlignmentSignal } from './AttachAlignmentSignal';
import { RecordedAlignmentDetails } from '../../alignment-manager/public/recorded-alignment-details';
import { toUserMessage } from '@waypoint/user-messages';
import { resolveWorkspaceScope } from '../../../db/workspace-catalog';
import { useWorkspaceStore } from '../../../stores/workspaceStore';
import { selectAlignmentQueryFiles } from '../../alignment-manager/public/select-alignment-query-files';
import { executeCloneCheck } from '../../alignment-manager/public/check-sanger-clones';
import { getTrackViewControl } from '../track-view-control';
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react';
import {
  sequenceDocumentKey,
  type SequenceDocumentRef,
} from '../../../shared/managed-sequence-document';
import {
  hasRetainedSessionView,
  type SavedTrackView,
  type TrackViewList,
} from '../../../shared/track-view';
import { listSavedTrackViews, TRACK_VIEW_LIBRARY_CHANGED } from '../track-view-library';
import { editSavedTrackView, type SavedViewEdit } from '../saved-track-view-actions';
import { openTrackView } from '../open-track-view';
import { saveCurrentSequenceTrackView } from '../sequence-track-view';

import { useVerificationStore } from '../../alignment-manager/store';
import { openSessionTrackView } from '../../alignment-manager/public/session-track-view';

type Props = {
  indexedViewer?: 'prepared-assembly' | 'project-file';
  referencePath: string;
  readOnly: boolean;
  reference: SequenceDocumentRef;
  referenceName: string;
  length: number;
  workspaceRoot?: string;
  tabId: string;
};
type Editor = { type: 'create' } | { type: 'rename'; saved: SavedTrackView } | { type: 'link' };
const actionClass =
  'rounded px-2 py-1 text-xs font-medium text-fg-muted wp-interactive focus-visible:outline-accent disabled:opacity-50';

export function SequenceSavedTrackViews({
  indexedViewer,
  referencePath,
  readOnly,
  reference,
  referenceName,
  length,
  workspaceRoot,
  tabId,
}: Props) {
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
  const [menu, setMenu] = useState<string | null>(null);
  const loadId = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++loadId.current;
    try {
      const result = await listSavedTrackViews();
      if (request !== loadId.current) return;
      setLibrary(result);
      const scope = workspaceRoot ? await resolveWorkspaceScope(workspaceRoot) : 'personal';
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
      setMenu(null);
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
  const isRawTrace = /\.(?:ab1|abi)$/i.test(referencePath);
  const chooseReads = async () => {
    const folders = useWorkspaceStore.getState().folders;
    if (isRawTrace) {
      const selected = await selectAlignmentQueryFiles(referencePath, {
        multiple: false,
        title: 'Choose a reference',
        filters: [
          { name: 'Nucleotide reference', extensions: ['gb', 'gbk', 'fa', 'fasta', 'dna'] },
        ],
      });
      const target = Array.isArray(selected) ? selected[0] : selected;
      if (!target) return;
      const result = await executeCloneCheck({
        folders,
        referencePath: target,
        reads: [{ path: referencePath }],
      });
      if (!result.view)
        setError(result.warnings.join(' ') || 'The alignment did not produce a saved view.');
      return;
    }
    const selected = await selectAlignmentQueryFiles(referencePath, {
      multiple: true,
      title: 'Choose Sanger reads',
      filters: [{ name: 'Sanger reads', extensions: ['ab1', 'abi'] }],
    });
    if (!selected) return;
    const paths = Array.isArray(selected) ? selected : [selected];
    if (!paths.length) return;
    const result = await executeCloneCheck({
      folders,
      referencePath,
      reads: paths.map((path) => ({ path })),
    });
    if (!result.view)
      setError(result.warnings.join(' ') || 'The alignment did not produce a saved view.');
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!editor || !name.trim()) return;
    if (editor.type === 'rename') void run(() => edit(editor.saved, { type: 'rename', name }));
    if (editor.type === 'create')
      void run(async () => {
        if (indexedViewer || reference.kind === 'indexed-sequence') {
          const control = getTrackViewControl(tabId);
          if (!control) throw new Error('Wait for the reference to finish loading before saving.');
          const current = control.inspect();
          const result = await control.save({
            name: name.trim(),
            mode: current.path ? 'copy' : 'save',
            expectedRevision: current.revision,
          });
          if (!result.ok) throw new Error(result.error);
          if (result.warning) setError(result.warning);
          return;
        }
        const saved = await saveCurrentSequenceTrackView({
          name: name.trim(),
          reference,
          referenceName,
          length,
          workspaceRoot,
          tabId,
        });
        await openTrackView(saved.path);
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
      <header className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold">Saved Track Views</h2>
        <button
          type="button"
          className={actionClass}
          onClick={() => {
            setArchived(!archived);
            setMenu(null);
            setEditor(null);
          }}
        >
          {archived ? 'Back to views' : 'Archived'}
        </button>
      </header>
      {!archived && (
        <div className="flex flex-wrap gap-1">
          <button
            type="button"
            disabled={busy || !canWrite || indexedViewer === 'project-file'}
            title={
              indexedViewer === 'project-file'
                ? 'Saving an indexed layout currently requires a prepared reference.'
                : undefined
            }
            className={actionClass}
            onClick={() => {
              setEditor({ type: 'create' });
              setName(referenceName);
            }}
          >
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
      {!matching.length && !previousSessions.length && (
        <p className="py-2 text-xs text-fg-muted">
          {!library
            ? 'Loading views…'
            : archived
              ? 'No archived views for this sequence.'
              : 'No saved views for this sequence.'}
        </p>
      )}
      <ul className="divide-y divide-border">
        {matching.map(({ saved, roles }) => (
          <li key={saved.path} className="py-1">
            <div className="flex items-center gap-1">
              <button
                disabled={busy}
                type="button"
                className="min-w-0 flex-1 rounded p-2 text-left wp-interactive"
                onClick={() => void run(() => openTrackView(saved.path))}
              >
                <span className="block truncate text-sm font-medium">{saved.document.name}</span>
                <span className="text-xs text-fg-muted">
                  {roles.includes('reference')
                    ? 'Reference'
                    : roles.includes('input')
                      ? 'Input'
                      : 'Linked sequence'}
                </span>
              </button>
              <button
                type="button"
                aria-label={'Actions for ' + saved.document.name}
                aria-expanded={menu === saved.path}
                className={actionClass}
                onClick={() => setMenu(menu === saved.path ? null : saved.path)}
              >
                •••
              </button>
            </div>
            {menu === saved.path && (
              <div className="flex flex-wrap gap-1">
                {saved.document.sequenceView?.alignment && roles.includes('reference') && (
                  <button
                    type="button"
                    className={actionClass}
                    onClick={() =>
                      setInspectSession(saved.document.sequenceView!.alignment!.sessionId)
                    }
                  >
                    Inspect alignment
                  </button>
                )}
                {saved.document.sequenceView?.alignment &&
                  roles.includes('reference') &&
                  saved.workspaceRoot &&
                  canWrite && (
                    <AttachAlignmentSignal
                      saved={saved}
                      referencePath={referencePath}
                      disabled={busy}
                      run={run}
                    />
                  )}
                <button
                  type="button"
                  className={actionClass}
                  disabled={busy || !canWrite}
                  onClick={() => {
                    setName(saved.document.name);
                    setEditor({ type: 'rename', saved });
                    setMenu(null);
                  }}
                >
                  Rename
                </button>
                {roles.includes('explicit') && (
                  <button
                    type="button"
                    disabled={busy || !canWrite}
                    className={actionClass}
                    onClick={() => void run(() => edit(saved, { type: 'unlink', sequenceId }))}
                  >
                    Unlink
                  </button>
                )}
                <button
                  type="button"
                  disabled={busy || !canWrite}
                  className={actionClass}
                  onClick={() =>
                    void run(() => edit(saved, { type: archived ? 'restore' : 'archive' }))
                  }
                >
                  {archived ? 'Restore' : 'Archive'}
                </button>
              </div>
            )}
          </li>
        ))}
        {previousSessions.map((session) => (
          <li key={session.id} className="py-1">
            <button
              disabled={busy || !library}
              type="button"
              className="w-full rounded p-2 text-left wp-interactive"
              onClick={() =>
                void run(async () => {
                  if (readOnly || !canWrite || !projectScope || library?.errors.length) {
                    setInspectSession(session.id);
                    return;
                  }
                  await openSessionTrackView({
                    reference,
                    referencePath,
                    referenceLength: length,
                    workspaceRoot,
                    session,
                  });
                })
              }
            >
              <span className="block truncate text-sm font-medium">{session.name}</span>
              <span className="text-xs text-fg-muted">
                Saved alignment · {session.tracks.length} reads
              </span>
            </button>
          </li>
        ))}
      </ul>
      {workspaceRoot &&
        !indexedViewer &&
        reference.kind !== 'indexed-sequence' &&
        !archived &&
        !pinnedProject &&
        (!readOnly || isRawTrace) && (
          <button
            type="button"
            className={actionClass + ' self-start'}
            disabled={busy}
            onClick={() => void run(chooseReads)}
          >
            {isRawTrace ? 'Check against reference…' : 'Check Sanger reads…'}
          </button>
        )}
    </section>
  );
}
