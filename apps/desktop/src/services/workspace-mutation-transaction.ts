import { createPublicationQueue } from '../shared/publication-queue';
import type { WorkspaceMutationOptions as RendererWorkspaceMutationOptions } from '../shared/artifact-operation-ports';
import { platform } from '../platform';

const queuePassiveAdmission = createPublicationQueue();

export function isWorkspaceMutationBusyError(error: unknown): boolean {
  return error instanceof Error && error.message.includes('WORKSPACE_SYNC_MUTATION_BUSY');
}

export async function withRendererWorkspaceMutation<T>(
  workspaceRoot: string | null | undefined,
  operation: (mutationToken?: string) => Promise<T>,
  parentToken?: string,
  options: RendererWorkspaceMutationOptions & { prepareLooseSources?: boolean } = {}
): Promise<T> {
  const root = workspaceRoot?.trim();
  const fileSystem = platform().fs;
  const begin = fileSystem?.beginWorkspaceMutation;
  const end = fileSystem?.endWorkspaceMutation;
  if (!root || !begin || !end) return operation();

  const token =
    options.waitForAvailability && !parentToken
      ? await queuePassiveAdmission(root, () =>
          options.prepareLooseSources
            ? begin(root, undefined, true, 'loose-catalog-sources')
            : begin(root, undefined, true)
        )
      : options.waitForAvailability
        ? await begin(root, parentToken, true)
        : await begin(root, parentToken);
  try {
    return await operation(token);
  } finally {
    await end(token);
  }
}
