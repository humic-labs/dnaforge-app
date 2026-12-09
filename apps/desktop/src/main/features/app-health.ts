import type { MainFeature, MainFeatureContext } from './main-feature';

let telemetryInstalled = false;
let installTelemetry: ((context: MainFeatureContext) => void) | null = null;

async function prepareAppHealth(): Promise<void> {
  const [{ app }, analytics, health, shell, recovery, sentry] = await Promise.all([
    import('electron'),
    import('../analytics'),
    import('../app-health-telemetry'),
    import('../ipc/shell-readiness'),
    import('../renderer-recovery'),
    import('../sentry'),
  ]);
  const startupClock = health.createStartupClock();
  startupClock.appReady();
  app.once('browser-window-created', () => startupClock.windowCreated());
  shell.onShellReady(() => startupClock.shellReady());
  analytics.onAnalyticsIdentity(sentry.setSentryAnalyticsIdentity);
  recovery.onRendererHang(analytics.trackAppHang);
  installTelemetry = (context) =>
    health.installAppHealthTelemetry(
      () => {
        const window = context.getMainWindow();
        return window && !window.isDestroyed() ? window.webContents : undefined;
      },
      () => context.isQuitting?.() ?? false
    );
}

export const appHealthFeature: MainFeature = {
  id: 'app-health',
  prepare: prepareAppHealth,
  onMainWindow: (_window, context) => {
    if (telemetryInstalled || !installTelemetry) return;
    telemetryInstalled = true;
    installTelemetry(context);
  },
};
