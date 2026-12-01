// @vitest-environment node
import { mayBufferProtocolUrl, parseDownloadOpen } from './download-open-url';
import Database from 'better-sqlite3';
import { LOCAL_DOWNLOAD_OPEN_PENDING } from './download-open-settings';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANALYTICS_CONSENT_VERSION } from '@waypoint/analytics-policy';

const runtime = vi.hoisted(() => ({
  profile: '',
  isPackaged: false,
  community: false,
  actor: 'user',
  suppressed: false,
}));
vi.mock('electron', () => ({
  app: {
    getPath: () => runtime.profile,
    get isPackaged() {
      return runtime.isPackaged;
    },
  },
}));
vi.mock('./distribution', () => ({ isCommunityBuild: () => runtime.community }));
vi.mock('./telemetry-actor-context', () => ({
  resolveTelemetryActorContext: () => ({
    telemetryActor: runtime.actor,
    telemetrySuppressed: runtime.suppressed,
  }),
}));
import { recordTelemetryConsentState, resetTelemetryConsentForTests } from './telemetry-consent';
import { createDownloadOpenDelivery, downloadOpenEndpoint } from './download-open';

let db: Database.Database;
vi.mock('./ipc/database', () => ({ getDb: () => db }));
const code = randomUUID();
const link = 'dnaforge://download-open?code=' + code;
const grant = (basis = 'explicit', consent = 'true', version: string = ANALYTICS_CONSENT_VERSION) =>
  recordTelemetryConsentState({ basis, consent, version });
