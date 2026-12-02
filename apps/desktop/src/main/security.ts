export const SAFE_EXTERNAL_PROTOCOLS = new Set(['http:', 'https:', 'mailto:']);

export function isLocalUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    const h = parsed.hostname;
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      (h === 'localhost' || h === '127.0.0.1' || h === '[::1]') &&
      parsed.username === '' &&
      parsed.password === ''
    );
  } catch {
    return false;
  }
}

export function isTrustedRendererUrl(raw: string, trustedRendererUrl: string): boolean {
  try {
    const candidate = new URL(raw);
    const trusted = new URL(trustedRendererUrl);
    if (trusted.protocol === 'file:') {
      return (
        candidate.protocol === 'file:' &&
        candidate.host === trusted.host &&
        candidate.pathname === trusted.pathname
      );
    }
    return (
      candidate.origin === trusted.origin && candidate.username === '' && candidate.password === ''
    );
  } catch {
    return false;
  }
}

export function isSafeExternalProtocol(url: string): boolean {
  try {
    const parsed = new URL(url);
    return SAFE_EXTERNAL_PROTOCOLS.has(parsed.protocol);
  } catch {
    return false;
  }
}

export function buildRendererCspHeader(options: { readonly isDev: boolean }): string {
  const scriptSrc = options.isDev
    ? "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' http://127.0.0.1:* http://localhost:*"
    : "script-src 'self' 'wasm-unsafe-eval'";
  return [
    "default-src 'self'",
    scriptSrc,
    "worker-src 'self' blob:",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "connect-src 'self' http://127.0.0.1:* http://localhost:* ws://127.0.0.1:* ws://localhost:* https: blob: data: waypoint-annotation-scene://artifact",
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}
