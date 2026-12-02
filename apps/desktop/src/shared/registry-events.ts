import {
  DESKTOP_EVENTS,
  emitDesktopEvent,
  onDesktopEvent,
  type RegistryOpenRequest,
} from './desktop-event-bus';

export const REGISTRY_CHANGED_EVENT = DESKTOP_EVENTS.limsRegistryChanged;
export const OPEN_REGISTRY_EVENT = DESKTOP_EVENTS.openLimsRegistry;
export type { RegistryOpenRequest };

export function emitRegistryChanged(): void {
  emitDesktopEvent('waypoint:lims-registry-changed');
}

export function subscribeRegistryChanged(listener: () => void): () => void {
  return onDesktopEvent('waypoint:lims-registry-changed', () => listener());
}

export function requestRegistryOpen(request?: RegistryOpenRequest): void {
  emitDesktopEvent('waypoint:open-lims-registry', request ?? null);
}

export function subscribeRegistryOpen(
  listener: (request: RegistryOpenRequest | null) => void
): () => void {
  return onDesktopEvent('waypoint:open-lims-registry', (detail) => listener(detail ?? null));
}
