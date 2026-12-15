import nativeCommandWorkflows from './native-command-workflows.json';

export type ElectronE2eSidecarOwnership = 'default' | 'electron';

export interface ElectronE2eSidecarRuntime {
  readonly apiPort: string;
  readonly externallyOwned: boolean;
  readonly isolatedFromExternal: boolean;
}

interface ElectronE2eSidecarRuntimeInputs {
  readonly env: NodeJS.ProcessEnv;
  readonly defaultPort: string;
  readonly ownership: ElectronE2eSidecarOwnership;
  readonly spec?: string;
}

function validPort(rawPort: string, source: string): number {
  if (!/^\d{1,5}$/u.test(rawPort)) {
    throw new Error(`Invalid Electron E2E sidecar port from ${source}: ${rawPort}`);
  }
  const port = Number(rawPort);
  if (port < 1024 || port > 65_535) {
    throw new Error(`Invalid Electron E2E sidecar port from ${source}: ${rawPort}`);
  }
  return port;
}

export function resolveElectronE2eSidecarRuntime({
  env,
  defaultPort,
  ownership,
  spec,
}: ElectronE2eSidecarRuntimeInputs): ElectronE2eSidecarRuntime {
  const sharedPort = validPort(defaultPort, 'the default test runtime');
  const hasExternalRuntime = env.DNAFORGE_E2E_EXTERNAL_SIDECAR === '1';
  const workflow = spec?.replace(/\\/gu, '/');
  const ownsNativeCommands = nativeCommandWorkflows.some(
    (candidate) => workflow === candidate || workflow?.endsWith('/' + candidate)
  );
  if ((ownership === 'default' && !ownsNativeCommands) || !hasExternalRuntime) {
    return {
      apiPort: String(sharedPort),
      externallyOwned: hasExternalRuntime,
      isolatedFromExternal: false,
    };
  }

  const configuredPort = env.ELECTRON_E2E_OWNED_API_PORT?.trim();
  const ownedPort = configuredPort
    ? validPort(configuredPort, 'ELECTRON_E2E_OWNED_API_PORT')
    : validPort(String(sharedPort + 1), 'the derived Electron-owned test runtime');
  if (ownedPort === sharedPort) {
    throw new Error('The Electron-owned sidecar port must differ from the external sidecar port.');
  }
  return {
    apiPort: String(ownedPort),
    externallyOwned: false,
    isolatedFromExternal: true,
  };
}
