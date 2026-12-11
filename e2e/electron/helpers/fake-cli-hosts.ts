import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { delimiter, join } from 'path';

export type FakeCliHostAuthState = {
  authenticated: boolean;
};

export type FakeCliHostEnvInvocation = {
  argv: string[];
  env: Record<string, string>;
};

export type FakeCliOutputEvent = {
  stream: 'stdout' | 'stderr';
  text: string;
  delayMs?: number;
};

export type FakeCliCommandResponse = {
  exitCode: number;
  events: readonly FakeCliOutputEvent[];
};

export type FakeCliStatusCommand = {
  argv: readonly string[];
  unauthenticated: FakeCliCommandResponse;
  authenticated: FakeCliCommandResponse;
  authenticatedEnvConditional?: {
    envVar: string;
    whenPresent: FakeCliCommandResponse;
    whenAbsent: FakeCliCommandResponse;
  };
};

export type FakeCliAuthCommand = {
  argv: readonly string[];
  response: FakeCliCommandResponse;
  markAuthenticated: boolean;
};

export type FakeCliHostDefinition = {
  id: string;
  commandName: string;
  label: string;
  transport: string;
  expectedAuthLogText: string;
  statusCommands: readonly FakeCliStatusCommand[];
  authCommands: readonly FakeCliAuthCommand[];
};

export type FakeCliHostSandbox = {
  rootDir: string;
  binDir: string;
  stateDir: string;
  pathEnvValue: string;
  reset: () => void;
  cleanup: () => void;
  readHostState: (hostId: string) => FakeCliHostAuthState;
  readHostEnv: (hostId: string) => Record<string, string>;
  readHostEnvHistory: (hostId: string) => FakeCliHostEnvInvocation[];
};

const FAKE_CLI_ENV_CAPTURE_KEYS = [
  'PATH',
  'HOME',
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_NEWVAR',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_SESSION_ACCESS_TOKEN',
  'CLAUDE_CODE_WEBSOCKET_AUTH_FILE_DESCRIPTOR',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_REMOTE',
  'CLAUDE_SESSION_INGRESS_TOKEN_FILE',
  'CLAUDE_CONFIG_DIR',
  'CLAUDE_SECURESTORAGE_CONFIG_DIR',
  'OPENAI_API_KEY',
  'OPENAI_BASE_URL',
  'OPENAI_NEWVAR',
  'CODEX_API_KEY',
  'CODEX_HOME',
];

export const AGENT_AUTH_FAKE_CLI_HOSTS: readonly FakeCliHostDefinition[] = [
  {
    id: 'codex-cli',
    commandName: 'codex',
    label: 'Codex CLI',
    transport: 'codex-sdk',
    expectedAuthLogText: 'Open the browser to finish Codex sign-in.',
    statusCommands: [
      {
        argv: ['login', 'status'],
        unauthenticated: {
          exitCode: 1,
          events: [{ stream: 'stdout', text: 'Not logged in\n' }],
        },
        authenticated: {
          exitCode: 0,
          events: [{ stream: 'stdout', text: 'Logged in with ChatGPT\n' }],
        },
        authenticatedEnvConditional: {
          envVar: 'OPENAI_API_KEY',
          whenPresent: {
            exitCode: 0,
            events: [{ stream: 'stdout', text: 'Logged in using an API key\n' }],
          },
          whenAbsent: {
            exitCode: 0,
            events: [{ stream: 'stdout', text: 'Logged in with ChatGPT\n' }],
          },
        },
      },
    ],
    authCommands: [
      {
        argv: ['login'],
        markAuthenticated: true,
        response: {
          exitCode: 0,
          events: [
            { stream: 'stdout', text: 'Open the browser to finish Codex sign-in.\n' },
            { stream: 'stdout', text: 'Codex sign-in complete.\n', delayMs: 25 },
          ],
        },
      },
    ],
  },
  {
    id: 'claude-code',
    commandName: 'claude',
    label: 'Claude Code',
    transport: 'claude-agent-sdk',
    expectedAuthLogText: 'Open the browser to finish Claude Code sign-in.',
    statusCommands: [
      {
        argv: ['auth', 'status', '--json'],
        unauthenticated: {
          exitCode: 1,
          events: [
            {
              stream: 'stdout',
              text:
                JSON.stringify({
                  loggedIn: false,
                  authMethod: 'none',
                  apiProvider: 'firstParty',
                }) + '\n',
            },
          ],
        },
        authenticated: {
          exitCode: 0,
          events: [
            {
              stream: 'stdout',
              text:
                JSON.stringify({
                  loggedIn: true,
                  authMethod: 'claude.ai',
                  apiProvider: 'firstParty',
                }) + '\n',
            },
          ],
        },
      },
    ],
    authCommands: [
      {
        argv: ['auth', 'login', '--claudeai'],
        markAuthenticated: true,
        response: {
          exitCode: 0,
          events: [
            { stream: 'stdout', text: 'Open the browser to finish Claude Code sign-in.\n' },
            { stream: 'stdout', text: 'Claude Code sign-in complete.\n', delayMs: 25 },
          ],
        },
      },
    ],
  },
  {
    id: 'grok-cli',
    commandName: 'grok',
    label: 'Grok Build',
    transport: 'grok-acp',
    expectedAuthLogText: 'Open the browser to finish Grok sign-in.',
    statusCommands: [
      {
        argv: ['models'],
        unauthenticated: {
          exitCode: 1,
          events: [{ stream: 'stderr', text: 'Not logged in. Login required.\n' }],
        },
        authenticated: {
          exitCode: 0,
          events: [{ stream: 'stdout', text: 'grok-4.6 (default)\ngrok-4.6-fast\n' }],
        },
      },
    ],
    authCommands: [
      {
        argv: ['login', '--oauth'],
        markAuthenticated: true,
        response: {
          exitCode: 0,
          events: [
            { stream: 'stdout', text: 'Open the browser to finish Grok sign-in.\n' },
            { stream: 'stdout', text: 'Grok sign-in complete.\n', delayMs: 25 },
          ],
        },
      },
    ],
  },
];

