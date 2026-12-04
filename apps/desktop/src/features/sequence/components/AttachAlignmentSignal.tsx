import { useState } from 'react';
import type { SavedTrackView } from '../../../shared/track-view';
import { selectAlignmentQueryFiles } from '../../alignment-manager/public/select-alignment-query-files';
import { attachAlignmentSignal } from '../attach-alignment-signal';

export function AttachAlignmentSignal({
  saved,
  referencePath,
  disabled,
  run,
}: {
  saved: SavedTrackView;
  referencePath: string;
  disabled: boolean;
  run: (operation: () => Promise<unknown>) => Promise<void>;
}) {
  const [choosing, setChoosing] = useState(false),
    [contig, setContig] = useState('');
  const style = 'rounded px-2 py-1 text-xs text-fg-muted wp-interactive';
  if (!choosing)
    return (
      <button type="button" className={style} disabled={disabled} onClick={() => setChoosing(true)}>
        Attach BigWig…
      </button>
    );
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        void run(async () => {
          const file = await selectAlignmentQueryFiles(referencePath, {
            multiple: false,
            title: 'Choose a BigWig signal',
            filters: [{ name: 'BigWig', extensions: ['bw', 'bigwig'] }],
          });
          const path = Array.isArray(file) ? file[0] : file;
          if (path) await attachAlignmentSignal(saved, path, contig.trim());
        });
      }}
    >
      <label className="text-xs">
        Use this BigWig contig as the alignment reference
        <input
          required
          value={contig}
          onChange={(e) => setContig(e.target.value)}
          className="w-full rounded bg-bg-subtle px-2 py-1"
        />
      </label>
      <button className={style} disabled={disabled || !contig.trim()}>
        Choose file…
      </button>
      <button type="button" className={style} onClick={() => setChoosing(false)}>
        Cancel
      </button>
    </form>
  );
}
