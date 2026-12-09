const desktopProtocols = new Set(['dnaforge:', 'dnaforge-beta:', 'dnaforge-dev:']);

export function parseDesktopLink(url: string, host: string): URL | null {
  try {
    const parsed = new URL(url);
    return desktopProtocols.has(parsed.protocol.toLowerCase()) &&
      parsed.hostname.toLowerCase() === host
      ? parsed
      : null;
  } catch {
    return null;
  }
}

export class PendingDesktopLink {
  private value: string | null = null;

  constructor(private readonly matches: (url: string) => boolean) {}

  replace(url: string): boolean {
    if (!this.matches(url)) return false;
    this.value = url;
    return true;
  }

  take(): string | null {
    const value = this.value;
    this.value = null;
    return value;
  }

  peek(): string | null {
    return this.value;
  }
}
