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

export interface CapabilityClaudeInvocation {
  prompt: string;
  systemPrompt: string | null;
  model: string | null;
  effort: string | null;
  settings: Record<string, unknown> | null;
  pluginDirectories: string[];
  settingSources: string | null;
  allowedTools: string[];
}

export interface CapabilityClaudeOperation {
  action: string;
  pluginId: string;
  scope: string | null;
}

interface CapabilityClaudeState {
  installed: Array<Record<string, unknown>>;
  available: Array<Record<string, unknown>>;
}

async function fakeClaudeProgram(
  statePath: string,
  invocationsPath: string,
  operationsPath: string,
  pluginPaths: Record<string, string>,
  answer: string
): Promise<void> {
  const fs = await import('node:fs');
  const readline = await import('node:readline');
  const args = process.argv.slice(2);
  const readState = () => JSON.parse(fs.readFileSync(statePath, 'utf8')) as CapabilityClaudeState;
  const writeState = (state: CapabilityClaudeState) =>
    fs.writeFileSync(statePath, JSON.stringify(state));
  const valueAfter = (flag: string): string | null => {
    const index = args.indexOf(flag);
    return index >= 0 && typeof args[index + 1] === 'string' ? args[index + 1]! : null;
  };

  if (args[0] === '--version') {
    process.stdout.write('2.1.263-e2e2565-capabilities\n');
    return;
  }
  if (args[0] === 'auth' && args[1] === 'status') {
    process.stdout.write(JSON.stringify({ loggedIn: true }) + '\n');
    return;
  }
  if (args[0] === 'plugin' && args[1] === 'list') {
    process.stdout.write(JSON.stringify(readState()) + '\n');
    return;
  }
  if (args[0] === 'plugin') {
    const action = args[1] ?? '';
    const pluginId = args[2] ?? '';
    const scope = valueAfter('--scope');
    const state = readState();
    const installedIndex = state.installed.findIndex((plugin) => plugin.id === pluginId);
    if (action === 'install' && installedIndex < 0) {
      const resolvedScope = scope ?? 'user';
      state.installed.push({
        id: pluginId,
        scope: resolvedScope,
        ...(resolvedScope === 'project' || resolvedScope === 'local'
          ? { projectPath: process.cwd() }
          : {}),
        enabled: true,
        version: '1.0.0',
        installPath: pluginPaths[pluginId],
        errors: [],
      });
    } else if (action === 'enable' && installedIndex >= 0) {
      state.installed[installedIndex] = { ...state.installed[installedIndex], enabled: true };
    } else if (action === 'disable' && installedIndex >= 0) {
      state.installed[installedIndex] = { ...state.installed[installedIndex], enabled: false };
    } else if (action === 'uninstall' && installedIndex >= 0) {
      state.installed.splice(installedIndex, 1);
    }
    writeState(state);
    fs.appendFileSync(operationsPath, JSON.stringify({ action, pluginId, scope }) + '\n');
    process.stdout.write('ok\n');
    return;
  }

  if (!args.includes('--output-format') || !args.includes('stream-json')) process.exit(2);

  const send = (message: Record<string, unknown>) =>
    process.stdout.write(JSON.stringify(message) + '\n');
  const initialization = {
    commands: [
      {
        name: 'e2e2565-review-command',
        description: 'Review the current changes.',
        argumentHint: '<focus>',
      },
      { name: 'plugin-lint', description: 'Apply the selected plugin lint skill.' },
    ],
    agents: [{ name: 'reviewer', description: 'Review changes independently.' }],
    output_style: 'default',
    available_output_styles: ['default', 'proactive', 'concise', 'explanatory', 'learning'],
    models: [
      {
        value: 'default',
        displayName: 'Default (recommended)',
        description: 'Opus 5 with 1M context · Best for everyday, complex tasks',
        supportsEffort: true,
        supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
        supportsAdaptiveThinking: true,
        supportsFastMode: true,
      },
      {
        value: 'opus[1m]',
        displayName: 'Opus (1M context)',
        description: 'Opus 5 with 1M context · Best for everyday, complex tasks · $5/$25 per Mtok',
        supportsEffort: true,
        supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
        supportsAdaptiveThinking: true,
        supportsFastMode: true,
      },
      {
        value: 'claude-fable-5-1[1m]',
        displayName: 'Fable',
        description: 'Fable 5.1 · Most capable for your hardest and longest-running tasks',
        supportsEffort: true,
        supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
        supportsAdaptiveThinking: true,
        supportsFastMode: false,
      },
      {
        value: 'sonnet',
        displayName: 'Sonnet',
        description: 'Sonnet 5 · Efficient for routine tasks · $2/$10 per Mtok',
        supportsEffort: true,
        supportedEffortLevels: ['low', 'medium', 'high', 'xhigh', 'max'],
        supportsAdaptiveThinking: true,
        supportsFastMode: false,
      },
      {
        value: 'haiku',
        displayName: 'Haiku',
        description: 'Haiku 4.5 · Fastest for quick answers · $1/$5 per Mtok',
        supportsEffort: false,
        supportedEffortLevels: [],
        supportsAdaptiveThinking: false,
        supportsFastMode: false,
      },
    ],
    account: { email: 'fixture@example.invalid', organization: 'DNAForge fixture' },
    fast_mode_state: { isUsingFastMode: false },
  };
  let initializedSystemPrompt: string | null = null;
  const lines = readline.createInterface({ input: process.stdin });
  lines.on('line', (line: string) => {
    if (!line.trim()) return;
    const message = JSON.parse(line) as Record<string, unknown>;
    if (message.type === 'control_request') {
      const request = message.request as Record<string, unknown>;
      if (request.subtype === 'initialize') {
        const basePrompt = Array.isArray(request.systemPrompt)
          ? request.systemPrompt
              .filter((value): value is string => typeof value === 'string')
              .join('\n')
          : typeof request.systemPrompt === 'string'
            ? request.systemPrompt
            : '';
        const appendedPrompt =
          typeof request.appendSystemPrompt === 'string' ? request.appendSystemPrompt : '';
        initializedSystemPrompt = [basePrompt, appendedPrompt].filter(Boolean).join('\n') || null;
      }
      const response =
        request.subtype === 'initialize'
          ? initialization
          : request.subtype === 'get_context_usage'
            ? {
                categories: [],
                totalTokens: 0,
                maxTokens: 200_000,
                rawMaxTokens: 200_000,
                percentage: 0,
                gridRows: [],
                model: 'default',
                memoryFiles: [],
                mcpTools: [],
                agents: [],
                isAutoCompactEnabled: true,
              }
            : {};
      send({
        type: 'control_response',
        response: {
          subtype: 'success',
          request_id: message.request_id,
          response,
        },
      });
      return;
    }
    if (message.type !== 'user') return;
    const body = message.message as { content?: Array<{ type?: string; text?: string }> };
    const prompt = body.content?.find((block) => block.type === 'text')?.text ?? '';
    const rawSettings = valueAfter('--settings');
    const invocation: CapabilityClaudeInvocation = {
      prompt,
      systemPrompt: initializedSystemPrompt,
      model: valueAfter('--model'),
      effort: valueAfter('--effort'),
      settings: rawSettings ? (JSON.parse(rawSettings) as Record<string, unknown>) : null,
      pluginDirectories: args.flatMap((arg, index) =>
        arg === '--plugin-dir' && args[index + 1] ? [args[index + 1]!] : []
      ),
      settingSources:
        args.find((arg) => arg.startsWith('--setting-sources='))?.split('=', 2)[1] ?? null,
      allowedTools: (valueAfter('--allowedTools') ?? '').split(',').filter(Boolean),
    };
    fs.appendFileSync(invocationsPath, JSON.stringify(invocation) + '\n');
    const sessionId = '00000000-0000-4000-8000-000000002565';
    send({
      type: 'assistant',
      message: {
        id: 'msg_e2e2565_claude',
        type: 'message',
        role: 'assistant',
        model: invocation.model ?? 'default',
        content: [{ type: 'text', text: answer }],
        stop_reason: 'end_turn',
        stop_sequence: null,
        usage: { input_tokens: 1, output_tokens: 1 },
      },
      parent_tool_use_id: null,
      uuid: '00000000-0000-4000-8000-000000002566',
      session_id: sessionId,
    });
    send({
      type: 'result',
      subtype: 'success',
      duration_ms: 1,
      duration_api_ms: 1,
      is_error: false,
      num_turns: 1,
      result: answer,
      stop_reason: 'end_turn',
      total_cost_usd: 0,
      usage: {
        input_tokens: 1,
        output_tokens: 1,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 0,
      },
      modelUsage: {},
      permission_denials: [],
      uuid: '00000000-0000-4000-8000-000000002567',
      session_id: sessionId,
    });
    setImmediate(() => process.exit(0));
  });
}