export function createFakeCliHostSandbox(
  hosts: readonly FakeCliHostDefinition[] = AGENT_AUTH_FAKE_CLI_HOSTS
): FakeCliHostSandbox {
  const rootDir = mkdtempSync(join(tmpdir(), 'dnaforge-fake-cli-hosts-'));
  const binDir = join(rootDir, 'bin');
  const stateDir = join(rootDir, 'state');
  const configPath = join(rootDir, 'fake-cli-hosts.json');
  const runnerPath = join(rootDir, 'fake-cli-runner.cjs');
  mkdirSync(binDir, { recursive: true });
  mkdirSync(stateDir, { recursive: true });
  writeFileSync(
    configPath,
    JSON.stringify({ stateDir, hosts, envCaptureKeys: FAKE_CLI_ENV_CAPTURE_KEYS }, null, 2)
  );
  writeFileSync(runnerPath, buildFakeCliRunner(configPath));
  chmodSync(runnerPath, 0o755);

  for (const host of hosts) {
    const executablePath = join(binDir, host.commandName);
    writeFileSync(
      executablePath,
      ['#!/usr/bin/env node', `require(${JSON.stringify(runnerPath)});`, ''].join('\n')
    );
    chmodSync(executablePath, 0o755);
  }

  const sandbox: FakeCliHostSandbox = {
    rootDir,
    binDir,
    stateDir,
    pathEnvValue: `${binDir}${delimiter}${process.env.PATH ?? ''}`,
    reset: () => {
      for (const host of hosts) {
        writeHostState(stateDir, host.id, { authenticated: false });
        writeHostEnv(stateDir, host.id, {});
        writeHostEnvHistory(stateDir, host.id, []);
      }
    },
    cleanup: () => {
      rmSync(rootDir, { recursive: true, force: true });
    },
    readHostState: (hostId: string) => readHostState(stateDir, hostId),
    readHostEnv: (hostId: string) => readHostEnv(stateDir, hostId),
    readHostEnvHistory: (hostId: string) => readHostEnvHistory(stateDir, hostId),
  };
  sandbox.reset();
  return sandbox;
}

function readHostState(stateDir: string, hostId: string): FakeCliHostAuthState {
  const statePath = join(stateDir, `${hostId}.json`);
  if (!existsSync(statePath)) return { authenticated: false };
  try {
    const parsed = JSON.parse(readFileSync(statePath, 'utf8')) as Partial<FakeCliHostAuthState>;
    return { authenticated: parsed.authenticated === true };
  } catch {
    return { authenticated: false };
  }
}

function writeHostState(stateDir: string, hostId: string, state: FakeCliHostAuthState): void {
  writeFileSync(join(stateDir, `${hostId}.json`), JSON.stringify(state, null, 2));
}

function readHostEnv(stateDir: string, hostId: string): Record<string, string> {
  const envPath = join(stateDir, `${hostId}.env.json`);
  if (!existsSync(envPath)) return {};
  try {
    const parsed = JSON.parse(readFileSync(envPath, 'utf8')) as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, string] => typeof entry[1] === 'string'
      )
    );
  } catch {
    return {};
  }
}

function writeHostEnv(stateDir: string, hostId: string, env: Record<string, string>): void {
  writeFileSync(join(stateDir, `${hostId}.env.json`), JSON.stringify(env, null, 2));
}

