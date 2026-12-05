import type { Canvas3D } from 'molstar/lib/mol-canvas3d/canvas3d';
import type { MarkingPass } from 'molstar/lib/mol-canvas3d/passes/marking';
import type { ProgramVariant } from 'molstar/lib/mol-gl/webgl/render-item';

const INTERACTION_PROGRAM_VARIANTS: ProgramVariant[] = ['marking', 'pick'];
const SCENE_SETTLE_MS = 250;
const IDLE_TIMEOUT_MS = 1000;

export type InteractionProgramCanvas = Pick<Canvas3D, 'reprCount' | 'props'> & {
  readonly webgl: Pick<Canvas3D['webgl'], 'extensions' | 'isContextLost' | 'resources'>;
};

export function prelinkInteractionPrograms(
  canvas3d: InteractionProgramCanvas,
  marking?: Pick<MarkingPass, 'update'>
): void {
  if (!canvas3d.webgl.extensions.parallelShaderCompile) return;
  let settleTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  const cancelSettle = () => {
    if (settleTimer !== undefined) clearTimeout(settleTimer);
    settleTimer = undefined;
  };
  canvas3d.reprCount.subscribe({
    next: (count) => {
      cancelSettle();
      if (count === 0) return;
      settleTimer = setTimeout(() => {
        settleTimer = undefined;
        whenIdle(() => {
          if (disposed || canvas3d.webgl.isContextLost) return;
          canvas3d.webgl.resources.linkPrograms(INTERACTION_PROGRAM_VARIANTS);
          marking?.update(canvas3d.props.marking);
        });
      }, SCENE_SETTLE_MS);
    },
    complete: () => {
      disposed = true;
      cancelSettle();
    },
  });
}

function whenIdle(run: () => void): void {
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(run, { timeout: IDLE_TIMEOUT_MS });
  } else {
    setTimeout(run, 0);
  }
}
