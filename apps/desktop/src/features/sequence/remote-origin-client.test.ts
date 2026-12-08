import { beforeEach, describe, expect, it, vi } from 'vitest';

const sidecarFetchMock = vi.hoisted(() => vi.fn());

vi.mock('../../services/sidecar-session', () => ({
  resolveSidecarBaseUrl: vi.fn().mockResolvedValue('http://127.0.0.1:8099'),
  sidecarFetch: sidecarFetchMock,
}));

import {
  BbiOriginError,
  canonicalOriginFromUri,
  extractOriginErrorMeta,
  fetchRemoteOriginDiagnostics,
  fetchRemoteOriginHealth,
  isOriginAdjudicatedBackoff,
  notifyRemoteOriginLifecycle,
  parseRetryAfterHeaderMs,
  parseSidecarOriginErrorDetail,
  resetRemoteOrigin,
} from './remote-origin-client';

describe('remote-origin-client', () => {
  beforeEach(() => {
    sidecarFetchMock.mockReset();
  });

  it('normalizes canonical HTTP origins with explicit port matching the sidecar and ignores non-HTTP schemes', () => {
    expect(canonicalOriginFromUri('https://HGDownload.soe.ucsc.edu/goldenPath/hg38/x.bw')).toBe(
      'https://hgdownload.soe.ucsc.edu:443'
    );
    expect(canonicalOriginFromUri('https://HGDownload.soe.ucsc.edu:443/goldenPath/hg38/x.bw')).toBe(
      'https://hgdownload.soe.ucsc.edu:443'
    );
    expect(canonicalOriginFromUri('http://127.0.0.1:9000/track.bw')).toBe('http://127.0.0.1:9000');
    expect(canonicalOriginFromUri('file:///tmp/signal.bw')).toBeNull();
    expect(canonicalOriginFromUri('ucsc://hg38/adipose')).toBeNull();
    expect(canonicalOriginFromUri(undefined)).toBeNull();
  });

  it('parses Retry-After headers and structured sidecar origin error payloads', () => {
    expect(parseRetryAfterHeaderMs('4.5')).toBe(4500);
    expect(parseRetryAfterHeaderMs('0')).toBe(0);
    expect(parseRetryAfterHeaderMs('invalid')).toBeUndefined();

    const meta = parseSidecarOriginErrorDetail(
      {
        message: 'Host circuit open',
        origin: 'https://hgdownload.soe.ucsc.edu:443',
        origin_phase: 'unreachable',
        failure_class: 'transient_network',
        retry_after_s: 3.5,
        retryable: true,
      },
      { statusCode: 503 }
    );
    expect(meta).toEqual({
      message: 'Host circuit open',
      origin: 'https://hgdownload.soe.ucsc.edu:443',
      originPhase: 'unreachable',
      failureClass: 'transient_network',
      retryAfterMs: 3500,
      retryable: true,
      statusCode: 503,
    });
    expect(isOriginAdjudicatedBackoff(meta)).toBe(true);

    const err = new BbiOriginError('Host circuit open', meta!);
    expect(extractOriginErrorMeta(err)).toMatchObject({
      origin: 'https://hgdownload.soe.ucsc.edu:443',
      originPhase: 'unreachable',
      retryAfterMs: 3500,
    });
  });

  it('calls sidecar origin health, reset, and lifecycle endpoints', async () => {
    sidecarFetchMock
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            origins: [
              {
                origin: 'https://hgdownload.soe.ucsc.edu:443',
                origin_class: 'academic',
                phase: 'online',
                protocol: 'h2',
                concurrency_limit: 2,
                active_requests: 0,
                queued_requests: 0,
                retry_after_s: 0,
                last_failure_class: null,
                ewma_rtt_ms: 42.5,
              },
            ],
            replicas: {
              failovers: 2,
              verified_mirrors: 1,
              rejected_mirrors: 0,
              primary_recoveries: 1,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            origins: [
              {
                origin: 'https://hgdownload.soe.ucsc.edu:443',
                origin_class: 'academic',
                phase: 'online',
                concurrency_limit: 2,
                active_requests: 0,
                queued_requests: 0,
                retry_after_s: 0,
                last_failure_class: null,
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ origins: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ origins: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      );

    const diagnostics = await fetchRemoteOriginDiagnostics('https://hgdownload.soe.ucsc.edu:443');
    expect(diagnostics.origins).toHaveLength(1);
    expect(diagnostics.origins[0]?.protocol).toBe('h2');
    expect(diagnostics.origins[0]?.ewmaRttMs).toBe(42.5);
    expect(diagnostics.replicas).toEqual({
      failovers: 2,
      verifiedMirrors: 1,
      rejectedMirrors: 0,
      primaryRecoveries: 1,
    });

    const health = await fetchRemoteOriginHealth();
    expect(health).toHaveLength(1);
    expect(health[0]?.origin).toBe('https://hgdownload.soe.ucsc.edu:443');
    expect(health[0]?.originClass).toBe('academic');

    await resetRemoteOrigin('https://hgdownload.soe.ucsc.edu:443');
    expect(sidecarFetchMock).toHaveBeenNthCalledWith(
      3,
      'http://127.0.0.1:8099/external/origins/reset',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ origin: 'https://hgdownload.soe.ucsc.edu:443' }),
      }),
      expect.any(Function)
    );

    await notifyRemoteOriginLifecycle('wake');
    expect(sidecarFetchMock).toHaveBeenNthCalledWith(
      4,
      'http://127.0.0.1:8099/external/origins/lifecycle',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ event: 'wake' }),
      }),
      expect.any(Function)
    );
  });
});
