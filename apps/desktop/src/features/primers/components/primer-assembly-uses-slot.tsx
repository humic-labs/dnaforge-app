import type { ComponentType } from 'react';
import type { PrimerArtifactV1 } from '../primer-artifact';

type PrimerAssemblyUsesRenderer = ComponentType<{ artifact: PrimerArtifactV1 }>;

let registeredRenderer: PrimerAssemblyUsesRenderer | null = null;

export function registerPrimerAssemblyUsesRenderer(renderer: PrimerAssemblyUsesRenderer): void {
  registeredRenderer = renderer;
}

export function PrimerAssemblyUsesSlot({ artifact }: { artifact: PrimerArtifactV1 }) {
  const Renderer = registeredRenderer;
  return Renderer ? <Renderer artifact={artifact} /> : null;
}
