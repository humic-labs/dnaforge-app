import type { AppDevTestWindow } from '../test/app-dev-bridge';

export type ViteEnv = {
  DEV?: boolean;
  MODE?: string;
};

export function shouldEnableTestBridge(env: ViteEnv): boolean {
  return env.DEV === true || env.MODE === 'test';
}

export function getDevTestWindow(): AppDevTestWindow | null {
  return typeof window === 'undefined' ? null : (window as AppDevTestWindow);
}
