import { withUserMessage } from '@waypoint/user-messages';
import { useState, useCallback, useEffect } from 'react';
import { primerArtifactRelativePath } from '../primer-artifact-service';
import { createFileAuthoritativePrimer } from '../create-file-authoritative-primer';
import type { CreatePrimerInput, BoundPrimer } from '../types';
import { runWorkflowAction } from '../../../lib/workflow-telemetry';
import { subscribePrimerBindingsChanged } from '../primer-binding-events';
import { primerServices } from '../primer-services';

export function usePrimers(sequenceId: number | null, workspaceRoot?: string) {
  const [primers, setPrimers] = useState<BoundPrimer[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  const loadPrimers = useCallback(async () => {
    if (sequenceId == null) {
      setPrimers([]);
      return;
    }
    setIsLoading(true);
    setError(null);
    try {
      const result = await primerServices.persistence.listLegacyBoundPrimers(sequenceId);
      setPrimers(result);
    } catch (err) {
      console.error('Failed to load primers:', err instanceof Error ? err.message : err);
      setError(
        err instanceof Error
          ? err
          : withUserMessage(new Error('Failed to load primers'), 'failure.failed-to-load-primers')
      );
    } finally {
      setIsLoading(false);
    }
  }, [sequenceId]);

  useEffect(() => {
    loadPrimers();
  }, [loadPrimers]);

  useEffect(() => {
    if (sequenceId == null) return undefined;
    return subscribePrimerBindingsChanged((changedSequenceId) => {
      if (changedSequenceId === sequenceId) void loadPrimers();
    });
  }, [sequenceId, loadPrimers]);

  const handleCreate = useCallback(
    async (input: CreatePrimerInput) => {
      await createFileAuthoritativePrimer(input);
      await loadPrimers();
    },
    [loadPrimers]
  );

  const handleDetach = useCallback(
    async (bindingId: string) => {
      const primer = primers.find((candidate) => candidate.binding.id === bindingId);
      await runWorkflowAction(
        { workflow: 'primer', action: 'detach' },
        async () => {
          if (primer && primerArtifactRelativePath(primer)) {
            if (!workspaceRoot) {
              throw new Error('Cannot detach a file-backed primer without its owning project.');
            }
            await primerServices.persistence.detachBinding({ primer, workspaceRoot, bindingId });
          } else {
            await primerServices.persistence.deleteLegacyBinding(bindingId);
          }
        },
        () => ({ status: 'detached', affectedCount: 1 })
      );
      setPrimers((prev) => prev.filter((p) => p.binding.id !== bindingId));
    },
    [primers, workspaceRoot]
  );

  return {
    primers,
    isLoading,
    error,
    reload: loadPrimers,
    create: handleCreate,
    detach: handleDetach,
  };
}
