import { expect } from '@playwright/test';
import { ELECTRON_E2E_API_PORT } from './e2e-api-port';

function explicitUrlPolling() {
  return { timeout: 45_000, intervals: [250, 500, 1_000] };
}

function healthUrl(apiUrl = `http://127.0.0.1:${ELECTRON_E2E_API_PORT}`): string {
  return `${apiUrl.replace(/\/+$/, '')}/health`;
}

export async function waitForSidecar(apiUrl?: string): Promise<void> {
  const url = healthUrl(apiUrl);
  const options =
    apiUrl === undefined
      ? { timeout: 60_000, message: `sidecar /health never came up at ${url}` }
      : explicitUrlPolling();
  await expect
    .poll(
      () =>
        fetch(url)
          .then((response) => response.ok)
          .catch(() => false),
      options
    )
    .toBe(true);
}

export async function waitForSidecarHttpStatus(
  apiUrl: string,
  {
    timeout,
    intervals,
    requestTimeout,
  }: { timeout: number; intervals: number[]; requestTimeout?: number } = explicitUrlPolling()
): Promise<void> {
  const url = healthUrl(apiUrl);
  await expect
    .poll(
      async () => {
        try {
          const response = await fetch(url, {
            signal: requestTimeout ? AbortSignal.timeout(requestTimeout) : undefined,
          });
          return response.ok ? 'ok' : `http-${response.status}`;
        } catch (error) {
          return error instanceof Error ? error.message : String(error);
        }
      },
      { timeout, intervals }
    )
    .toBe('ok');
}
