import { createHash, randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { sangerRead } from '../../src/test/sanger-read-fixture.ts';

export const SANGER_FIXTURE_GAP_COLUMN = 190;

export async function createSavedSangerFixture(page, workspace) {
  const directory = join(workspace, 'Sanger pan ' + randomUUID().slice(0, 8));
  await mkdir(directory);
  const referencePath = join(directory, 'reference.gb');
  let state = 47883;
  const reference = Array.from({ length: 1100 }, () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return 'ACGT'[state >>> 30];
  }).join('');
  const text =
    'LOCUS       PanReference  1100 bp    DNA     linear   SYN\nORIGIN\n        1 ' +
    reference.toLowerCase() +
    '\n//\n';
  await writeFile(referencePath, text);
  const hash = createHash('sha256').update(text).digest('hex');
  const alignedReference = reference.slice(0, SANGER_FIXTURE_GAP_COLUMN) + '-' + reference.slice(SANGER_FIXTURE_GAP_COLUMN);
  const alignedQuery = reference.slice(0, SANGER_FIXTURE_GAP_COLUMN) + 'G' + reference.slice(SANGER_FIXTURE_GAP_COLUMN);
  const complementary = { A: 'T', C: 'G', G: 'C', T: 'A' };
  const reverseRead = Array.from(alignedQuery)
    .reverse()
    .map((base) => complementary[base])
    .join('');
  const forwardPath = join(directory, 'forward.ab1'),
    reversePath = join(directory, 'reverse.ab1');
  const shortPath = join(directory, 'short.ab1');
  const shortRead = reference.slice(140, 620);
  await Promise.all([
    writeFile(forwardPath, sangerRead(alignedQuery)),
    writeFile(reversePath, sangerRead(reverseRead)),
    writeFile(shortPath, sangerRead(shortRead)),
  ]);
  return page.evaluate(
    async ({
      workspace,
      referencePath,
      hash,
      reference,
      alignedReference,
      alignedQuery,
      forwardPath,
      reversePath,
      shortPath,
      shortRead,
    }) => {
      const { registerWorkspaceFile } = await import('/src/db/workspace-catalog.ts');
      const { withRendererWorkspaceMutation } =
        await import('/src/services/workspace-mutation-transaction.ts');
      const entity = await withRendererWorkspaceMutation(workspace, (mutationToken) =>
        registerWorkspaceFile({
          workspaceRoot: workspace,
          path: referencePath,
          name: 'Pan reference',
          fileKind: 'genbank',
          entityType: 'sequence',
          mutationToken,
        })
      );
      const documentId = entity.id;
      const { useVerificationStore } =
        await import('/src/features/alignment-manager/store/store.ts');
      const { stateToSidecar, serializeSidecar } =
        await import('/src/features/alignment-manager/store/sidecar.ts');
      const { platform } = await import('/src/platform/index.ts');
      const { saveCurrentSequenceTrackView, editSavedTrackInstance } =
        await import('/src/features/sequence/sequence-track-view.ts');
      const sessionId = crypto.randomUUID(),
        time = new Date().toISOString();
      const tracks = [forwardPath, reversePath].map((path, i) => ({
        id: crypto.randomUUID(),
        label: i ? 'Reverse read' : 'Forward read',
        queryPath: path,
        sample: { id: 'clone', label: 'Sample consensus' },
        alignedAt: time,
        status: 'pass',
        mutations: [],
        alignment: {
          alignedReference,
          alignedQuery,
          referenceLength: reference.length,
          referenceOffset: 0,
          identity: 100,
          coverageStart: 1,
          coverageEnd: reference.length,
          algorithm: 'Recorded',
        },
      }));
      const session = {
        id: sessionId,
        name: 'Gapped Sanger fixture',
        mode: 'multi-per-clone',
        createdAt: time,
        tracks,
      };
      const independentSession = {
        ...session,
        id: crypto.randomUUID(),
        name: 'Short read alignment',
        tracks: [{
          ...tracks[0],
          id: crypto.randomUUID(),
          label: 'Short read',
          queryPath: shortPath,
          alignment: {
            ...tracks[0].alignment,
            alignedReference: shortRead,
            alignedQuery: shortRead,
            referenceOffset: 140,
            coverageStart: 141,
            coverageEnd: 620,
          },
        }],
      };
      const data = { documentId, activeSessionId: sessionId, sessions: [session, independentSession] };
      const sidecar = serializeSidecar(stateToSidecar('Pan reference', data, {}, 'sha256:' + hash));
      await platform().fs.writeTextFile(referencePath + '.waypoint.json', sidecar);
      const owner = useVerificationStore.getState();
      owner.registerReferenceSource(documentId, referencePath);
      if (!(await owner.loadSidecar(documentId)))
        throw Error('Could not load fixture alignment history');
      const { useSequenceStore } = await import('/src/features/sequence/store.ts');
      const { parseVerifiedSequenceBytes } = await import('/src/shared/parse-sequence-file.ts');
      const product = await parseVerifiedSequenceBytes(
        await platform().fs.readFile(referencePath),
        referencePath,
        hash
      );
      useSequenceStore.getState().setSequence(documentId, product.sequence);
      const options = {
        reference: { kind: 'catalog-sequence', entityId: documentId },
        referenceName: 'Pan reference',
        length: reference.length,
        workspaceRoot: workspace,
        sessionId,
        inputSequenceIds: [],
      };
      const saved = await saveCurrentSequenceTrackView({ ...options, name: 'Gapped Sanger pan' });
      const reduced = await saveCurrentSequenceTrackView({ ...options, name: 'Forward read only' });
      const stack = reduced.document.state.stack;
      const reverse = stack.find((row) => row.kind === 'sanger' && row.sourceId === tracks[1].id);
      if (!reverse) throw Error('Missing reverse fixture track');
      await editSavedTrackInstance(reduced, stack, { type: 'remove', id: reverse.id });
      await saveCurrentSequenceTrackView({
        ...options,
        name: 'Independent short read',
        sessionId: independentSession.id,
      });
      return saved.path;
    },
    {
      workspace,
      referencePath,
      hash,
      reference,
      alignedReference,
      alignedQuery,
      forwardPath,
      reversePath,
      shortPath,
      shortRead,
    }
  );
}
