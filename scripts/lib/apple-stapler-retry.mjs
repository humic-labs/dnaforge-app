export const STAPLER_NETWORK_FAILURE =
  /NSURLErrorDomain Code=-10(01|05|09)\b|network connection was lost|request timed out/i;

const blockingSleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

export function retryStaplerNetworkFailure(call, { attempts = 6, delayMs = 30_000, sleep = blockingSleep, label = 'stapler' } = {}) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return call();
    } catch (error) {
      if (attempt >= attempts || !STAPLER_NETWORK_FAILURE.test(String(error?.message))) throw error;
      console.error(`[${label}] stapler lost its connection to Apple (attempt ${attempt}/${attempts}); retrying in ${(delayMs * attempt) / 1000}s`);
      sleep(delayMs * attempt);
    }
  }
}
