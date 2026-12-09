export const TAB_PORTAL_HOST_ATTACHED_EVENT = 'waypoint:tab-portal-host-attached';

export const TAB_PORTAL_HOST_DETACHING_EVENT = 'waypoint:tab-portal-host-detaching';

export const PORTAL_REATTACH_STABLE_WIDTH_SAMPLES = 4;

export interface PortalWidthStability {
  candidateWidth: number | null;
  consecutiveSamples: number;
}

export const INITIAL_PORTAL_WIDTH_STABILITY: PortalWidthStability = {
  candidateWidth: null,
  consecutiveSamples: 0,
};

export interface PortalWidthStabilityResult {
  state: PortalWidthStability;
  settled: boolean;
}

export function samplePortalReattachWidth(
  state: PortalWidthStability,
  width: number
): PortalWidthStabilityResult {
  if (width <= 0) {
    return { state: INITIAL_PORTAL_WIDTH_STABILITY, settled: false };
  }

  const matchesCandidate =
    state.candidateWidth !== null && Math.abs(width - state.candidateWidth) <= 1;
  const nextState = {
    candidateWidth: matchesCandidate ? state.candidateWidth : width,
    consecutiveSamples: matchesCandidate ? state.consecutiveSamples + 1 : 1,
  };
  return {
    state: nextState,
    settled: nextState.consecutiveSamples >= PORTAL_REATTACH_STABLE_WIDTH_SAMPLES,
  };
}

export function createPortalWidthSampler() {
  let frame: number | null = null;
  let settling = false;

  function cancel() {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
    settling = false;
  }

  return {
    get settling() {
      return settling;
    },
    cancel,
    start(readWidth: () => number | null, onSettled: () => void, onSample?: () => void) {
      cancel();
      settling = true;
      let state = INITIAL_PORTAL_WIDTH_STABILITY;
      function sample() {
        const width = readWidth();
        if (width === null) {
          frame = null;
          return;
        }
        const result = samplePortalReattachWidth(state, width);
        state = result.state;
        onSample?.();
        if (result.settled) {
          frame = null;
          settling = false;
          onSettled();
        } else {
          frame = requestAnimationFrame(sample);
        }
      }
      frame = requestAnimationFrame(sample);
    },
  };
}
