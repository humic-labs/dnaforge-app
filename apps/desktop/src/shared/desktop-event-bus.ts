import type { LimsRegistrationChangedDetail } from './registry-change';

export interface WorkspaceFilesChangedDetail {
  path?: string | null;
  workspaceRoot?: string | null;
  workspaceRoots?: string[];
  revealPath?: string | null;
  revealPaths?: string[];
  createdNewWorkspace?: boolean;
  createdWorkspaceName?: string | null;
  revisionId?: string | null;
}

export interface WorkspaceReconciledEventDetail {
  path: string | null;
  workspaceRoot: string;
}

export interface WorkspaceReconciledBusDetail {
  path?: string | null;
  workspaceRoot?: string | null;
  filePaths?: string[];
}

export interface RegistryOpenRequest {
  entityId: string | null;
  fallbackSearch: string;
  organizationId?: string;
  action?: 'browse' | 'claim';
}

export interface EntityProjectionUpdatedDetail {
  kind: string;
  id: string;
}

export interface ViewOriginalProviderSourceDetail {
  workspaceId: number;
  entityId: string;
  sourceRecordId: string;
  label?: string;
}

export interface ImportWizardAddItemsDetail {
  requestId: string;
  items: unknown[];
}

export const DESKTOP_EVENTS = Object.freeze({
  workspaceFilesChanged: 'waypoint:workspace-files-changed',
  workspaceReconciled: 'waypoint:workspace-reconciled',
  openEntity: 'waypoint:open-entity',
  openLimsRegistry: 'waypoint:open-lims-registry',
  limsRegistryChanged: 'waypoint:lims-registry-changed',
  limsRegistrationChanged: 'waypoint:lims-registration-changed',
  entityProjectionUpdated: 'waypoint:entity-projection-updated',
  closeActiveTab: 'waypoint:close-active-tab',
  predictionsChanged: 'waypoint:predictions-changed',
  importWizardAddItems: 'waypoint:import-wizard-add-items',
  viewOriginalProviderSource: 'waypoint:view-original-provider-source',
  workspaceFileRelocated: 'waypoint:workspace-file-relocated',
} as const);

export interface DesktopEventMap {
  'waypoint:workspace-files-changed': WorkspaceFilesChangedDetail | undefined;
  'waypoint:workspace-reconciled': WorkspaceReconciledBusDetail | undefined;
  'waypoint:open-entity': object;
  'waypoint:open-lims-registry': RegistryOpenRequest | null | undefined;
  'waypoint:lims-registry-changed': void;
  'waypoint:lims-registration-changed': LimsRegistrationChangedDetail;
  'waypoint:entity-projection-updated': EntityProjectionUpdatedDetail;
  'waypoint:close-active-tab': void;
  'waypoint:predictions-changed': void;
  'waypoint:import-wizard-add-items': ImportWizardAddItemsDetail;
  'waypoint:view-original-provider-source': ViewOriginalProviderSourceDetail;
  'waypoint:workspace-file-relocated': Record<string, unknown>;
}

export type DesktopEventName = keyof DesktopEventMap;

type EmitArgs<K extends DesktopEventName> = DesktopEventMap[K] extends void
  ? []
  : undefined extends DesktopEventMap[K]
    ? [detail?: DesktopEventMap[K]]
    : [detail: DesktopEventMap[K]];

export function createDesktopEvent<K extends DesktopEventName>(
  type: K,
  ...args: EmitArgs<K>
): CustomEvent<DesktopEventMap[K]> {
  const detail = args[0] as DesktopEventMap[K];
  return detail === undefined
    ? new CustomEvent<DesktopEventMap[K]>(type)
    : new CustomEvent<DesktopEventMap[K]>(type, { detail });
}

export function emitDesktopEvent<K extends DesktopEventName>(
  type: K,
  ...args: EmitArgs<K>
): CustomEvent<DesktopEventMap[K]> | null {
  if (typeof window === 'undefined') return null;
  const event = createDesktopEvent(type, ...args);
  window.dispatchEvent(event);
  return event;
}

export function onDesktopEvent<K extends DesktopEventName>(
  type: K,
  listener: (detail: DesktopEventMap[K], event: CustomEvent<DesktopEventMap[K]>) => void
): () => void {
  if (typeof window === 'undefined') return () => undefined;
  const handler = (event: Event): void => {
    const custom = event as CustomEvent<DesktopEventMap[K]>;
    listener(custom.detail, custom);
  };
  window.addEventListener(type, handler);
  return () => window.removeEventListener(type, handler);
}

export const desktopEventBus = Object.freeze({
  events: DESKTOP_EVENTS,
  create: createDesktopEvent,
  emit: emitDesktopEvent,
  on: onDesktopEvent,
});
