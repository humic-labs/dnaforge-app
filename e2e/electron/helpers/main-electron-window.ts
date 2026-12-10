type WindowPage = { url(): string; isClosed(): boolean };

const AUXILIARY_WINDOW_PARAMETERS = ['terminal-window'];

function documentUrl(value: string): string | null {
  try {
    const url = new URL(value);
    if (url.protocol !== 'file:') return null;
    if (AUXILIARY_WINDOW_PARAMETERS.some((name) => url.searchParams.has(name))) return null;
    url.search = '';
    url.hash = '';
    return url.href;
  } catch {
    return null;
  }
}

export function selectMainElectronWindow<T extends WindowPage>(
  pages: readonly T[],
  expectedRendererUrl: string
): T | null {
  const expected = documentUrl(expectedRendererUrl);
  if (!expected) throw new Error('Electron main renderer must have an exact file URL.');
  const matches = pages.filter((page) => !page.isClosed() && documentUrl(page.url()) === expected);
  if (matches.length > 1) {
    throw new Error(`Multiple Electron targets own the expected renderer: ${expected}`);
  }
  return matches[0] ?? null;
}

export function describeElectronWindowTargets(pages: readonly WindowPage[]): string {
  return JSON.stringify(pages.map((page) => ({ url: page.url(), closed: page.isClosed() })));
}
