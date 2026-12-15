import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface CapabilityGrokInvocation {
  prompt: string;
  rules: string | null;
  model: string | null;
  reasoningEffort: string | null;
  pluginDirectories: string[];
  pluginDirectoryFiles: string[][];
}

export interface CapabilityGrokOperation {
  action: string;
  pluginId: string | null;
}

interface CapabilityGrokState {
  installed: Array<Record<string, unknown>>;
  available: Array<Record<string, unknown>>;
  inspectedPlugins: Array<Record<string, unknown>>;
}

async function fakeGrokProgram(
  statePath: string,
  skillPath: string,
  invocationsPath: string,
  operationsPath: string,
  pluginPaths: Record<string, string>,
  answer: string
): Promise<void> {
  const fs = await import('node:fs');
  const path = await import('node:path');
  const readline = await import('node:readline');
  const args = process.argv.slice(2);
  const readState = () => JSON.parse(fs.readFileSync(statePath, 'utf8')) as CapabilityGrokState;
  const writeState = (state: CapabilityGrokState) =>
    fs.writeFileSync(statePath, JSON.stringify(state));
  const valueAfter = (flag: string): string | null => {
    const index = args.indexOf(flag);
    return index >= 0 && typeof args[index + 1] === 'string' ? args[index + 1]! : null;
  };
  const hasSequence = (...values: string[]) =>
    values.every((value, index) =>
      args.includes(value, index === 0 ? 0 : args.indexOf(values[index - 1]!) + 1)
    );
  const pluginDirectories = args.flatMap((arg, index) =>
    arg === '--plugin-dir' && args[index + 1] ? [args[index + 1]!] : []
  );
  const listFiles = (root: string): string[] => {
    const out: string[] = [];
    const walk = (directory: string) => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const absolute = path.join(directory, entry.name);
        if (entry.isDirectory()) walk(absolute);
        else out.push(path.relative(root, absolute));
      }
    };
    walk(root);
    return out.sort();
  };

  if (args.includes('--version')) {
    process.stdout.write('grok 1.0.13-e2e2565-capabilities\n');
    return;
  }
  if (args.includes('models')) {
    process.stdout.write(
      'Default model: grok-4.6\n\nAvailable models:\n  * grok-4.6 (default)\n  - grok-4.5\n'
    );
    return;
  }
  if (args.includes('inspect') && args.includes('--json')) {
    const state = readState();
    process.stdout.write(
      JSON.stringify({
        grokVersion: '1.0.13-e2e2565-capabilities',
        skills: [
          {
            name: 'grok-sequence-review',
            description: 'Apply the Grok sequence review skill.',
            source: { type: 'project', path: skillPath },
            userInvocable: true,
            disabled: false,
          },
        ],
        plugins: state.inspectedPlugins,
      }) + '\n'
    );
    return;
  }
  if (hasSequence('memory', 'clear') && args.includes('--help')) {
    process.stdout.write('Clear memory files (workspace by default)\n');
    return;
  }
  if (hasSequence('plugin', 'list')) {
    const state = readState();
    process.stdout.write(
      JSON.stringify(
        args.includes('--available') ? [...state.installed, ...state.available] : state.installed
      ) + '\n'
    );
    return;
  }
  if (args.includes('plugin')) {
    const pluginIndex = args.indexOf('plugin');
    const action = args[pluginIndex + 1] ?? '';
    const pluginId = args[pluginIndex + 2] ?? null;
    const state = readState();
    const bareName = pluginId?.split('@')[0] ?? '';
    const installedIndex = state.installed.findIndex((plugin) => plugin.name === bareName);
    if (action === 'install' && installedIndex < 0) {
      const availableIndex = state.available.findIndex((plugin) => plugin.name === bareName);
      const available = availableIndex >= 0 ? state.available.splice(availableIndex, 1)[0] : null;
      const marketplace = typeof available?.marketplace === 'string' ? available.marketplace : null;
      state.installed.push({
        status: 'installed',
        name: bareName,
        repo_key: `fixture-${bareName}`,
        version: '1.0.0',
        path: pluginPaths[bareName],
        source: 'fixture',
        marketplace,
      });
      state.inspectedPlugins.push({
        name: bareName,
        scope: 'user',
        path: pluginPaths[bareName],
        enabled: true,
        provides: { skills: 1, agents: 0, hooks: false, mcpServers: 0 },
      });
    } else if (action === 'enable' || action === 'disable') {
      state.inspectedPlugins = state.inspectedPlugins.map((plugin) =>
        plugin.name === bareName ? { ...plugin, enabled: action === 'enable' } : plugin
      );
    } else if (action === 'uninstall' && installedIndex >= 0) {
      const [removed] = state.installed.splice(installedIndex, 1);
      state.inspectedPlugins = state.inspectedPlugins.filter((plugin) => plugin.name !== bareName);
      state.available.push({
        status: 'available',
        name: bareName,
        version: removed?.version ?? null,
        description: 'Grok sequence helper plugin.',
        marketplace: removed?.marketplace ?? 'xAI Official',
        components: { skills: [{ name: 'grok-plugin-review', description: 'Review sequences.' }] },
      });
    }
    writeState(state);
    fs.appendFileSync(operationsPath, JSON.stringify({ action, pluginId }) + '\n');
    process.stdout.write('ok\n');
    return;
  }
  if (hasSequence('memory', 'clear')) {
    fs.appendFileSync(
      operationsPath,
      JSON.stringify({ action: 'memory-clear-workspace', pluginId: null }) + '\n'
    );
    process.stdout.write('Memory cleared\n');
    return;
  }
  if (!hasSequence('agent', 'stdio')) process.exit(2);
  const agentIndex = args.indexOf('agent');
  const stdioIndex = args.indexOf('stdio', agentIndex + 1);
  if (
    args.some(
      (arg, index) => arg === '--plugin-dir' && (index <= agentIndex || index >= stdioIndex)
    )
  ) {
    process.stderr.write('error: --plugin-dir must be scoped under grok agent\n');
    process.exit(2);
  }

  const send = (frame: Record<string, unknown>) =>
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n');
  const respond = (id: unknown, result: unknown) => {
    if (typeof id === 'number' || typeof id === 'string') send({ id, result });
  };
  const sessionShape = {
    sessionId: '00000000-0000-4000-8000-000000004600',
    modes: {
      currentModeId: 'dontAsk',
      availableModes: [
        { id: 'default', name: 'Default', description: 'Provider default permissions.' },
        { id: 'dontAsk', name: 'Do not ask', description: 'DNAForge-supervised permissions.' },
      ],
    },
    configOptions: [
      {
        type: 'select',
        id: 'model',
        name: 'Model',
        category: 'model',
        currentValue: 'grok-4.6',
        options: [
          { value: 'grok-4.6', name: 'Grok 4.6' },
          { value: 'grok-4.5', name: 'Grok 4.5' },
        ],
      },
      {
        type: 'select',
        id: 'reasoning',
        name: 'Reasoning',
        category: 'thought_level',
        currentValue: 'high',
        options: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
          { value: 'high', name: 'High' },
          { value: 'xhigh', name: 'Extra high' },
        ],
      },
    ],
  };
  const lines = readline.createInterface({ input: process.stdin });
  lines.on('line', (line: string) => {
    if (!line.trim()) return;
    const frame = JSON.parse(line) as Record<string, unknown>;
    const method = frame.method;
    if (method === 'initialize') {
      respond(frame.id, {
        protocolVersion: 1,
        agentInfo: { name: 'grok', version: '1.0.13-e2e2565-capabilities' },
        agentCapabilities: {
          loadSession: true,
          sessionCapabilities: { list: {} },
          promptCapabilities: { image: true, audio: true },
        },
        _meta: {
          modelState: {
            currentModelId: 'grok-4.6',
            availableModels: [
              {
                modelId: 'grok-4.6',
                name: 'Grok 4.6',
                description: 'Fixture frontier model',
                _meta: {
                  reasoningEffort: 'high',
                  reasoningEfforts: [
                    { value: 'xhigh', label: 'Extra High Effort' },
                    { value: 'high', label: 'High Effort' },
                    { value: 'medium', label: 'Medium Effort' },
                    { value: 'low', label: 'Low Effort' },
                  ],
                },
              },
              {
                modelId: 'grok-4.5',
                name: 'Grok 4.5',
                _meta: {
                  reasoningEffort: 'high',
                  reasoningEfforts: [
                    { value: 'high', label: 'High Effort' },
                    { value: 'medium', label: 'Medium Effort' },
                    { value: 'low', label: 'Low Effort' },
                  ],
                },
              },
            ],
          },
          availableCommands: [
            { name: 'grok-review', description: 'Review the current sequence.', input: '<focus>' },
          ],
        },
      });
      return;
    }
    if (method === 'session/list') {
      respond(frame.id, {
        sessions: [
          {
            sessionId: '00000000-0000-4000-8000-000000004599',
            cwd: process.cwd(),
            title: 'Grok sequence session',
            updatedAt: '2026-09-07T20:00:00Z',
          },
        ],
      });
      return;
    }
    if (method === 'session/new' || method === 'session/load') {
      respond(frame.id, sessionShape);
      return;
    }
    if (method === 'session/set_mode' || method === 'session/set_config_option') {
      respond(frame.id, { configOptions: sessionShape.configOptions });
      return;
    }
    if (method === 'session/prompt') {
      const params = frame.params as {
        sessionId?: string;
        prompt?: Array<Record<string, unknown>>;
      };
      const prompt = params.prompt?.find((block) => block.type === 'text')?.text?.toString() ?? '';
      const invocation: CapabilityGrokInvocation = {
        prompt,
        rules: valueAfter('--rules'),
        model: valueAfter('--model'),
        reasoningEffort: valueAfter('--reasoning-effort'),
        pluginDirectories,
        pluginDirectoryFiles: pluginDirectories.map(listFiles),
      };
      fs.appendFileSync(invocationsPath, JSON.stringify(invocation) + '\n');
      send({
        method: 'session/update',
        params: {
          sessionId: params.sessionId ?? sessionShape.sessionId,
          update: {
            sessionUpdate: 'agent_message_chunk',
            content: { type: 'text', text: answer },
          },
        },
      });
      respond(frame.id, { stopReason: 'end_turn' });
    }
  });
}

