import { execFile, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

function observe(child) {
  const observation = { released: false, error: undefined };
  child.once('error', (error) => {
    observation.error = error;
  });
  observation.closed = new Promise((resolve) =>
    child.once('close', (code, signal) => {
      observation.released = true;
      resolve({ code, signal, error: observation.error });
    })
  );
  return observation;
}
const live = (child) => child.exitCode === null && child.signalCode === null;
async function stopOwned(child, observation) {
  if (live(child)) child.kill('SIGTERM');
  for (const signal of [null, 'SIGKILL']) {
    if (signal && live(child)) child.kill(signal);
    let timer;
    try {
      if (
        await Promise.race([
          observation.closed.then(() => true),
          new Promise((resolve) => {
            timer = setTimeout(() => resolve(false), 5000);
          }),
        ])
      )
        return;
    } finally {
      clearTimeout(timer);
    }
  }
  throw new Error('The owned private-keyring child did not release; diagnostics retained.');
}
function probe(file, args, environment, input = '', timeout = 1000) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      file,
      args,
      { env: environment, timeout, maxBuffer: 16_000, encoding: 'utf8' },
      (error, stdout) => (error ? reject(error) : resolve(stdout.trim()))
    );
    child.stdin.on('error', () => undefined);
    child.stdin.end(input);
  });
}

async function main() {
  const [file, ...args] = process.argv.slice(2);
  if (process.platform !== 'linux' || !process.env.DBUS_SESSION_BUS_ADDRESS || !file)
    throw new Error('System-keychain proof requires a private dbus-run-session and a command.');
  const ownerProbeArgs = [
    'call',
    '--session',
    '--dest',
    'org.freedesktop.DBus',
    '--object-path',
    '/org/freedesktop/DBus',
    '--method',
    'org.freedesktop.DBus.NameHasOwner',
    'org.freedesktop.secrets',
  ];
  if ((await probe('gdbus', ownerProbeArgs, process.env)) !== '(false,)')
    throw new Error(
      'Refusing to reuse an existing Secret Service; use a private dbus-run-session.'
    );
  const root = mkdtempSync(join(process.env.RUNNER_TEMP || tmpdir(), 'dnaforge-e2e-keyring-'));
  for (const name of ['data', 'config', 'runtime', 'control'])
    mkdirSync(join(root, name), { mode: 0o700 });
  const environment = { ...process.env, GNOME_KEYRING_CONTROL: join(root, 'control') };
  const daemonEnvironment = {
    ...environment,
    XDG_DATA_HOME: join(root, 'data'),
    XDG_CONFIG_HOME: join(root, 'config'),
    XDG_RUNTIME_DIR: join(root, 'runtime'),
  };
  const log = join(root, 'daemon.log');
  const descriptor = openSync(log, 'a', 0o600);
  const daemon = spawn(
    'gnome-keyring-daemon',
    [
      '--foreground',
      '--components=secrets',
      '--unlock',
      `--control-directory=${environment.GNOME_KEYRING_CONTROL}`,
    ],
    { env: daemonEnvironment, stdio: ['pipe', descriptor, descriptor] }
  );
  const daemonObservation = observe(daemon);
  closeSync(descriptor);
  daemon.stdin.on('error', () => undefined);
  daemon.stdin.end(randomBytes(32).toString('hex'));
  let proof;
  let cancelled;
  const interrupt = (signal) => {
    if (cancelled) return;
    cancelled = signal;
    if (proof && live(proof)) proof.kill(signal);
  };
  const onTerm = () => interrupt('SIGTERM');
  const onInt = () => interrupt('SIGINT');
  process.on('SIGTERM', onTerm);
  process.on('SIGINT', onInt);
  let succeeded = false;
  try {
    const deadline = Date.now() + 10_000;
    let ready;
    do {
      if (cancelled) throw new Error(`Private-keyring setup interrupted by ${cancelled}.`);
      if (daemonObservation.error) throw daemonObservation.error;
      if (!live(daemon)) throw new Error('Private-keyring daemon exited during startup.');
      ready = await probe('gdbus', ownerProbeArgs, environment).catch(() => '');
      if (ready === '(true,)') break;
      if (Date.now() >= deadline) throw new Error('Private Secret Service did not become ready.');
      await delay(100);
    } while (ready !== '(true,)');
    await probe(
      'secret-tool',
      ['store', '--label=DNAForge E2E readiness', 'dnaforge-e2e', 'keyring-readiness'],
      environment,
      'dnaforge-keyring-ready',
      5000
    );
    if (
      (await probe(
        'secret-tool',
        ['lookup', 'dnaforge-e2e', 'keyring-readiness'],
        environment,
        '',
        5000
      )) !== 'dnaforge-keyring-ready'
    )
      throw new Error('Private Secret Service could not read its readiness item.');
    if (cancelled) throw new Error(`Private-keyring setup interrupted by ${cancelled}.`);
    proof = spawn(file, args, {
      env: { ...environment, DNAFORGE_E2E_SYSTEM_KEYCHAIN: '1' },
      stdio: 'inherit',
    });
    const result = await observe(proof).closed;
    if (result.error) throw result.error;
    process.exitCode = cancelled ? (cancelled === 'SIGTERM' ? 143 : 130) : (result.code ?? 1);
    succeeded = !cancelled && result.code === 0;
  } finally {
    process.off('SIGTERM', onTerm);
    process.off('SIGINT', onInt);
    await stopOwned(daemon, daemonObservation);
    if (succeeded) rmSync(root, { recursive: true });
    else
      console.error(
        `Private keyring diagnostics retained at ${root}\n${readFileSync(log, 'utf8').slice(-8000)}`
      );
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
