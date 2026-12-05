import { useState } from 'react';
import { useVerificationStore } from '../store';
import { TrackMutationsPanel } from './TrackMutationsPanel';

export function RecordedAlignmentDetails({
  documentId,
  sessionId,
  readOnly,
  onBack,
}: {
  documentId: string;
  sessionId: string;
  readOnly: boolean;
  onBack: () => void;
}) {
  const session = useVerificationStore((state) =>
    state.verificationState[documentId]?.sessions.find((item) => item.id === sessionId)
  );
  const [selected, setSelected] = useState<string>();
  const [marker, setMarker] = useState<number | null>(null);
  const actions = useVerificationStore.getState();
  const track = session?.tracks.find((item) => item.id === selected) ?? session?.tracks[0];
  return (
    <section aria-label="Recorded alignment" className="grid gap-3 p-3">
      <button type="button" className="justify-self-start text-xs text-accent" onClick={onBack}>
        Back to saved views
      </button>
      <h2 className="text-sm font-semibold">{session?.name ?? 'Alignment history unavailable'}</h2>
      {session && (
        <p className="text-xs text-fg-muted">
          {session.tracks.length} reads
          {session.alignmentOperation && ' · ' + session.alignmentOperation.status}
        </p>
      )}
      {session?.alignmentOperation?.attachmentError && (
        <p role="alert">The alignment has an unavailable input.</p>
      )}
      {session && track && (
        <>
          <label className="grid gap-1 text-xs">
            Read
            <select
              value={track.id}
              onChange={(event) => {
                setSelected(event.target.value);
                setMarker(null);
              }}
            >
              {session.tracks.map((read) => (
                <option key={read.id} value={read.id}>
                  {read.label}
                </option>
              ))}
            </select>
          </label>
          {track.sample && <p className="text-xs">Sample · {track.sample.label}</p>}
          <p className="text-xs text-fg-muted">
            {track.userStatus ?? track.status} · {track.alignment.identity.toFixed(1)}% identity
          </p>
          <TrackMutationsPanel
            key={track.id}
            track={track}
            mutationMarkers={actions.getTrackMutations(documentId, session.id, track.id)}
            selectedMutationIndex={marker}
            onSelectMutation={setMarker}
            documentId={documentId}
            sessionId={session.id}
            curationMode={!readOnly}
          />
        </>
      )}
      {!!session?.historicalTracks?.length && (
        <details className="text-xs">
          <summary>Previous results</summary>
          <ul>
            {session.historicalTracks.map((read, index) => (
              <li key={read.id + '-' + index}>
                {read.label} · {read.status} · {read.alignedAt}
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
