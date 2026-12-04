import { z } from 'zod';
import type { WorkspaceFolder } from '../../../stores/workspaceStore';
import { resultTool, toolFailure, toolSuccess } from '../../agent-bridge/public/tool-result';
import {
  cloneCheckResultSchema,
  discoverCloneCheckInputs,
  executeCloneCheck,
} from '../../alignment-manager/public/check-sanger-clones';

export const CHECK_SANGER_CLONES_DESCRIPTION =
  'Check one or more raw Sanger (.ab1) reads or a folder from the current project. Use this for “check these clones”. Pass the dropped project paths. It finds candidate project references using the read data, checks supported matches, and opens saved Track Views. Report called differences, unresolved bases, any structural findings requiring review, and unmatched reads. Ask about a reference only for reads that need clarification. Never infer sample group or reference from the filename.';

export const checkSangerClonesSchema = z
  .object({
    mode: z
      .enum(['check', 'inspect-matches'])
      .optional()
      .describe(
        'Defaults to check, which saves and opens matching results. Use inspect-matches only if the user asks to preview possible matches without saving.'
      ),
    inputPaths: z.array(z.string().min(1)).min(1).max(100),
    referencePath: z
      .string()
      .min(1)
      .optional()
      .describe('Supply only when the user specifies the reference.'),
  })
  .strict();

const matchEvidenceSchema = z.object({
  referencePath: z.string(),
  strand: z.enum(['forward', 'reverse', 'undetermined']),
  matchedBases: z.number(),
  alignedBases: z.number(),
  readLength: z.number(),
  identity: z.number(),
  coverage: z.number(),
});

export const checkSangerClonesOutputSchema = z.object({
  ok: z.literal(true),
  skippedReferences: z
    .array(
      z.object({
        referencePath: z.string(),
        reason: z.enum(['too-large', 'multiple-records', 'not-nucleotide', 'invalid-format']),
      })
    )
    .describe('Project files excluded from matching and the reason each could not be used.'),
  matches: z.array(z.object({ readPath: z.string(), evidence: matchEvidenceSchema })),
  results: z.array(cloneCheckResultSchema),
  unresolved: z.array(
    z.object({
      readPath: z.string(),
      status: z.enum(['ambiguous', 'unmatched']),
      candidates: z.array(matchEvidenceSchema),
    })
  ),
});

export function createCheckSangerClonesTool(folders: WorkspaceFolder[]) {
  return resultTool({
    description: CHECK_SANGER_CLONES_DESCRIPTION,
    inputSchema: checkSangerClonesSchema,
    execute: async (input) => {
      const results: Awaited<ReturnType<typeof executeCloneCheck>>[] = [];
      let startingResult = false;
      try {
        const { groups, unresolved, skippedReferences } = await discoverCloneCheckInputs(
          folders,
          input
        );
        const matches = groups.flatMap((group) =>
          group.reads.map(({ readPath, evidence }) => ({ readPath, evidence }))
        );
        if (input.mode === 'inspect-matches')
          return toolSuccess({ matches, results, unresolved, skippedReferences });
        for (const group of groups) {
          const labels = new Map<string, number>();
          for (const read of group.reads) {
            const label = read.sampleName?.trim();
            if (label) labels.set(label, (labels.get(label) ?? 0) + 1);
          }
          const reads = group.reads.map((read) => {
            const label = read.sampleName?.trim();
            const repeated = label && label.length <= 256 && (labels.get(label) ?? 0) > 1;
            return { path: read.readPath, sample: repeated ? { id: label, label } : undefined };
          });
          startingResult = true;
          const result = await executeCloneCheck({
            folders,
            referencePath: group.referencePath,
            reads,
          });
          results.push(result);
          startingResult = false;
        }
        return toolSuccess({ matches, results, unresolved, skippedReferences });
      } catch (error) {
        return toolFailure({
          code: 'CLONE_CHECK_FAILED',
          error: error instanceof Error ? error.message : 'Could not check these reads.',
          stateChanged: results.length > 0 ? true : startingResult ? 'unknown' : false,
          retriable: false,
          partialEffects: results.map(({ sessionId, view }) => ({ sessionId, view })),
        });
      }
    },
  });
}
