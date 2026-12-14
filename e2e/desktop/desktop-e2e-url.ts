const DESKTOP_URL_ENV = 'PLAYWRIGHT_DESKTOP_URL';

export function desktopE2EUrl(rawUrl: string | undefined = process.env[DESKTOP_URL_ENV]): string {
  if (!rawUrl) {
    throw new Error(
      `${DESKTOP_URL_ENV} environment variable is required. ` +
        'Worktrees use dynamically assigned ports. ' +
        'Example: PLAYWRIGHT_DESKTOP_URL=http://localhost:3108 npx playwright test'
    );
  }

  const url = new URL(rawUrl);
  url.searchParams.set('e2e', 'true');
  return url.toString();
}
