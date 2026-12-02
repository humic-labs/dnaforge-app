import { userMessagePayload, userMessagePayloadFromError } from '@waypoint/user-messages';
import { z } from 'zod';
import { ActiveMolstarViewerError } from '../../page/public/embeds/structure3d/viewerCache';
import { MolViewSpecSceneError } from '../../page/public/embeds/structure3d/molstar/molViewSpec';
import { toolFailure, type ToolFailure } from '../tool-result';
import { isRendererToolError, throwStructureError } from './errors';

export type StructurePartialEffect =
  | 'native-scene-rendered'
  | { readonly kind: 'saved-molecular-view'; readonly referenceId: string };

export type StructureFailureOptions =
  | {
      kind: 'scene';
      nativeApplied?: boolean;
      partialEffects?: readonly StructurePartialEffect[];
    }
  | {
      kind: 'operation';
      mutating: boolean;
      partialEffects?: readonly StructurePartialEffect[];
    };

export function rethrowActiveViewerError(error: unknown, viewerId: string): never {
  if (isRendererToolError(error)) {
    throw error;
  }
  if (error instanceof MolViewSpecSceneError) {
    throwStructureError(
      error.code,
      error.message,
      { viewerId },
      error.code === 'VIEWER_NOT_FOUND' || error.code === 'PLUGIN_NOT_READY'
    );
  }
  if (error instanceof ActiveMolstarViewerError) {
    throwStructureError(
      error.code,
      error.message,
      error.details,
      error.code === 'VIEWER_NOT_FOUND'
    );
  }
  throwStructureError(
    'MOLSTAR_RUNTIME_ERROR',
    error instanceof Error ? error.message : String(error),
    { viewerId },
    true
  );
}

export function formatStructureToolFailure(
  error: unknown,
  options: StructureFailureOptions
): ToolFailure {
  const record =
    error && typeof error === 'object'
      ? (error as {
          code?: unknown;
          message?: unknown;
          retriable?: unknown;
          details?: Record<string, unknown>;
        })
      : undefined;
  const details = options.kind === 'operation' ? record?.details : undefined;
  const isAbort = error instanceof Error && error.name === 'AbortError';
  const code = isAbort
    ? 'CANCELED'
    : error instanceof MolViewSpecSceneError || error instanceof ActiveMolstarViewerError
      ? error.code
      : typeof record?.code === 'string'
        ? record.code
        : options.kind === 'scene'
          ? 'MVS_OPERATION_FAILED'
          : 'STRUCTURE_OPERATION_FAILED';
  const message =
    error instanceof Error
      ? error.message
      : typeof record?.message === 'string'
        ? record.message
        : String(error);
  const publicMessage = userMessagePayloadFromError(error);
  const knownDetailsState = details?.stateChanged;
  const stateChanged =
    error instanceof MolViewSpecSceneError
      ? error.stateChanged
      : knownDetailsState === true ||
          knownDetailsState === false ||
          knownDetailsState === 'unknown'
        ? knownDetailsState
        : options.kind === 'scene'
          ? options.nativeApplied
            ? 'unknown'
            : false
          : !options.mutating || error instanceof z.ZodError
            ? false
            : 'unknown';
  const partialEffects: readonly StructurePartialEffect[] =
    options.partialEffects ??
    (options.kind === 'scene' && options.nativeApplied ? ['native-scene-rendered'] : []);

  return toolFailure({
    code,
    error: message,
    ...(publicMessage
      ? { userMessagePayload: publicMessage }
      : code === 'DOCUMENT_OWNER_REQUIRED'
        ? { userMessagePayload: userMessagePayload('molecular.documentUnlinked') }
        : {}),
    retriable:
      typeof record?.retriable === 'boolean' ? record.retriable : code === 'PLUGIN_NOT_READY',
    stateChanged,
    partialEffects,
    ...(details ? { details } : {}),
  });
}

export function sceneToolFailure(error: unknown, nativeApplied = false): ToolFailure {
  return formatStructureToolFailure(error, { kind: 'scene', nativeApplied });
}
