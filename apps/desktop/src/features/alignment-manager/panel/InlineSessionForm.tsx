import { toUserMessage } from '@waypoint/user-messages';
import { useId, useState } from 'react';
import { SampleFields, assignSamples } from './SampleFields';
import type { AlignmentSample, SessionMode } from '../types';

export interface PendingFile {
  path: string;
  name: string;
}

interface InlineSessionFormProps {
  files: PendingFile[];
  referenceName: string;
  onCancel: () => void;
  onSubmit: (
    name: string,
    mode: SessionMode,
    paths: string[],
    samples?: ReadonlyMap<string, AlignmentSample>
  ) => Promise<void> | void;
  onAddFiles?: () => void;
}

export function InlineSessionForm({
  files,
  referenceName,
  onCancel,
  onSubmit,
  onAddFiles,
}: InlineSessionFormProps) {
  const sessionNameId = useId();
  const defaultName = `${new Date().toISOString().slice(0, 16).replace('T', ' ')} ${referenceName}`;
  const [name, setName] = useState('');
  const [editingSamples, setEditingSamples] = useState(false);
  const [labels, setLabels] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [excluded, setExcluded] = useState<ReadonlySet<string>>(new Set());
  const selectedFiles = files.filter((file) => !excluded.has(file.path));

  const reads = files.map((file) => ({ id: file.path, label: file.name }));

  const handleSubmit = async () => {
    const finalName = name.trim() || defaultName;
    setIsSubmitting(true);
    setError(null);
    try {
      await onSubmit(
        finalName,
        'one-per-clone',
        selectedFiles.map((file) => file.path),
        editingSamples
          ? assignSamples(
              reads.filter((read) => !excluded.has(read.id)),
              labels
            )
          : undefined
      );
    } catch (err) {
      setError(toUserMessage(err, 'failure.failed-to-create-session'));
      setIsSubmitting(false);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Tab' && !name.trim()) {
      e.preventDefault();
      setName(defaultName);
    }
  };

  const handleNameChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    setName(e.target.value);
    if (error) setError(null);
  };

  return (
    <div className="border-2 border-accent rounded-lg p-4 mb-4 bg-accent/5">
      <div className="flex items-center justify-between mb-3">
        <h3 className="text-sm font-medium text-fg">New Alignment Session</h3>
        <button
          onClick={onCancel}
          className="text-fg-muted wp-interactive text-sm"
          aria-label="Cancel"
        >
          ✕
        </button>
      </div>

      {}
      <div className="mb-3">
        <label htmlFor={sessionNameId} className="block text-xs text-fg-muted mb-1">
          Session name <span className="text-fg-muted/50">(Tab for default)</span>
        </label>
        <input
          id={sessionNameId}
          type="text"
          value={name}
          onChange={handleNameChange}
          onKeyDown={handleKeyDown}
          placeholder={defaultName}
          className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded focus:outline-none focus:border-accent"
          autoFocus
          disabled={isSubmitting}
        />
        {error && (
          <p className="text-xs text-red-400 mt-1">{toUserMessage(error, 'alignment.failed')}</p>
        )}
      </div>

      {}
      <div className="mb-3">
        <div className="flex items-center justify-between mb-1">
          <span className="text-xs text-fg-muted">Files to align ({selectedFiles.length})</span>
          {onAddFiles && (
            <button
              onClick={onAddFiles}
              className="text-xs text-accent hover:text-accent/80"
              aria-label="Add more files"
            >
              + Add more
            </button>
          )}
        </div>
        <div className="max-h-24 overflow-y-auto text-xs text-fg-muted bg-bg rounded border border-border p-2">
          <SampleFields
            reads={reads}
            labels={labels}
            onChange={setLabels}
            showNames={editingSamples}
            excluded={excluded}
            disabled={isSubmitting}
            onInclude={(id, checked) =>
              setExcluded((previous) => {
                const next = new Set(previous);
                if (checked) next.delete(id);
                else next.add(id);
                return next;
              })
            }
          />
        </div>
      </div>

      {}
      {files.length > 1 && (
        <div className="mb-4">
          <button
            type="button"
            className="mb-2 rounded bg-bg-subtle px-2 py-1 text-xs"
            aria-expanded={editingSamples}
            onClick={() => setEditingSamples(!editingSamples)}
          >
            {editingSamples ? 'Keep reads separate' : 'Group reads by sample'}
          </button>
        </div>
      )}

      <div className="flex justify-end gap-2">
        <button
          onClick={onCancel}
          disabled={isSubmitting}
          className="px-3 py-1.5 text-sm text-fg-muted wp-interactive rounded disabled:opacity-50"
        >
          Cancel
        </button>
        <button
          onClick={handleSubmit}
          disabled={isSubmitting || !selectedFiles.length}
          className="px-3 py-1.5 text-sm bg-accent text-white rounded hover:bg-accent/80 disabled:opacity-50 flex items-center gap-2"
        >
          {isSubmitting ? (
            <>
              <span className="animate-spin">⟳</span>
              Aligning...
            </>
          ) : (
            'Create & Align'
          )}
        </button>
      </div>
    </div>
  );
}
