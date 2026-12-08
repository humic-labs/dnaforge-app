export const DEFAULT_INTERACTIVE_ARTIFACT_HEIGHT = 420;
export const MIN_INTERACTIVE_ARTIFACT_HEIGHT = 200;
export const MAX_INTERACTIVE_ARTIFACT_HEIGHT = 900;

export interface InteractiveArtifactEmbedAttrs {
  filePath?: string;
  title?: string;
  height?: number;
}

export function clampInteractiveArtifactHeight(height?: unknown): number {
  if (typeof height !== 'number' || !Number.isFinite(height)) {
    return DEFAULT_INTERACTIVE_ARTIFACT_HEIGHT;
  }
  return Math.min(
    MAX_INTERACTIVE_ARTIFACT_HEIGHT,
    Math.max(MIN_INTERACTIVE_ARTIFACT_HEIGHT, Math.round(height))
  );
}
