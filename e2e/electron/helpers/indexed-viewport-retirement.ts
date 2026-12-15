import type { useCanvasStore } from '../../../apps/desktop/src/features/canvas/public/store';
import type {
  ActivePixiLinearRendererOperationSnapshot,
  WebGLSnapshot,
} from '../../../packages/core/genome-renderer/src/webgl-registry';

type CanvasStore = ReturnType<typeof useCanvasStore.getState>;
type Range = { start0: number; end0: number };
type Viewer = { instanceId: string; sessionId: string | null };
type RendererBinding = {
  runGeneration: string;
  webglInstanceId: string | null;
  webglInstanceCreatedAt: number | null;
};
type Commit = {
  instanceId: string;
  event: string;
  t: number;
  detail?: Record<string, unknown>;
};
type CaptureWindow = Window & {
  __test?: { getCanvasStore?: () => CanvasStore };
  __indexedGenomeViewerDebug?: Viewer;
  __indexedGenomeViewerEvents?: Commit[];
  __webglRendererOperationSnapshot?: () => ActivePixiLinearRendererOperationSnapshot;
  __webglStateSnapshot?: () => WebGLSnapshot;
  __dnaforgeFullAssemblyInteractionReadiness?: RendererBinding;
};

export function installIndexedViewportRetirementCapture(input: {
  key: string;
  entityId: string;
  sourcePath: string;
}) {
  if (Reflect.has(window, input.key)) throw new Error('The capture is already installed');
  const probe = window as CaptureWindow;
  const readStore = probe.__test?.getCanvasStore;
  if (!readStore) throw new Error('The actual canvas bridge is unavailable');
  const events = probe.__indexedGenomeViewerEvents;
  if (!Array.isArray(events)) throw new Error('The real viewport event publication is unavailable');
  const eventPushDescriptor = Object.getOwnPropertyDescriptor(events, 'push');
  const originalEventPush = events.push;
  const descriptor = Object.getOwnPropertyDescriptor(Storage.prototype, 'setItem');
  if (!descriptor || typeof descriptor.value !== 'function') {
    throw new Error('The native storage observer is unavailable');
  }
  const original: Storage['setItem'] = descriptor.value;
  const publications: Array<{
    at: number;
    tabs?: Array<{ id: string; sourceMatches: boolean; viewport: Range | null }>;
    error?: string;
  }> = [];
  const sameRange = (left: Range | null | undefined, right: Range) =>
    left?.start0 === right.start0 && left?.end0 === right.end0;
  const read = () => {
    const store = readStore();
    const panel = store.focusedPanelId ? store.panels[store.focusedPanelId] : undefined;
    const tab = panel?.tabs.find((candidate) => candidate.id === panel.activeTabId);
    const active = probe.__webglRendererOperationSnapshot?.();
    const registry = probe.__webglStateSnapshot?.();
    const instance = registry?.instances.find(
      (candidate) => candidate.instanceId === active?.instanceId
    );
    const debug = instance?.renderer.rendererDebug;
    const cameraValue =
      debug && typeof debug === 'object' && 'camera' in debug ? debug.camera : null;
    const camera =
      cameraValue &&
      typeof cameraValue === 'object' &&
      'viewStartBp' in cameraValue &&
      typeof cameraValue.viewStartBp === 'number' &&
      'viewEndBp' in cameraValue &&
      typeof cameraValue.viewEndBp === 'number'
        ? { start0: cameraValue.viewStartBp, end0: cameraValue.viewEndBp }
        : null;
    const viewer = probe.__indexedGenomeViewerDebug;
    const binding = probe.__dnaforgeFullAssemblyInteractionReadiness;
    const physicalOwnerBound = Boolean(
      viewer &&
      binding &&
      active?.verdict === 'exactly-one' &&
      instance &&
      binding.runGeneration === viewer.instanceId &&
      binding.webglInstanceId === active.instanceId &&
      binding.webglInstanceCreatedAt === active.instanceCreatedAt &&
      instance.instanceId === active.instanceId &&
      instance.createdAt === active.instanceCreatedAt
    );
    const commit =
      probe.__indexedGenomeViewerEvents
        ?.filter(
          (event) =>
            event.instanceId === viewer?.instanceId && event.event === 'external-viewport-commit'
        )
        .at(-1) ?? null;
    return {
      at: performance.now(),
      tab: tab
        ? {
            id: tab.id,
            entityId: tab.entityId,
            type: tab.type,
            sourcePath: tab.indexedGenome?.sourcePath,
            isDirty: Boolean(tab.isDirty),
            viewport: tab.viewState?.indexedViewport ?? null,
          }
        : null,
      viewer: viewer ? { instanceId: viewer.instanceId, sessionId: viewer.sessionId } : null,
      binding: binding
        ? {
            runGeneration: binding.runGeneration,
            webglInstanceId: binding.webglInstanceId,
            webglInstanceCreatedAt: binding.webglInstanceCreatedAt,
          }
        : null,
      physicalOwnerBound,
      domSessionId:
        document
          .querySelector('[data-testid="indexed-genome-tab"]')
          ?.getAttribute('data-session-id') ?? null,
      active: active ?? null,
      instance: instance
        ? {
            id: instance.instanceId,
            createdAt: instance.createdAt,
            connected: instance.container.connected,
            visible: instance.visible,
            alive: instance.app.alive && instance.app.destroyed !== true,
            frameCount: instance.frameCount,
            operation: instance.renderer.operationOracle,
          }
        : null,
      camera,
      commit,
    };
  };
  const observedSetItem: Storage['setItem'] = function (key, value) {
    const result = Reflect.apply(original, this, [key, value]);
    if (this !== localStorage || key !== 'waypoint-desktop-canvas') return result;
    try {
      const envelope: { state?: Pick<CanvasStore, 'panels'> } = JSON.parse(value);
      if (!envelope.state?.panels) throw new Error('The canvas persistence envelope changed');
      publications.push({
        at: performance.now(),
        tabs: Object.values(envelope.state.panels)
          .flatMap((panel) => panel.tabs)
          .filter((tab) => tab.entityId === input.entityId)
          .map((tab) => ({
            id: tab.id,
            sourceMatches: tab.indexedGenome?.sourcePath === input.sourcePath,
            viewport: tab.viewState?.indexedViewport ?? null,
          })),
      });
    } catch (error) {
      publications.push({ at: performance.now(), error: String(error) });
    }
    return result;
  };
  const commitWitnesses: Array<{ event: Commit; boundary: ReturnType<typeof read> }> = [];
  const commitObservationErrors: string[] = [];
  const observedEventPush = function (this: Commit[], ...entries: Commit[]): number {
    const length = Reflect.apply(originalEventPush, this, entries);
    if (this === events) {
      for (const entry of entries) {
        if (entry.event !== 'external-viewport-commit') continue;
        try {
          commitWitnesses.push({ event: structuredClone(entry), boundary: read() });
        } catch (error) {
          commitObservationErrors.push(String(error));
        }
      }
    }
    return length;
  };
  Object.defineProperty(Storage.prototype, 'setItem', { ...descriptor, value: observedSetItem });
  try {
    Object.defineProperty(events, 'push', {
      configurable: true,
      enumerable: false,
      writable: true,
      value: observedEventPush,
    });
  } catch (error) {
    Object.defineProperty(Storage.prototype, 'setItem', descriptor);
    throw error;
  }
  let retirementOrigin: ReturnType<typeof read> | null = null;
  let retirementEdge: {
    beforeClose: ReturnType<typeof read>;
    commitBoundary: (typeof commitWitnesses)[number];
  } | null = null;
  const control = {
    read,
    retirementOrigin: () => structuredClone(retirementOrigin),
    retirementEdge: () => structuredClone(retirementEdge),
    commitWitnesses: () =>
      structuredClone({ events: commitWitnesses, errors: commitObservationErrors }),
    publications: () => structuredClone(publications),
    retireAfterAcknowledgedFrame: async (saved: Range, retired: Range, deadlineMs: number) => {
      if (sameRange(saved, retired)) throw new Error('The viewport pair is vacuous');
      const first = read();
      retirementOrigin = first;
      const oldTabId = first.tab?.id;
      const oldViewerId = first.viewer?.instanceId;
      if (!oldTabId || !oldViewerId) throw new Error('The original native owner is absent');
      const origin = first.instance;
      const originOperation = origin?.operation;
      if (
        !first.physicalOwnerBound ||
        !origin ||
        !originOperation ||
        originOperation.completedFrameEpoch !== originOperation.presentedFrameEpoch ||
        !sameRange(first.camera, saved) ||
        !sameRange(first.tab?.viewport, saved)
      ) {
        throw new Error(
          'INCONCLUSIVE: the saved physical owner was not witnessed before the gesture'
        );
      }
      const originFrame = {
        instanceId: origin.id,
        instanceCreatedAt: origin.createdAt,
        generation: originOperation.rendererGeneration,
        epoch: originOperation.presentedFrameEpoch,
      };
      const deadline = performance.now() + deadlineMs;
      while (performance.now() < deadline) {
        const current = read();
        const operation = current.instance?.operation;
        const publication = commitWitnesses.findLast(
          (witness) =>
            witness.event.instanceId === oldViewerId &&
            witness.event.t >= first.at &&
            witness.event.detail?.start === retired.start0 &&
            witness.event.detail.end === retired.end0 &&
            witness.event.detail.id === current.commit?.detail?.id
        );
        const boundary = publication?.boundary;
        const boundaryInstance = boundary?.instance;
        const boundaryOperation = boundaryInstance?.operation;
        const matches =
          current.tab?.id === oldTabId &&
          current.tab.entityId === input.entityId &&
          current.tab.sourcePath === input.sourcePath &&
          !current.tab.isDirty &&
          sameRange(current.tab.viewport, saved) &&
          current.viewer?.instanceId === oldViewerId &&
          current.domSessionId === current.viewer.sessionId &&
          current.active?.verdict === 'exactly-one' &&
          current.physicalOwnerBound &&
          current.instance?.connected &&
          current.instance.visible &&
          current.instance.alive &&
          operation?.rendererGeneration === current.active.operationOracle?.rendererGeneration &&
          operation !== null &&
          operation !== undefined &&
          operation.completedFrameEpoch === operation.presentedFrameEpoch &&
          sameRange(current.camera, retired) &&
          current.commit?.detail?.start === retired.start0 &&
          current.commit.detail.end === retired.end0 &&
          boundary?.tab?.id === oldTabId &&
          boundary.tab.entityId === input.entityId &&
          boundary.tab.sourcePath === input.sourcePath &&
          sameRange(boundary.tab.viewport, saved) &&
          boundary.viewer?.instanceId === oldViewerId &&
          boundary.physicalOwnerBound &&
          boundary.domSessionId === boundary.viewer.sessionId &&
          boundaryInstance?.id === originFrame.instanceId &&
          boundaryInstance.createdAt === originFrame.instanceCreatedAt &&
          boundaryOperation?.rendererGeneration === originFrame.generation;
        if (matches && operation && current.instance && boundaryOperation) {
          if (
            originFrame.instanceId === current.instance.id &&
            originFrame.instanceCreatedAt === current.instance.createdAt &&
            originFrame.generation === operation.rendererGeneration &&
            operation.presentedFrameEpoch > boundaryOperation.presentedFrameEpoch
          ) {
            if (!publication) throw new Error('The real B publication witness is absent');
            retirementEdge = { beforeClose: current, commitBoundary: publication };
            window.dispatchEvent(new CustomEvent('waypoint:close-active-tab'));
            const closed = readStore();
            if (
              Object.values(closed.panels).some((panel) =>
                panel.tabs.some((tab) => tab.id === oldTabId)
              ) ||
              closed.recentlyClosed?.at(-1)?.tab.id !== oldTabId ||
              probe.__indexedGenomeViewerDebug?.instanceId !== oldViewerId
            ) {
              throw new Error('INCONCLUSIVE: close refused or retired view already cleaned');
            }
            closed.reopenLastClosedTab();
            const reopened = Object.values(readStore().panels)
              .flatMap((panel) => panel.tabs)
              .filter((tab) => tab.type === 'sequence' && tab.entityId === input.entityId);
            if (
              reopened.length !== 1 ||
              reopened[0].id === oldTabId ||
              reopened[0].indexedGenome?.sourcePath !== input.sourcePath ||
              !sameRange(reopened[0].viewState?.indexedViewport, saved)
            ) {
              throw new Error('The product reopen did not retain the distinct saved owner');
            }
            return {
              beforeClose: current,
              newTabId: reopened[0].id,
              afterReopen: read(),
              originFrame,
              origin: first,
              commitBoundary: publication,
              publicationsAtReopen: publications.length,
            };
          }
        }
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }
      throw new Error(
        'INCONCLUSIVE: actual acknowledged pending viewport overlap was not witnessed'
      );
    },
    dispose: () => {
      const errors = [];
      if (
        Object.getOwnPropertyDescriptor(Storage.prototype, 'setItem')?.value === observedSetItem
      ) {
        Object.defineProperty(Storage.prototype, 'setItem', descriptor);
      } else {
        errors.push('The storage observer ownership changed');
      }
      if (Object.getOwnPropertyDescriptor(events, 'push')?.value === observedEventPush) {
        if (eventPushDescriptor) Object.defineProperty(events, 'push', eventPushDescriptor);
        else Reflect.deleteProperty(events, 'push');
      } else {
        errors.push('The viewport publication observer ownership changed');
      }
      Reflect.deleteProperty(window, input.key);
      if (errors.length) throw new Error(errors.join('; '));
    },
  };
  Reflect.set(window, input.key, control);
}

