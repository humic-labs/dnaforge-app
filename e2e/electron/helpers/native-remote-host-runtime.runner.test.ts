import { expect, it } from 'vitest';
import { resolveRemoteHostRuntime } from '../../../apps/desktop/src/main/remote-host-runtime';

const config = process.env.DNAFORGE_NATIVE_REMOTE_SSH_CONFIG;

it.skipIf(process.env.DNAFORGE_NATIVE_REMOTE_PROOF !== '1')(
  'round-trips a file through the native loopback SSH transport',
  async () => {
    if (!config) throw new Error('Missing loopback SSH configuration');
    const runtime = await resolveRemoteHostRuntime();
    const root = await runtime.createRoot('df-host-');
    try {
      await runtime.write(`${root}/probe.txt`, 'native transport\n', 0o600);
      const args = ['-F', config, 'loopback-proof', 'cat', `${root}/probe.txt`];
      expect(await runtime.runSsh(args, 20_000)).toBe('native transport\n');
      if (process.platform === 'win32') expect(runtime.sshCommand.runtime).toBe('wsl');
      expect(await runtime.read(`${root}/probe.txt`)).toBe('native transport\n');
    } finally {
      await runtime.removeRoot(root);
    }
  },
  60_000
);
