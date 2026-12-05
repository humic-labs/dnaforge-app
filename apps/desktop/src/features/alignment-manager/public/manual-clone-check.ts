import type { WorkspaceFolder } from '../../../stores/workspaceStore';
import { resolveSequencePackageProductPath } from '../../sequence/public/sequence-package-product';
import { executeCloneCheck } from '../check-clone-result';
import { selectAlignmentQueryFiles } from '../utils/select-alignment-query-files';

export async function selectAndCheckSangerFiles(
  entry: { path: string; packageKind?: string },
  kind: 'read' | 'reference',
  folders: WorkspaceFolder[]
) {
  const source =
    entry.packageKind === 'sequence'
      ? await resolveSequencePackageProductPath(entry.path)
      : entry.path;
  const selectingReference = kind === 'read';
  const selected = await selectAlignmentQueryFiles(source, {
    multiple: !selectingReference,
    title: selectingReference ? 'Choose a reference' : 'Choose Sanger reads',
    filters: selectingReference
      ? [
          {
            name: 'Nucleotide reference',
            extensions: ['gb', 'gbk', 'genbank', 'dna', 'fa', 'fna', 'fasta'],
          },
        ]
      : [{ name: 'Sanger reads', extensions: ['ab1', 'abi'] }],
  });
  if (!selected) return;
  const paths = Array.isArray(selected) ? selected : [selected];
  if (!paths.length) return;
  const result = await executeCloneCheck({
    folders,
    referencePath: selectingReference ? paths[0] : source,
    reads: (selectingReference ? [source] : paths).map((path) => ({ path })),
  });
  if (!result.view)
    throw new Error(result.warnings.join(' ') || 'The alignment did not produce a saved view.');
}
