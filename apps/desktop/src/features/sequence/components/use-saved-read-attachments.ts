import { useEffect, useRef, useState } from 'react';
import {
  isAbsoluteFilesystemPath,
  resolveAlignmentQueryPath,
} from '../../alignment-manager/utils/alignment-query-path';
import { attachReadToReference } from '../tracks/attach-read-to-reference';
import type { AttachedRead } from '../tracks/attached-reads-store';

type Files = readonly { id: string; path: string }[];
type AttachmentResult = { reads: AttachedRead[]; missing: string[] };
const empty: AttachmentResult = { reads: [], missing: [] };

export function useSavedReadAttachments(
  tabId: string,
  viewId: string | undefined,
  attachments: Files | undefined,
  referencePath: string,
  evidencePath: string | null
): AttachmentResult {
  const previous = useRef(attachments);
  if (
    attachments !== previous.current &&
    (!attachments ||
      attachments.length !== previous.current?.length ||
      attachments.some(
        (file, i) =>
          file.id !== previous.current?.[i].id || file.path !== previous.current?.[i].path
      ))
  )
    previous.current = attachments;
  const files = previous.current;
  const [loaded, setLoaded] = useState<{
    files: Files;
    owner: string;
    referencePath: string;
    evidencePath: string | null;
    result: AttachmentResult;
  }>();
  const owner = JSON.stringify([tabId, viewId]);
  useEffect(() => {
    if (
      !files?.length ||
      !viewId ||
      (!evidencePath && files.some((file) => !isAbsoluteFilesystemPath(file.path)))
    )
      return;
    let active = true;
    void Promise.allSettled(
      files.map((file) =>
        attachReadToReference(
          owner,
          referencePath,
          evidencePath ? resolveAlignmentQueryPath(file.path, evidencePath) : file.path,
          {
            readIdOverride: file.id,
            restoreOnly: true,
          }
        )
      )
    ).then((results) => {
      if (!active) return;
      const reads: AttachedRead[] = [];
      const missing: string[] = [];
      results.forEach((result, i) => {
        if (result.status === 'fulfilled') reads.push(result.value.read);
        else missing.push(files[i].path.split(/[\\/]/).pop() ?? files[i].path);
      });
      setLoaded({ owner, files, referencePath, evidencePath, result: { reads, missing } });
    });
    return () => {
      active = false;
    };
  }, [files, owner, referencePath, evidencePath, viewId]);
  return loaded &&
    loaded.owner === owner &&
    loaded.files === files &&
    loaded.referencePath === referencePath &&
    loaded.evidencePath === evidencePath
    ? loaded.result
    : empty;
}
