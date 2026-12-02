import {
  DESKTOP_EVENTS,
  emitDesktopEvent,
  onDesktopEvent,
} from '../../shared/desktop-event-bus';
import type { LimsRegistrationChangedDetail } from '../../shared/registry-change';
export type { LimsRegistrationChangedDetail } from '../../shared/registry-change';
export const LIMS_REGISTRATION_CHANGED_EVENT = DESKTOP_EVENTS.limsRegistrationChanged;
export {
  REGISTRY_CHANGED_EVENT as LIMS_REGISTRY_CHANGED_EVENT,
  emitRegistryChanged as emitLimsRegistryChanged,
  subscribeRegistryChanged as subscribeLimsRegistryChanged,
} from '../../shared/registry-events';

export function emitLimsRegistrationChanged(detail: LimsRegistrationChangedDetail = {}): void {
  emitDesktopEvent('waypoint:lims-registration-changed', detail);
}

export function subscribeLimsRegistrationChanged(
  listener: (detail: LimsRegistrationChangedDetail) => void
): () => void {
  return onDesktopEvent('waypoint:lims-registration-changed', (detail) => listener(detail ?? {}));
}