export function createCapabilityGrokFixture(): {
  executablePath: string;
  homeDirectory: string;
  pluginPaths: Record<string, string>;
  readInvocations(): CapabilityGrokInvocation[];
  readOperations(): CapabilityGrokOperation[];
  resetRecords(): void;
  cleanup(): void;
} {
  const rootDir = mkdtempSync(join(tmpdir(), 'e2e2565-capability-grok-'));
  const executablePath = join(rootDir, 'grok');
  const homeDirectory = join(rootDir, 'grok-home');
  const recordsDirectory = join(homeDirectory, 'e2e-records');
  const statePath = join(recordsDirectory, 'state.json');
  const invocationsPath = join(recordsDirectory, 'invocations.jsonl');
  const operationsPath = join(recordsDirectory, 'operations.jsonl');
  const skillDirectory = join(rootDir, 'grok-sequence-review');
  const skillPath = join(skillDirectory, 'SKILL.md');
  const pluginPaths: Record<string, string> = {
    'grok-laboratory': join(rootDir, 'grok-laboratory'),
    'grok-sequence-helper': join(rootDir, 'grok-sequence-helper'),
  };
  mkdirSync(recordsDirectory, { recursive: true });
  mkdirSync(skillDirectory, { recursive: true });
  writeFileSync(
    skillPath,
    '---\nname: grok-sequence-review\ndescription: Apply the Grok sequence review skill.\n---\nReview sequence integrity.\n'
  );
  for (const [name, pluginPath] of Object.entries(pluginPaths)) {
    mkdirSync(join(pluginPath, 'skills', `${name}-skill`), { recursive: true });
    writeFileSync(
      join(pluginPath, 'skills', `${name}-skill`, 'SKILL.md'),
      `---\nname: ${name}-skill\ndescription: Fixture plugin skill.\n---\n`
    );
  }
  const initialState: CapabilityGrokState = {
    installed: [
      {
        status: 'installed',
        name: 'grok-laboratory',
        repo_key: 'fixture-grok-laboratory',
        version: '1.0.0',
        path: pluginPaths['grok-laboratory'],
        source: 'fixture',
        marketplace: 'xAI Official',
      },
    ],
    available: [
      {
        status: 'available',
        name: 'grok-sequence-helper',
        version: '1.0.0',
        description: 'Grok sequence helper plugin.',
        marketplace: 'xAI Official',
        components: {
          skills: [{ name: 'grok-plugin-review', description: 'Review sequences.' }],
        },
      },
    ],
    inspectedPlugins: [
      {
        name: 'grok-laboratory',
        scope: 'user',
        path: pluginPaths['grok-laboratory'],
        enabled: true,
        provides: { skills: 1, agents: 0, hooks: false, mcpServers: 0 },
      },
    ],
  };
  writeFileSync(statePath, JSON.stringify(initialState));
  writeFileSync(
    executablePath,
    [
      '#!/usr/bin/env node',
      '(' + fakeGrokProgram.toString() + ')(',
      JSON.stringify(statePath) + ',',
      JSON.stringify(skillPath) + ',',
      JSON.stringify(invocationsPath) + ',',
      JSON.stringify(operationsPath) + ',',
      JSON.stringify(pluginPaths) + ',',
      JSON.stringify('E2E2565_GROK_CAPABILITY_APPLIED'),
      ');',
      '',
    ].join('\n')
  );
  chmodSync(executablePath, 0o755);

  const readJsonLines = <T>(path: string): T[] => {
    if (!existsSync(path)) return [];
    return readFileSync(path, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as T);
  };
  return {
    executablePath,
    homeDirectory,
    pluginPaths,
    readInvocations: () => readJsonLines<CapabilityGrokInvocation>(invocationsPath),
    readOperations: () => readJsonLines<CapabilityGrokOperation>(operationsPath),
    resetRecords: () => {
      rmSync(invocationsPath, { force: true });
      rmSync(operationsPath, { force: true });
      writeFileSync(statePath, JSON.stringify(initialState));
    },
    cleanup: () => rmSync(rootDir, { recursive: true, force: true }),
  };
}
