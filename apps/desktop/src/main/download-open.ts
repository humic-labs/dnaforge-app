import { app } from 'electron';
import { getDb } from './ipc/database';
import { DOWNLOAD_OPEN_PENDING, LOCAL_DOWNLOAD_OPEN_PENDING } from './download-open-settings';
import { isCommunityBuild } from './distribution';
import { getDurableInstallId, readPersistedInstallId } from './ipc/feedback';
import { resolveTelemetryActorContext } from './telemetry-actor-context';
import { hasExplicitTelemetryConsent, onTelemetryConsentChange } from './telemetry-consent';
import {
  isDownloadOpenId,
  MAX_PENDING_DOWNLOAD_OPENS,
  parseDownloadOpen,
} from './download-open-url';

const DOWNLOAD_OPEN_PATH = '/api/diagnostics/download-open';
const MAX_AGE = 7 * 24 * 60 * 60_000;
const MAX_ATTEMPTS = 20;

export function downloadOpenEndpoint(platform: NodeJS.Platform, arch: string): string | null {
  if (platform !== 'darwin' || !['arm64', 'x64'].includes(arch) || isCommunityBuild()) return null;
  if (app.isPackaged) {
    // This two-field receipt cannot carry an internal actor assertion or canary label.
    // Never substitute production egress for an explicitly configured test receiver.
    if (
      process.env.DIAGNOSTICS_URL ||
      process.env.DNAFORGE_TELEMETRY_CANARY_ID ||
      process.env.WAYPOINT_TEST === '1' ||
      /^(1|true)$/i.test(process.env.CI ?? '')
    )
      return null;
    const actor = resolveTelemetryActorContext();
    return actor.telemetryActor === 'user' && !actor.telemetrySuppressed
      ? 'https://www.dnaforge.com' + DOWNLOAD_OPEN_PATH
      : null;
  }
  // Source launches can exercise this route only with an explicit local receiver.
  const local = process.env.DIAGNOSTICS_URL;
  if (!local || !/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(local) || !URL.canParse(local)) return null;
  return local + DOWNLOAD_OPEN_PATH;
}

interface PendingOpen {
  download_id: string;
  install_id: string;
  created: number;
  next: number;
  attempts: number;
}

function validPending(value: unknown): value is PendingOpen {
  if (!value || typeof value !== 'object') return false;
  const v = value as Partial<PendingOpen>;
  return (
    isDownloadOpenId(v.download_id) &&
    isDownloadOpenId(v.install_id) &&
    typeof v.created === 'number' &&
    Number.isSafeInteger(v.created) &&
    v.created <= Date.now() &&
    Date.now() - v.created < MAX_AGE &&
    typeof v.next === 'number' &&
    Number.isSafeInteger(v.next) &&
    typeof v.attempts === 'number' &&
    Number.isInteger(v.attempts) &&
    v.attempts >= 0 &&
    v.attempts < MAX_ATTEMPTS
  );
}

// Owned by the primary Electron process after its profile and consent have loaded.
export function createDownloadOpenDelivery(platform: NodeJS.Platform, arch: string) {
  let pending: PendingOpen[] = [];
  let key = '';
  let unsubscribe: (() => void) | undefined;
  let timer: NodeJS.Timeout | undefined;
  let active: AbortController | undefined;

  function save(): boolean {
    try {
      if (!pending.length) getDb().prepare('DELETE FROM settings WHERE key = ?').run(key);
      else
        getDb()
          .prepare('INSERT OR REPLACE INTO settings (key,value,updated_at) VALUES (?,?,?)')
          .run(key, JSON.stringify(pending), Date.now());
      return true;
    } catch {
      return false;
    }
  }

  function clear() {
    clearTimeout(timer);
    active?.abort();
    pending = [];
    save();
  }

  function schedule() {
    clearTimeout(timer);
    if (!unsubscribe || active || !pending.length) return;
    const next = Math.min(...pending.map((item) => Math.min(item.next, item.created + MAX_AGE)));
    timer = setTimeout(() => void flush(), Math.max(0, next - Date.now())).unref();
  }

  async function flush() {
    if (active) return;
    const endpoint = downloadOpenEndpoint(platform, arch);
    if (!endpoint || !hasExplicitTelemetryConsent()) {
      clear();
      return;
    }
    const identity = readPersistedInstallId(app.getPath('userData'));
    pending = pending.filter((item) => validPending(item) && item.install_id === identity);
    const item = pending.find((item) => item.next <= Date.now());
    if (!item) {
      save();
      schedule();
      return;
    }
    item.attempts++;
    item.next = Date.now() + Math.min(12 * 60 * 60_000, 30_000 * 2 ** (item.attempts - 1));
    // Claim durably before POST. A process exit can only replay the same pair.
    if (!save()) {
      schedule();
      return;
    }
    const request = new AbortController();
    active = request;
    const timeout = setTimeout(() => request.abort(), 10_000).unref();
    try {
      const response = await fetch(endpoint, {
        method: 'POST',
        credentials: 'omit',
        redirect: 'manual',
        signal: request.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ download_id: item.download_id, install_id: item.install_id }),
      });
      if (response.status !== 429 && response.status < 500) {
        pending = pending.filter((entry) => entry !== item);
        save();
      }
    } catch {
      // A lost response can follow a successful POST. Keep the original claim.
    } finally {
      clearTimeout(timeout);
      active = undefined;
      schedule();
    }
  }

  return {
    start() {
      if (unsubscribe || platform !== 'darwin' || isCommunityBuild()) return;
      key = app.isPackaged ? DOWNLOAD_OPEN_PENDING : LOCAL_DOWNLOAD_OPEN_PENDING;
      unsubscribe = onTelemetryConsentChange(() => {
        if (!hasExplicitTelemetryConsent()) clear();
      });
      if (!hasExplicitTelemetryConsent() || !downloadOpenEndpoint(platform, arch)) {
        clear();
        return;
      }
      try {
        const row = getDb()
          .prepare('SELECT value FROM settings WHERE key = ? AND length(value) <= 8192')
          .get(key) as { value: string } | undefined;
        if (row) {
          const items: unknown = JSON.parse(row.value);
          if (Array.isArray(items))
            pending = items.slice(0, MAX_PENDING_DOWNLOAD_OPENS).filter(validPending);
        }
      } catch {
        pending = [];
      }
      save();
      schedule();
    },
    open(url: string) {
      const id = parseDownloadOpen(url);
      if (
        !id ||
        !unsubscribe ||
        !hasExplicitTelemetryConsent() ||
        !downloadOpenEndpoint(platform, arch)
      )
        return;
      if (
        pending.length >= MAX_PENDING_DOWNLOAD_OPENS ||
        pending.some((item) => item.download_id === id)
      )
        return;
      const profile = app.getPath('userData');
      const install = getDurableInstallId(profile);
      if (!isDownloadOpenId(install)) return;
      const now = Date.now();
      pending.push({ download_id: id, install_id: install, created: now, next: now, attempts: 0 });
      if (!save()) pending.pop();
      schedule();
    },
    stop() {
      unsubscribe?.();
      unsubscribe = undefined;
      clearTimeout(timer);
      active?.abort();
    },
  };
}
