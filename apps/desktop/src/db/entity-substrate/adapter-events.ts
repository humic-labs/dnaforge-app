import {
  DESKTOP_EVENTS,
  emitDesktopEvent,
  type EntityProjectionUpdatedDetail,
} from '../../shared/desktop-event-bus';

export const ENTITY_PROJECTION_UPDATED_EVENT = DESKTOP_EVENTS.entityProjectionUpdated;
export type { EntityProjectionUpdatedDetail };

export function announceProjectionUpdated(kind: string, id: string): void {
  emitDesktopEvent('waypoint:entity-projection-updated', { kind, id });
}