const send = vi.fn<typeof fetch>();
let delivery: ReturnType<typeof createDownloadOpenDelivery>;
beforeEach(() => {
  db = new Database(':memory:');
  db.exec('CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT, updated_at INTEGER)');
  vi.useFakeTimers();
  runtime.profile = mkdtempSync(join(tmpdir(), 'download-open-'));
  Object.assign(runtime, { community: false, isPackaged: false, actor: 'user', suppressed: false });
  vi.stubEnv('DIAGNOSTICS_URL', 'http://127.0.0.1:12345');
  vi.stubGlobal('fetch', send.mockReset().mockResolvedValue(new Response(null, { status: 204 })));
  delivery = createDownloadOpenDelivery('darwin', 'arm64');
});
afterEach(() => {
  delivery.stop();
  db.close();
  resetTelemetryConsentForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  rmSync(runtime.profile, { recursive: true, force: true });
});
describe('Mac download open', () => {
  it('bounds cold-start handoffs without dropping other protocol routes', () => {
    const many = Array.from({ length: 20 }, () => 'dnaforge://download-open?code=' + randomUUID());
    expect(mayBufferProtocolUrl(many, link)).toBe(false);
    expect(mayBufferProtocolUrl([link], link)).toBe(false);
    expect(mayBufferProtocolUrl([], link + 'x'.repeat(10000))).toBe(false);
    expect(mayBufferProtocolUrl(many, 'dnaforge://auth-callback?code=abc')).toBe(true);
    expect(mayBufferProtocolUrl([], link)).toBe(true);
  });
  it('recognizes only the exact bounded wire format', () => {
    expect(parseDownloadOpen(link)).toBe(code);
    for (const url of [
      link + '\n',
      link + '#',
      link + '&code=' + code,
      link + '&email=x',
      link.replace('open?', 'open/?'),
      link.replace('download-open', 'user@download-open'),
      link.replace('dnaforge:', 'dnaforge-beta:'),
      link.toUpperCase(),
      link.replace(code, code.slice(0, 14) + '1' + code.slice(15)),
      link + 'x'.repeat(10000),
    ]) {
      expect(parseDownloadOpen(url)).toBeNull();
    }
  });
  it('requires an existing current explicit choice, including in opt-out regions', async () => {
    vi.stubEnv('DNAFORGE_ANALYTICS_CONSENT_REGIME', 'opt_out');
    delivery.start();
    delivery.open(link);
    grant('default');
    delivery.open(link);
    grant('explicit', 'true', '1');
    delivery.open(link);
    grant('explicit', 'false');
    delivery.open(link);
    grant();
    await vi.advanceTimersByTimeAsync(1);
    expect(send).not.toHaveBeenCalled();
    expect(() => readFileSync(join(runtime.profile, 'install-id'))).toThrow();
  });
  it.each(['arm64', 'x64'] as const)(
    'sends just the two UUIDs on %s and reuses the installation',
    async (arch) => {
      delivery = createDownloadOpenDelivery('darwin', arch);
      grant();
      delivery.start();
      delivery.open(link);
      delivery.open(link);
      await vi.advanceTimersByTimeAsync(1);
      const install_id = readFileSync(join(runtime.profile, 'install-id'), 'utf8').trim();
      expect(send).toHaveBeenCalledTimes(1);
      expect(send).toHaveBeenCalledWith(
        'http://127.0.0.1:12345/api/diagnostics/download-open',
        expect.objectContaining({
          method: 'POST',
          credentials: 'omit',
          redirect: 'manual',
          body: JSON.stringify({ download_id: code, install_id }),
        })
      );
      delivery.open(link);
      await vi.advanceTimersByTimeAsync(1);
      expect(send.mock.calls[1]?.[1]?.body).toBe(send.mock.calls[0]?.[1]?.body);
    }
  );
  it('retries offline across process lifetimes, with the original pair', async () => {
    send.mockRejectedValueOnce(new Error('offline'));
    grant();
    delivery.start();
    delivery.open(link);
    await vi.advanceTimersByTimeAsync(1);
    delivery.stop();
    delivery = createDownloadOpenDelivery('darwin', 'arm64');
    delivery.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]?.[1]?.body).toBe(send.mock.calls[1]?.[1]?.body);
  });
  it.each(['revoked', 'expired', 'lost identity', 'rejected'])(
    'drops a pending receipt when %s',
    async (reason) => {
      send.mockResolvedValueOnce(new Response(null, { status: reason === 'rejected' ? 410 : 503 }));
      grant();
      delivery.start();
      delivery.open(link);
      await vi.advanceTimersByTimeAsync(1);
      delivery.stop();
      if (reason === 'revoked') grant('explicit', 'false');
      if (reason === 'expired') vi.setSystemTime(Date.now() + 7 * 86400_000);
      if (reason === 'lost identity') rmSync(join(runtime.profile, 'install-id'));
      delivery = createDownloadOpenDelivery('darwin', 'arm64');
      delivery.start();
      grant();
      await vi.advanceTimersByTimeAsync(61_000);
      expect(send).toHaveBeenCalledTimes(1);
    }
  );
  it('bounds pending opens, coalesces duplicates and aborts an in-flight POST on revocation', async () => {
    let finish!: (value: Response) => void;
    send.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        })
    );
    const install = randomUUID();
    writeFileSync(join(runtime.profile, 'install-id'), install);
    const pending = Array.from({ length: 19 }, () => ({
      download_id: randomUUID(),
      install_id: install,
      created: Date.now(),
      next: Date.now(),
      attempts: 1,
    }));
    db.prepare('INSERT INTO settings VALUES (?,?,?)').run(
      LOCAL_DOWNLOAD_OPEN_PENDING,
      JSON.stringify(pending),
      Date.now()
    );
    grant();
    delivery.start();
    delivery.open(link);
    delivery.open(link);
    delivery.open('dnaforge://download-open?code=' + randomUUID());
    await vi.advanceTimersByTimeAsync(1);
    const row = db.prepare('SELECT value FROM settings').get() as { value: string };
    expect(JSON.parse(row.value).map((item: { download_id: string }) => item.download_id)).toEqual([
      ...pending.map((item) => item.download_id),
      code,
    ]);
    expect(send).toHaveBeenCalledTimes(1);
    const signal = send.mock.calls[0]?.[1]?.signal;
    grant('explicit', 'false');
    expect(signal?.aborted).toBe(true);
    grant();
    finish(new Response(null, { status: 503 }));
    await vi.advanceTimersByTimeAsync(61_000);
    expect(db.prepare('SELECT count(*) FROM settings').pluck().get()).toBe(0);
    expect(send).toHaveBeenCalledTimes(1);
  });
  it('pins packaged delivery and excludes community, non-Mac and synthetic traffic', () => {
    runtime.isPackaged = true;
    expect(downloadOpenEndpoint('darwin', 'arm64')).toBeNull();
    vi.stubEnv('DIAGNOSTICS_URL', '');
    vi.stubEnv('CI', '');
    vi.stubEnv('WAYPOINT_TEST', '');
    vi.stubEnv('DNAFORGE_TELEMETRY_CANARY_ID', code);
    expect(downloadOpenEndpoint('darwin', 'arm64')).toBeNull();
    vi.stubEnv('DNAFORGE_TELEMETRY_CANARY_ID', '');
    expect(downloadOpenEndpoint('darwin', 'arm64')).toBe(
      'https://www.dnaforge.com/api/diagnostics/download-open'
    );
    expect(downloadOpenEndpoint('win32', 'x64')).toBeNull();
    expect(downloadOpenEndpoint('darwin', 'ia32')).toBeNull();
    runtime.actor = 'ci';
    expect(downloadOpenEndpoint('darwin', 'arm64')).toBeNull();
    runtime.actor = 'user';
    runtime.suppressed = true;
    expect(downloadOpenEndpoint('darwin', 'arm64')).toBeNull();
    runtime.suppressed = false;
    runtime.community = true;
    expect(downloadOpenEndpoint('darwin', 'arm64')).toBeNull();
    runtime.community = false;
    runtime.isPackaged = false;
    vi.stubEnv('DIAGNOSTICS_URL', 'https://example.org');
    expect(downloadOpenEndpoint('darwin', 'arm64')).toBeNull();
  });
  it.each(['invalid', code.slice(0, 14) + '5' + code.slice(15)])(
    'leaves an unusable persisted identity alone (%s)',
    async (legacy) => {
      const path = join(runtime.profile, 'install-id');
      writeFileSync(path, legacy);
      grant();
      delivery.start();
      delivery.open(link);
      await vi.advanceTimersByTimeAsync(1);
      expect(send).not.toHaveBeenCalled();
      expect(readFileSync(path, 'utf8')).toBe(legacy);
    }
  );
});