function readHostEnvHistory(stateDir: string, hostId: string): FakeCliHostEnvInvocation[] {
  const historyPath = join(stateDir, `${hostId}.env-history.json`);
  if (!existsSync(historyPath)) return [];
  try {
    const parsed = JSON.parse(readFileSync(historyPath, 'utf8')) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.flatMap((entry): FakeCliHostEnvInvocation[] => {
      if (!entry || typeof entry !== 'object') return [];
      const maybe = entry as { argv?: unknown; env?: unknown };
      if (!Array.isArray(maybe.argv) || !maybe.argv.every((value) => typeof value === 'string')) {
        return [];
      }
      if (!maybe.env || typeof maybe.env !== 'object') return [];
      const env = Object.fromEntries(
        Object.entries(maybe.env).filter(
          (envEntry): envEntry is [string, string] => typeof envEntry[1] === 'string'
        )
      );
      return [{ argv: maybe.argv, env }];
    });
  } catch {
    return [];
  }
}

function writeHostEnvHistory(
  stateDir: string,
  hostId: string,
  history: FakeCliHostEnvInvocation[]
): void {
  writeFileSync(join(stateDir, `${hostId}.env-history.json`), JSON.stringify(history, null, 2));
}

function buildFakeCliRunner(configPath: string): string {
  return `#!/usr/bin/env node
const fs = require('fs');
const path = require('path');

const config = JSON.parse(fs.readFileSync(${JSON.stringify(configPath)}, 'utf8'));
const commandName = path.basename(process.argv[1]);
const host = config.hosts.find((candidate) => candidate.commandName === commandName);
const argv = process.argv.slice(2);

function sameArgv(a, b) {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

function statePathFor(hostId) {
  return path.join(config.stateDir, hostId + '.json');
}

function readState(hostId) {
  try {
    const parsed = JSON.parse(fs.readFileSync(statePathFor(hostId), 'utf8'));
    return { authenticated: parsed.authenticated === true };
  } catch {
    return { authenticated: false };
  }
}

function writeState(hostId, state) {
  fs.writeFileSync(statePathFor(hostId), JSON.stringify(state, null, 2));
}

function envPathFor(hostId) {
  return path.join(config.stateDir, hostId + '.env.json');
}

function envHistoryPathFor(hostId) {
  return path.join(config.stateDir, hostId + '.env-history.json');
}

function readEnvHistory(hostId) {
  try {
    const parsed = JSON.parse(fs.readFileSync(envHistoryPathFor(hostId), 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeCapturedEnv(hostId) {
  const captured = {};
  for (const key of config.envCaptureKeys || []) {
    if (process.env[key] !== undefined) {
      captured[key] = process.env[key];
    }
  }
  fs.writeFileSync(envPathFor(hostId), JSON.stringify(captured, null, 2));
  const history = readEnvHistory(hostId);
  history.push({ argv, env: captured });
  fs.writeFileSync(envHistoryPathFor(hostId), JSON.stringify(history, null, 2));
}

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function emit(response) {
  for (const event of response.events || []) {
    if (event.delayMs) await wait(event.delayMs);
    const stream = event.stream === 'stderr' ? process.stderr : process.stdout;
    stream.write(event.text);
  }
}

(async () => {
  if (!host) {
    process.stderr.write('Unknown fake CLI host: ' + commandName + '\\n');
    process.exit(127);
  }
  writeCapturedEnv(host.id);

  const statusCommand = (host.statusCommands || []).find((command) =>
    sameArgv(command.argv, argv)
  );
  if (statusCommand) {
    const state = readState(host.id);
    let response;
    if (state.authenticated && statusCommand.authenticatedEnvConditional) {
      const cond = statusCommand.authenticatedEnvConditional;
      const present =
        typeof process.env[cond.envVar] === 'string' && process.env[cond.envVar] !== '';
      response = present ? cond.whenPresent : cond.whenAbsent;
    } else {
      response = state.authenticated ? statusCommand.authenticated : statusCommand.unauthenticated;
    }
    await emit(response);
    process.exit(response.exitCode);
  }

  const authCommand = (host.authCommands || []).find((command) => sameArgv(command.argv, argv));
  if (authCommand) {
    await emit(authCommand.response);
    if (authCommand.markAuthenticated) {
      writeState(host.id, { authenticated: true });
    }
    process.exit(authCommand.response.exitCode);
  }

  if (argv.includes('--version') || argv.includes('-V') || argv.includes('-v')) {
    process.stdout.write(host.label + ' fake-cli-host 1.0.0\\n');
    process.exit(0);
  }

  process.stderr.write(
    'Unsupported fake CLI command for ' + commandName + ': ' + argv.join(' ') + '\\n'
  );
  process.exit(64);
})().catch((error) => {
  process.stderr.write(String(error && error.stack ? error.stack : error) + '\\n');
  process.exit(1);
});
`;
}
