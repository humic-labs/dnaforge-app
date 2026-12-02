export type LocalComputePhase =
  | 'unavailable'
  | 'starting'
  | 'restarting'
  | 'ready'
  | 'offline'
  | 'stopped';

export interface LocalComputeViewState {
  readonly phase: LocalComputePhase;
  readonly label: string;
  readonly canRestart: boolean;
  readonly busy: boolean;
}

const UNAVAILABLE_STATE: LocalComputeViewState = {
  phase: 'unavailable',
  label: 'Unavailable',
  canRestart: false,
  busy: false,
};

const OFFLINE_STATE: LocalComputeViewState = {
  phase: 'offline',
  label: 'Offline',
  canRestart: true,
  busy: false,
};

const STATUS_VIEW_STATES: Readonly<Record<string, LocalComputeViewState>> = {
  ready: { phase: 'ready', label: 'Running', canRestart: true, busy: false },
  starting: { phase: 'starting', label: 'Starting…', canRestart: false, busy: true },
  restarting: { phase: 'restarting', label: 'Restarting…', canRestart: false, busy: true },
  error: OFFLINE_STATE,
  timeout: OFFLINE_STATE,
  stopped: { phase: 'stopped', label: 'Stopped', canRestart: false, busy: false },
  unavailable: UNAVAILABLE_STATE,
};

export function describeLocalComputeStatus(status: string): LocalComputeViewState {
  return Object.hasOwn(STATUS_VIEW_STATES, status) ? STATUS_VIEW_STATES[status] : UNAVAILABLE_STATE;
}
