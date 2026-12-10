import catalog from '../../../../../test-fixtures/contracts/toolbox-status-catalog.json';
import type { CapabilityStatus, ComponentStatus, ToolboxStatusResponse } from './types';

type AnnotationId = keyof typeof catalog.annotation;
type Status = ComponentStatus['status'];
const annotationIds = Object.keys(catalog.annotation) as AnnotationId[];

function annotationComponent(id: AnnotationId, status: Status, percent = 0): ComponentStatus {
  const metadata = catalog.annotation[id];
  const component: ComponentStatus = {
    id,
    label: id === 'databases' ? 'Annotation Databases' : id,
    status,
    source: 'downloaded',
  };
  if (status === 'ready') return { ...component, version: metadata.version, path: metadata.path };
  if (status === 'downloading') {
    return {
      ...component,
      progress: { phase: 'downloading', percent, detail: '' },
      size_mb: metadata.sizeMb,
    };
  }
  return component;
}

export function deriveStatus(components: ComponentStatus[]): CapabilityStatus['status'] {
  if (components.length === 0) return 'unavailable';
  const statuses = components.map((c) => c.status);
  if (statuses.every((s) => s === 'ready')) return 'ready';
  if (statuses.some((s) => s === 'downloading')) return 'downloading';
  if (statuses.some((s) => s === 'error')) return 'error';
  return 'unavailable';
}

function capability(id: string, label: string, components: ComponentStatus[]): CapabilityStatus {
  return {
    id,
    label,
    status: deriveStatus(components),
    source: 'builtin',
    tier: 'base',
    auto_install: true,
    components,
  };
}

function scenario(
  componentFor: (id: AnnotationId) => ComponentStatus,
  mafftReady = true
): ToolboxStatusResponse {
  return {
    capabilities: [
      capability('annotation', 'Annotation Engine', annotationIds.map(componentFor)),
      ...catalog.builtins.map(({ id, label, component }) =>
        capability(id, label, [
          {
            id: component.id,
            label: component.label,
            status: id === 'alignment' && !mafftReady ? 'unavailable' : 'ready',
            source: component.system ? 'system' : 'builtin',
          },
        ])
      ),
    ],
  };
}

function uniformScenario(
  tools: Status,
  databases: Status,
  toolPct = 0,
  dbPct = 0,
  mafftReady = true
) {
  return scenario(
    (id) =>
      id === 'databases'
        ? annotationComponent(id, databases, dbPct)
        : annotationComponent(id, tools, toolPct),
    mafftReady
  );
}

export const sidecarScenarios = {
  freshInstall: () => uniformScenario('unavailable', 'unavailable', 0, 0, false),
  downloadingTools: (percent = 0) => uniformScenario('downloading', 'unavailable', percent),
  downloadingDatabases: (percent = 0) => uniformScenario('ready', 'downloading', 0, percent),
  downloadingAll: (toolPct = 0, dbPct = 0) =>
    uniformScenario('downloading', 'downloading', toolPct, dbPct),
  fullyReady: () => uniformScenario('ready', 'ready'),
  toolsError: () => uniformScenario('error', 'unavailable'),

  partialReady: (readyTools: string[]) => {
    const dbReady = annotationIds.every((id) => readyTools.includes(id));
    return scenario((id) => {
      const ready = id === 'databases' ? dbReady : readyTools.includes(id);
      return annotationComponent(id, ready ? 'ready' : 'unavailable');
    });
  },

  mixedComponentStatus: () =>
    scenario((id) => {
      if (id === 'blastn') return annotationComponent(id, 'ready');
      if (id === 'diamond') return annotationComponent(id, 'downloading', 45);
      return annotationComponent(id, 'unavailable');
    }),
} as const;

export function withMafft(scenario: ToolboxStatusResponse): ToolboxStatusResponse {
  return {
    capabilities: scenario.capabilities.map((cap) =>
      cap.id === 'alignment'
        ? {
            ...cap,
            status: 'ready' as const,
            components: [{ id: 'mafft', label: 'MAFFT', status: 'ready', source: 'system' }],
          }
        : cap
    ),
  };
}

export function withPlugin(
  scenario: ToolboxStatusResponse,
  pluginId: string,
  opts: { label?: string; status?: ComponentStatus['status']; url?: string } = {}
): ToolboxStatusResponse {
  const { label = pluginId, status = 'ready', url = 'http://localhost:9000' } = opts;
  return {
    capabilities: [
      ...scenario.capabilities,
      {
        id: pluginId,
        label,
        status,
        source: 'plugin',
        tier: 'optional',
        auto_install: false,
        components: [{ id: pluginId, label, status, source: 'plugin', path: url }],
      },
    ],
  };
}
