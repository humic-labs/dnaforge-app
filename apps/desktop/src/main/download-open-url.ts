const PREFIX = 'dnaforge://download-open?code=';
export const MAX_PENDING_DOWNLOAD_OPENS = 20;
export function isDownloadOpenId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length === 36 &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value)
  );
}

export function parseDownloadOpen(url: string): string | null {
  if (url.length !== PREFIX.length + 36 || !url.startsWith(PREFIX)) return null;
  const code = url.slice(PREFIX.length);
  return isDownloadOpenId(code) ? code : null;
}

// Both native startup buffers can receive repeats before the protocol router is ready.
export function mayBufferProtocolUrl(queue: readonly string[], url: string): boolean {
  if (!/^dnaforge:\/\/download-open(?:[/?#:@]|$)/i.test(url)) return true;
  return (
    parseDownloadOpen(url) !== null &&
    !queue.includes(url) &&
    queue.filter((item) => item.startsWith(PREFIX)).length < MAX_PENDING_DOWNLOAD_OPENS
  );
}
