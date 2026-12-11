import { useSyncExternalStore } from 'react';
import {
  isApiError,
  toolboxHealthCheckToolboxHealthCapIdPost,
  toolboxRetryToolboxRetryCapIdPost,
  toolboxStatusToolboxStatusGet,
} from '@waypoint/api-client';
import { serviceManager } from '../services/service-manager';
import { rendererSidecarRequestAuthorityState } from '../services/sidecar-session';
import type { ToolboxCapability } from '../shared/toolbox-status';

interface ToolboxData {
  capabilities: ToolboxCapability[];
}

type LoadState = 'loading' | 'loaded' | 'error' | 'unavailable';

export type ToolboxBadge = 'downloading' | 'error' | null;

interface ToolboxSnapshot {
  data: ToolboxData | null;
  loadState: LoadState;
}

let snapshot: ToolboxSnapshot = { data: null, loadState: 'loading' };
let pending: object | null = null;
let devOverrideActive = false;
const sharedListeners: Set<() => void> = new Set();
let pollTimer: ReturnType<typeof setInterval> | null = null;
const ERROR_RETRY_MS = 1_000;
const DOWNLOADING_POLL_MS = 5_000;
const READY_POLL_MS = 30_000;

function publish(loadState: LoadState, data = snapshot.data) {
  snapshot = { data, loadState };
  updatePollRate();
  sharedListeners.forEach((notify) => notify());
}

async function fetchToolboxStatus() {
  if (!sharedListeners.size || devOverrideActive) return;
  const request = {};
  pending = request;
  const authority = await rendererSidecarRequestAuthorityState();
  if (request !== pending) return;
  if (authority !== 'ready') {
    pending = null;
    publish(authority === 'unavailable' ? 'unavailable' : 'loading');
    return;
  }
  try {
    const response = await toolboxStatusToolboxStatusGet(serviceManager.client().options());
    if (request === pending) publish('loaded', response.data as ToolboxData);
  } catch (error) {
    if (request === pending)
      publish(isApiError(error) && error.status === 401 ? 'unavailable' : 'error');
  } finally {
    if (request === pending) pending = null;
  }
}

function stopPolling() {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
}

let currentRate = READY_POLL_MS;
function updatePollRate() {
  if (!sharedListeners.size || devOverrideActive || snapshot.loadState === 'unavailable') {
    stopPolling();
    currentRate = READY_POLL_MS;
    return;
  }
  const isDownloading =
    snapshot.data?.capabilities.some((c) => c.status === 'downloading') ?? false;
  const targetRate =
    snapshot.loadState === 'error' || snapshot.loadState === 'loading'
      ? ERROR_RETRY_MS
      : isDownloading
        ? DOWNLOADING_POLL_MS
        : READY_POLL_MS;
  if (targetRate !== currentRate || !pollTimer) {
    stopPolling();
    currentRate = targetRate;
    pollTimer = setInterval(() => {
      if (!pending) void fetchToolboxStatus();
    }, currentRate);
  }
}

function subscribe(notify: () => void) {
  sharedListeners.add(notify);
  if (sharedListeners.size === 1) {
    void fetchToolboxStatus();
    updatePollRate();
  }
  return () => {
    sharedListeners.delete(notify);
    if (!sharedListeners.size) {
      pending = null;
      stopPolling();
    }
  };
}

async function postToolboxAction(action: (options: RequestInit) => Promise<unknown>) {
  const authority = await rendererSidecarRequestAuthorityState();
  if (authority !== 'ready') {
    if (sharedListeners.size && !devOverrideActive) {
      pending = null;
      publish(authority === 'unavailable' ? 'unavailable' : 'loading');
    }
    return;
  }
  try {
    await action(serviceManager.client().options());
  } catch {}
  void fetchToolboxStatus();
}

const retry = (id: string) =>
  postToolboxAction((options) => toolboxRetryToolboxRetryCapIdPost(id, options));
const healthCheck = (id: string) =>
  postToolboxAction((options) => toolboxHealthCheckToolboxHealthCapIdPost(id, options));

export function useToolboxStatus() {
  const state = useSyncExternalStore(subscribe, () => snapshot);
  return { ...state, refetch: fetchToolboxStatus, retry, healthCheck };
}

function computeBadge(data: ToolboxData | null): ToolboxBadge {
  const caps = data?.capabilities ?? [];
  if (caps.some((c) => c.status === 'downloading')) return 'downloading';
  if (caps.some((c) => c.status === 'error')) return 'error';
  return null;
}

export function useToolboxBadge(): ToolboxBadge {
  return useSyncExternalStore(subscribe, () => computeBadge(snapshot.data));
}

export function _resetToolboxState() {
  pending = null;
  devOverrideActive = false;
  publish('loading', null);
}

export function _setDevOverride(data: ToolboxData): void {
  pending = null;
  devOverrideActive = true;
  publish('loaded', data);
}

export function _clearDevOverride(): void {
  pending = null;
  devOverrideActive = false;
  publish('loading', null);
  void fetchToolboxStatus();
}

export function _getDevOverrideState() {
  return { ...snapshot, isOverridden: devOverrideActive };
}
