import { describe, expect, it } from 'vitest';
import { describeLocalComputeStatus, type LocalComputeViewState } from './sidecar-status-view';

describe('describeLocalComputeStatus', () => {
  it.each<[string, LocalComputeViewState]>([
    ['ready', { phase: 'ready', label: 'Running', canRestart: true, busy: false }],
    ['starting', { phase: 'starting', label: 'Starting…', canRestart: false, busy: true }],
    ['restarting', { phase: 'restarting', label: 'Restarting…', canRestart: false, busy: true }],
    ['error', { phase: 'offline', label: 'Offline', canRestart: true, busy: false }],
    ['timeout', { phase: 'offline', label: 'Offline', canRestart: true, busy: false }],
    ['stopped', { phase: 'stopped', label: 'Stopped', canRestart: false, busy: false }],
    ['', { phase: 'unavailable', label: 'Unavailable', canRestart: false, busy: false }],
    ['unavailable', { phase: 'unavailable', label: 'Unavailable', canRestart: false, busy: false }],
    ['unknown', { phase: 'unavailable', label: 'Unavailable', canRestart: false, busy: false }],
    ['toString', { phase: 'unavailable', label: 'Unavailable', canRestart: false, busy: false }],
  ])('maps %j to %o', (status, expected) => {
    expect(describeLocalComputeStatus(status)).toEqual(expected);
  });
});