export function createCapabilityClaudeFixture(): {
  executablePath: string;
  configDirectory: string;
  pluginPaths: Record<string, string>;
  readInvocations(): CapabilityClaudeInvocation[];
  readOperations(): CapabilityClaudeOperation[];
  resetRecords(): void;
  cleanup(): void;
} {
  const rootDir = mkdtempSync(join(tmpdir(), 'e2e2565-capability-claude-'));
  const executablePath = join(rootDir, 'claude');
  const configDirectory = join(rootDir, 'config');
  const recordsDirectory = join(configDirectory, 'e2e-records');
  const statePath = join(recordsDirectory, 'state.json');
  const invocationsPath = join(recordsDirectory, 'invocations.jsonl');
  const operationsPath = join(recordsDirectory, 'operations.jsonl');
  const pluginPaths = {
    'laboratory-guidance@official': join(rootDir, 'laboratory-guidance'),
    'sequence-helper@official': join(rootDir, 'sequence-helper'),
  };
  for (const path of Object.values(pluginPaths)) mkdirSync(path, { recursive: true });
  mkdirSync(recordsDirectory, { recursive: true });
  writeFileSync(join(configDirectory, 'settings.json'), JSON.stringify({ model: 'default' }));
  mkdirSync(join(pluginPaths['laboratory-guidance@official'], 'skills', 'plugin-lint'), {
    recursive: true,
  });
  mkdirSync(join(pluginPaths['laboratory-guidance@official'], 'commands'), { recursive: true });
  mkdirSync(join(pluginPaths['laboratory-guidance@official'], 'agents'), { recursive: true });
  writeFileSync(
    join(pluginPaths['laboratory-guidance@official'], 'skills', 'plugin-lint', 'SKILL.md'),
    '---\nname: plugin-lint\ndescription: Lint the selected laboratory workflow.\n---\n'
  );
  writeFileSync(
    join(pluginPaths['laboratory-guidance@official'], 'commands', 'review.md'),
    'Review the current changes.\n'
  );
  writeFileSync(
    join(pluginPaths['laboratory-guidance@official'], 'agents', 'reviewer.md'),
    'Review changes independently.\n'
  );
  const initialState = {
    installed: [
      {
        id: 'laboratory-guidance@official',
        scope: 'user',
        enabled: true,
        version: '1.0.0',
        installPath: pluginPaths['laboratory-guidance@official'],
        errors: [],
      },
    ],
    available: [
      {
        pluginId: 'laboratory-guidance@official',
        name: 'Laboratory guidance',
        description: 'Adds laboratory review commands, skills, and an independent reviewer.',
        marketplaceName: 'official',
      },
      {
        pluginId: 'sequence-helper@official',
        name: 'Sequence helper',
        description: 'Adds sequence analysis guidance.',
        marketplaceName: 'official',
      },
    ],
  } satisfies CapabilityClaudeState;
  writeFileSync(statePath, JSON.stringify(initialState));
  writeFileSync(
    executablePath,
    [
      '#!/usr/bin/env node',
      '(' + fakeClaudeProgram.toString() + ')(',
      JSON.stringify(statePath) + ',',
      JSON.stringify(invocationsPath) + ',',
      JSON.stringify(operationsPath) + ',',
      JSON.stringify(pluginPaths) + ',',
      JSON.stringify('E2E2565_CLAUDE_PLUGIN_APPLIED'),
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
    configDirectory,
    pluginPaths,
    readInvocations: () => readJsonLines<CapabilityClaudeInvocation>(invocationsPath),
    readOperations: () => readJsonLines<CapabilityClaudeOperation>(operationsPath),
    resetRecords: () => {
      rmSync(invocationsPath, { force: true });
      rmSync(operationsPath, { force: true });
      writeFileSync(statePath, JSON.stringify(initialState));
    },
    cleanup: () => rmSync(rootDir, { recursive: true, force: true }),
  };
}