export type IndexedViewportRetirementCapture = {
  retirementEdge: () => {
    beforeClose: ReturnType<IndexedViewportRetirementCapture['read']>;
    commitBoundary: {
      event: Commit;
      boundary: ReturnType<IndexedViewportRetirementCapture['read']>;
    };
  } | null;
  retirementOrigin: () => ReturnType<IndexedViewportRetirementCapture['read']> | null;
  commitWitnesses: () => {
    events: Array<{
      event: Commit;
      boundary: ReturnType<IndexedViewportRetirementCapture['read']>;
    }>;
    errors: string[];
  };
  read: () => {
    tab: { id: string; entityId: string; sourcePath?: string; viewport: Range | null } | null;
    viewer: Viewer | null;
    binding: RendererBinding | null;
    physicalOwnerBound: boolean;
    domSessionId: string | null;
    camera: Range | null;
    active: ActivePixiLinearRendererOperationSnapshot | null;
    instance: {
      id: string;
      createdAt: number;
      frameCount: number;
      operation: NonNullable<ActivePixiLinearRendererOperationSnapshot['operationOracle']> | null;
    } | null;
    commit: Commit | null;
  };
  publications: () => Array<{
    at: number;
    error?: string;
    tabs?: Array<{ id: string; sourceMatches: boolean; viewport: Range | null }>;
  }>;
  retireAfterAcknowledgedFrame: (
    saved: Range,
    retired: Range,
    deadlineMs: number
  ) => Promise<{
    newTabId: string;
    beforeClose: ReturnType<IndexedViewportRetirementCapture['read']>;
    afterReopen: ReturnType<IndexedViewportRetirementCapture['read']>;
  }>;
  dispose: () => void;
};
