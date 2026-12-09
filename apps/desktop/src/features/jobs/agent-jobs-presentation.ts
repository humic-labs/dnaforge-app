import {
  projectNativeJobsSnapshot,
  type NativeJobCounts,
  type NativeJobsSource,
} from './native-jobs-presentation';
import type { AgentJobSummary } from '@waypoint/api-client/models';
import type {
  JobsSidebarExecutionState,
  JobsSidebarJob,
  JobsSidebarObservation,
  JobsSidebarSnapshot,
} from './presentation';

export type AgentJobState = AgentJobSummary['state'];

export interface AgentJobRecord extends Readonly<
  Omit<Required<AgentJobSummary>, 'agent_identity'>
> {
  readonly agent_identity: Readonly<Required<AgentJobSummary['agent_identity']>>;
}

export interface AgentJobsPresentationSource
  extends NativeJobsSource<AgentJobRecord>, NativeJobCounts {}

export interface AgentJobsPresentationOptions {
  readonly nowMs: number;
}

function executionState(state: AgentJobState): JobsSidebarExecutionState {
  return state === 'canceled' ? 'cancelled' : state;
}

function timestamp(value: string | null, fallback: number): number | undefined {
  if (value === null) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function jobFor(
  source: AgentJobsPresentationSource,
  job: AgentJobRecord,
  options: AgentJobsPresentationOptions,
  observation: JobsSidebarObservation
): JobsSidebarJob {
  const active = job.state === 'queued' || job.state === 'running';
  const canStop = active && job.can_cancel && source.error === null;
  const completedAtMs = timestamp(job.completed_at, options.nowMs);
  return {
    id: `agent-action:${job.id}`,
    owner: { kind: 'agent-action', nativeId: job.id },
    title: job.tool_name,
    target: job.pool,
    targetIdentity: job.id,
    state: executionState(job.state),
    observation,
    result: { availability: 'none' },
    review: { state: 'not-required' },
    executionContext: {
      mode: 'managed',
      ownerLabel: 'Agent job',
      ownerInstanceId: job.agent_identity.id,
      locationLabel: 'Local sidecar',
      lifetimeLabel: 'Durable admission; owner loss is reported as interrupted',
    },
    actorLabel: job.agent_identity.label?.trim() || job.agent_identity.id,
    actorActionLabel: 'Started by',
    actorChannelLabel: job.agent_identity.kind?.trim() || 'Agent',
    createdAtMs: timestamp(job.requested_at, options.nowMs) ?? options.nowMs,
    ...(job.state !== 'queued'
      ? { startedAtMs: timestamp(job.requested_at, options.nowMs) ?? options.nowMs }
      : {}),
    ...(completedAtMs !== undefined ? { finishedAtMs: completedAtMs } : {}),
    canStop,
    canOpenResult: false,
    canReleaseResult: false,
    canLoadActions: false,
    ...(active && !canStop
      ? {
          stopUnavailableReason: source.error
            ? 'The agent job owner is not currently observable.'
            : job.cancelable
              ? 'The agent job no longer has a live cancellation owner.'
              : 'This agent job does not support cancellation.',
        }
      : {}),
    toolVersion: job.duration,
    inputSummary: `Agent action ${job.id}`,
    ...(job.error_code ? { error: job.error_code } : {}),
  };
}

export function projectAgentJobsSnapshot(
  source: AgentJobsPresentationSource,
  options: AgentJobsPresentationOptions
): JobsSidebarSnapshot {
  return projectNativeJobsSnapshot(
    source,
    options.nowMs,
    source,
    source.collectionStale ? 'The agent job collection needs a fresh native read.' : undefined,
    'Agent job history has not been loaded yet.',
    (job, observation) => jobFor(source, job, options, observation)
  );
}
