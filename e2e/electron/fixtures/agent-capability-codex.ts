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

export const AGENT_JOB_PROBE_PROMPT =
  'Start the long-running diagnostic and keep me informed until it stops.';

export interface CapabilityCodexInvocation {
  prompt: string;
  developerInstructions: string;
  threadMethod: 'thread/start' | 'thread/resume';
  threadId: string;
  config: unknown;
  model: string | null;
  effort: string | null;
  serviceTier: string | null;
  personality: string | null;
  startupArgs?: string[];
}

export interface CodexFixtureResponse {
  includes: string;
  answer?: string;
  error?: string;
}

interface RpcFrame {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
}

async function fakeCodexProgram(
  invocationsPath: string,
  operationsPath: string,
  commandAnswer: string,
  memoryAnswer: string,
  structuredAnswer: string,
  agentJobProbe: boolean,
  agentJobProbePrompt: string,
  modelStatePath: string,
  responses: CodexFixtureResponse[],
  mcpServerNames: readonly string[]
): Promise<void> {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const readline = await import('node:readline');
  const startupArgs = process.argv.slice(2);
  const args = [...startupArgs];
  while (args[0] === '-c' || args[0] === '--config') args.splice(0, 2);
  if (args[0] === 'mcp' && args[1] === 'list' && args[2] === '--json') {
    process.stdout.write(JSON.stringify(mcpServerNames.map((name) => ({ name }))) + '\n');
    return;
  }

  if (args[0] === '--version') {
    process.stdout.write('codex-cli 0.0.0-e2e2565-capabilities\n');
    return;
  }
  if (args[0] === 'login' && args[1] === 'status') {
    process.stdout.write('Logged in with ChatGPT\n');
    return;
  }

  const clientMethods = [
    'initialize',
    'thread/start',
    'thread/resume',
    'turn/start',
    'turn/interrupt',
    'model/list',
    'mcpServerStatus/list',
    'skills/list',
    'plugin/list',
    'plugin/read',
    'plugin/install',
    'thread/list',
    'account/read',
    'config/read',
    'memory/reset',
    'plugin/uninstall',
  ];
  const serverMethods = [
    'item/tool/requestUserInput',
    'mcpServer/elicitation/request',
    'item/commandExecution/requestApproval',
    'item/fileChange/requestApproval',
    'item/permissions/requestApproval',
  ];
  const notificationMethods = ['item/completed', 'turn/completed'];
  const schema = (methods: string[]) => ({
    oneOf: methods.map((method) => ({ properties: { method: { const: method } } })),
  });

  if (args[0] === 'app-server' && args[1] === 'generate-json-schema') {
    const outFlag = args.indexOf('--out');
    const outDir = outFlag >= 0 ? args[outFlag + 1] : null;
    if (!outDir) process.exit(2);
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(
      path.join(outDir, 'ClientRequest.json'),
      JSON.stringify(schema(clientMethods))
    );
    fs.writeFileSync(
      path.join(outDir, 'ServerRequest.json'),
      JSON.stringify(schema(serverMethods))
    );
    fs.writeFileSync(
      path.join(outDir, 'ServerNotification.json'),
      JSON.stringify(schema(notificationMethods))
    );
    return;
  }
  if (args[0] !== 'app-server') process.exit(2);

  let developerInstructions = '';
  let threadMethod: 'thread/start' | 'thread/resume' = 'thread/start';
  let threadId = 'e2e2565-provider-thread';
  let config: unknown = {};
  let model: string | null = null;
  let serviceTier: string | null = null;
  let personality: string | null = null;
  const send = (frame: Record<string, unknown>) =>
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...frame }) + '\n');
  const respond = (id: number | undefined, result: unknown) => {
    if (typeof id === 'number') send({ id, result });
  };
  const completeTurn = (answer: string) => {
    send({
      method: 'item/completed',
      params: {
        item: { id: 'e2e2565-answer', type: 'agentMessage', text: answer },
      },
    });
    send({
      method: 'turn/completed',
      params: { turn: { id: 'e2e2565-turn', status: 'completed' } },
    });
  };
  const runAgentJobProbe = async (prompt: string) => {
    try {
      const configRecord =
        config && typeof config === 'object' ? (config as Record<string, unknown>) : {};
      const servers =
        configRecord.mcp_servers && typeof configRecord.mcp_servers === 'object'
          ? (configRecord.mcp_servers as Record<string, unknown>)
          : {};
      const server =
        servers.dnaforge && typeof servers.dnaforge === 'object'
          ? (servers.dnaforge as Record<string, unknown>)
          : {};
      const env =
        server.env && typeof server.env === 'object' ? (server.env as Record<string, unknown>) : {};
      const apiUrl =
        typeof env.DNAFORGE_API_URL === 'string' ? env.DNAFORGE_API_URL.replace(/\/+$/, '') : '';
      const sessionToken =
        typeof env.DNAFORGE_MCP_SESSION_TOKEN === 'string' ? env.DNAFORGE_MCP_SESSION_TOKEN : '';
      const identity =
        typeof env.DNAFORGE_MCP_AGENT_IDENTITY === 'string' ? env.DNAFORGE_MCP_AGENT_IDENTITY : '';
      const rawCapabilities =
        typeof env.DNAFORGE_MCP_GRANT_CAPABILITIES === 'string'
          ? env.DNAFORGE_MCP_GRANT_CAPABILITIES
          : '';
      const turnId = typeof env.DNAFORGE_MCP_TURN_ID === 'string' ? env.DNAFORGE_MCP_TURN_ID : '';
      if (!apiUrl || !sessionToken || !identity || !turnId) {
        throw new Error('The Codex MCP launch config is incomplete.');
      }
      let capabilities: string[] = [];
      try {
        const parsed = JSON.parse(rawCapabilities) as unknown;
        capabilities = Array.isArray(parsed)
          ? parsed.filter((value): value is string => typeof value === 'string')
          : [];
      } catch {
        capabilities = rawCapabilities
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean);
      }
      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-DNAForge-Session': sessionToken,
        'X-DNAForge-Agent-Identity': identity,
        'X-DNAForge-Agent-Capabilities': JSON.stringify(capabilities),
        'X-DNAForge-Turn-Id': turnId,
      };
      const admittedResponse = await fetch(`${apiUrl}/mcp/call`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          name: 'echo',
          arguments: {
            message: `In-app Codex diagnostic: ${prompt.slice(-120)}`,
            _contractProbeDelayMs: 30_000,
          },
        }),
      });
      const admitted = (await admittedResponse.json()) as Record<string, unknown>;
      const jobId = typeof admitted.jobId === 'string' ? admitted.jobId : '';
      if (admittedResponse.status !== 202 || !jobId) {
        throw new Error(
          `Long-running MCP admission failed (${admittedResponse.status}): ${JSON.stringify(admitted)}`
        );
      }
      fs.appendFileSync(
        operationsPath,
        JSON.stringify({
          method: 'agent-job-admitted',
          params: { jobId, identity, turnId, capabilities },
        }) + '\n'
      );

      let status = 'unknown';
      const deadline = Date.now() + 60_000;
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        const statusResponse = await fetch(`${apiUrl}/mcp/jobs/${encodeURIComponent(jobId)}`, {
          headers,
        });
        const snapshot = (await statusResponse.json()) as Record<string, unknown>;
        if (!statusResponse.ok) {
          throw new Error(
            `Long-running MCP status failed (${statusResponse.status}): ${JSON.stringify(snapshot)}`
          );
        }
        status = typeof snapshot.status === 'string' ? snapshot.status : 'unknown';
        if (['completed', 'failed', 'canceled'].includes(status)) break;
      }
      fs.appendFileSync(
        operationsPath,
        JSON.stringify({ method: 'agent-job-finished', params: { jobId, status } }) + '\n'
      );
      completeTurn(`Long-running agent tool ended as ${status}.`);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      fs.appendFileSync(
        operationsPath,
        JSON.stringify({ method: 'agent-job-probe-failed', params: { message } }) + '\n'
      );
      completeTurn(`Long-running agent tool failed: ${message}`);
    }
  };
  const lines = readline.createInterface({ input: process.stdin });
  lines.on('line', (line: string) => {
    const frame = JSON.parse(line) as RpcFrame;
    const method = frame.method;
    const params = frame.params ?? {};
    if (method === 'initialize') {
      const codexHome = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
      fs.mkdirSync(codexHome, { recursive: true });
      respond(frame.id, { codexHome });
      return;
    }
    if (method === 'skills/list') {
      respond(frame.id, {
        data: [
          {
            cwd: null,
            skills: [
              {
                name: 'tdd',
                description: 'Write a failing test before implementation.',
                scope: 'user',
                enabled: true,
                path: path.join(
                  process.env.CODEX_HOME || path.join(os.homedir(), '.codex'),
                  'skills',
                  'tdd',
                  'SKILL.md'
                ),
              },
            ],
          },
        ],
      });
      return;
    }
    if (method === 'model/list') {
      const state = JSON.parse(fs.readFileSync(modelStatePath, 'utf8'));
      if (state.mode === 'empty') {
        respond(frame.id, { data: [], nextCursor: null });
        return;
      }
      const sixEfforts = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'].map(
        (reasoningEffort) => ({ reasoningEffort })
      );
      const fourEfforts = ['low', 'medium', 'high', 'xhigh'].map((reasoningEffort) => ({
        reasoningEffort,
      }));
      respond(frame.id, {
        data: [
          {
            id: 'gpt-6-astra',
            displayName: 'GPT-6 Astra',
            description: 'Flagship coding model.',
            supportedReasoningEfforts: sixEfforts,
            defaultReasoningEffort: 'high',
            serviceTiers: [
              { id: 'priority', name: 'Fast', description: 'Lower-latency processing.' },
            ],
            supportsPersonality: false,
            isDefault: true,
          },
          {
            id: 'gpt-5.6-sol',
            displayName: 'GPT-5.6 Sol',
            supportedReasoningEfforts: sixEfforts,
            defaultReasoningEffort: 'high',
            serviceTiers: [
              { id: 'priority', name: 'Fast', description: 'Lower-latency processing.' },
            ],
            supportsPersonality: false,
          },
          {
            id: 'gpt-5.6-terra',
            displayName: 'GPT-5.6 Terra',
            supportedReasoningEfforts: sixEfforts,
            defaultReasoningEffort: 'medium',
            serviceTiers: [
              { id: 'priority', name: 'Fast', description: 'Lower-latency processing.' },
            ],
            supportsPersonality: false,
          },
          {
            id: 'gpt-5.6-luna',
            displayName: 'GPT-5.6 Luna',
            supportedReasoningEfforts: fourEfforts.concat({ reasoningEffort: 'max' }),
            defaultReasoningEffort: 'medium',
            serviceTiers: [
              { id: 'priority', name: 'Fast', description: 'Lower-latency processing.' },
            ],
            supportsPersonality: false,
          },
          {
            id: 'gpt-5.5',
            displayName: 'GPT-5.5',
            supportedReasoningEfforts: fourEfforts,
            defaultReasoningEffort: 'high',
            serviceTiers: [
              { id: 'priority', name: 'Fast', description: 'Lower-latency processing.' },
            ],
            supportsPersonality: true,
          },
          {
            id: 'gpt-5.4-mini',
            displayName: 'GPT-5.4 mini',
            supportedReasoningEfforts: fourEfforts,
            defaultReasoningEffort: 'medium',
            supportsPersonality: true,
          },
          {
            id: 'gpt-5.3-codex-spark',
            displayName: 'GPT-5.3 Codex Spark',
            supportedReasoningEfforts: fourEfforts,
            defaultReasoningEffort: 'medium',
            supportsPersonality: true,
          },
          {
            id: 'gpt-internal-hidden',
            displayName: 'Internal hidden model',
            supportedReasoningEfforts: sixEfforts,
            hidden: true,
          },
        ],
        nextCursor: null,
      });
      return;
    }
    if (method === 'plugin/list') {
      respond(frame.id, {
        marketplaces: [
          {
            name: 'local',
            plugins: [
              {
                id: 'lab-tools',
                name: 'Genomics tools',
                installed: true,
                localVersion: '1.2.3',
                version: '1.3.0',
                installPolicy: 'AVAILABLE',
                availability: 'AVAILABLE',
                authPolicy: 'ON_USE',
              },
              {
                id: 'sequence-search',
                name: 'Sequence search',
                installed: false,
                localVersion: null,
                version: '2.0.0',
                installPolicy: 'AVAILABLE',
                availability: 'AVAILABLE',
                authPolicy: 'ON_USE',
              },
            ],
          },
        ],
      });
      return;
    }
    if (method === 'plugin/read') {
      respond(frame.id, {
        plugin: {
          description: 'Analyzes genomic sequencing records.',
          skills: [{ name: 'review', description: 'Review a record.', enabled: true }],
          hooks: [{ key: 'after', eventName: 'afterTool' }],
          apps: [{ id: 'lims', name: 'LIMS', description: null }],
          mcpServers: ['lab-server'],
          scheduledTasks: [],
        },
      });
      return;
    }
    if (method === 'plugin/install') {
      fs.appendFileSync(operationsPath, JSON.stringify({ method, params }) + '\n');
      respond(frame.id, { authPolicy: 'ON_USE', appsNeedingAuth: [] });
      return;
    }
    if (method === 'thread/list') {
      respond(frame.id, {
        data: [{ id: 'provider-session-1', name: 'Provider session fixture' }],
      });
      return;
    }
    if (method === 'account/read') {
      respond(frame.id, {
        account: { type: 'chatgpt', email: null, planType: 'plus' },
        requiresOpenaiAuth: true,
      });
      return;
    }
    if (method === 'config/read') {
      respond(frame.id, {
        config: { model_provider: 'openai', service_tier: null },
        origins: {},
        layers: null,
      });
      return;
    }
    if (method === 'memory/reset' || method === 'plugin/uninstall') {
      fs.appendFileSync(operationsPath, JSON.stringify({ method, params }) + '\n');
      respond(frame.id, {});
      return;
    }
    if (method === 'thread/start' || method === 'thread/resume') {
      threadMethod = method;
      developerInstructions =
        typeof params.developerInstructions === 'string' ? params.developerInstructions : '';
      config = params.config ?? {};
      model = typeof params.model === 'string' ? params.model : null;
      serviceTier = typeof params.serviceTier === 'string' ? params.serviceTier : null;
      personality = typeof params.personality === 'string' ? params.personality : null;
      threadId = typeof params.threadId === 'string' ? params.threadId : 'e2e2565-provider-thread';
      respond(frame.id, { thread: { id: threadId }, modelProvider: 'openai', serviceTier });
      return;
    }
    if (method === 'mcpServerStatus/list') {
      void (async () => {
        const settings = config as {
          mcp_servers?: { dnaforge?: { env?: Record<string, string> } };
        };
        const env = settings.mcp_servers?.dnaforge?.env;
        if (!env) throw new Error('The native MCP launch config is missing.');
        const response = await fetch(`${env.DNAFORGE_API_URL}/mcp/discover`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-DNAForge-Session': env.DNAFORGE_MCP_SESSION_TOKEN,
            'X-DNAForge-Agent-Identity': env.DNAFORGE_MCP_AGENT_IDENTITY,
            'X-DNAForge-Agent-Capabilities': env.DNAFORGE_MCP_GRANT_CAPABILITIES,
          },
          body: JSON.stringify({ clientInfo: { name: 'e2e3341-provider-fixture', version: '1' } }),
          signal: AbortSignal.timeout(20_000),
        });
        const body = (await response.json()) as { tools?: Array<{ name: string }> };
        if (!response.ok || !Array.isArray(body.tools))
          throw new Error(`Native tool discovery failed (${response.status}).`);
        respond(frame.id, {
          data: [
            {
              name: 'dnaforge',
              tools: Object.fromEntries(body.tools.map((tool) => [tool.name, tool])),
            },
          ],
          nextCursor: null,
        });
      })().catch((error) =>
        send({ id: frame.id, error: { code: -32000, message: String(error) } })
      );
      return;
    }
    if (method === 'turn/start') {
      const input = Array.isArray(params.input) ? params.input : [];
      const first = input[0] as { text?: unknown } | undefined;
      const prompt = typeof first?.text === 'string' ? first.text : '';
      const effort = typeof params.effort === 'string' ? params.effort : null;
      fs.appendFileSync(
        invocationsPath,
        JSON.stringify({
          prompt,
          developerInstructions,
          threadMethod,
          threadId,
          config,
          model,
          effort,
          serviceTier,
          personality,
          startupArgs,
        }) + '\n'
      );
      respond(frame.id, { turn: { id: 'e2e2565-turn' } });
      const state = JSON.parse(fs.readFileSync(modelStatePath, 'utf8'));
      if (state.mode === 'stream-until-stop') {
        setImmediate(() =>
          send({
            method: 'item/completed',
            params: {
              item: {
                id: 'partial-answer',
                type: 'agentMessage',
                text: 'Partial response retained before Stop. Some models are not supported with a ChatGPT account.',
              },
            },
          })
        );
        return;
      }
      const settings = config as {
        mcp_servers?: { dnaforge?: { enabled?: boolean; env?: Record<string, string> } };
      } | null;
      const ownedServer = settings?.mcp_servers?.dnaforge;
      const hasMcpLaunch =
        ownedServer?.enabled !== false &&
        typeof ownedServer?.env?.DNAFORGE_MCP_SESSION_TOKEN === 'string' &&
        ownedServer.env.DNAFORGE_MCP_SESSION_TOKEN.length > 0;
      if (agentJobProbe && hasMcpLaunch && prompt.includes(agentJobProbePrompt)) {
        setImmediate(() => void runAgentJobProbe(prompt));
        return;
      }
      const answer = developerInstructions.includes('top-level value is an object')
        ? prompt.includes('deliberately invalid')
          ? '{"answer":'
          : structuredAnswer
        : developerInstructions.includes('DNAForge memory')
          ? memoryAnswer
          : commandAnswer;
      setImmediate(() => {
        const response = hasMcpLaunch
          ? responses.find((candidate) => prompt.includes(candidate.includes))
          : undefined;
        if (response?.error) {
          send({
            method: 'turn/completed',
            params: {
              turn: { id: 'e2e2565-turn', status: 'failed', error: { message: response.error } },
            },
          });
          return;
        }
        completeTurn(response?.answer ?? answer);
      });
      return;
    }
    if (method === 'turn/interrupt') {
      respond(frame.id, {});
      send({
        method: 'turn/completed',
        params: { turn: { id: 'e2e2565-turn', status: 'interrupted' } },
      });
      return;
    }
    respond(frame.id, {});
  });
}

export function createCapabilityCodexFixture(
  options: {
    commandAnswer?: string;
    memoryAnswer?: string;
    structuredAnswer?: string;
    agentJobProbe?: boolean;
    responses?: CodexFixtureResponse[];
    mcpServerNames?: readonly string[];
  } = {}
): {
  executablePath: string;
  codexHomeDirectory: string;
  invocationsPath: string;
  setModelState(mode: 'complete' | 'empty' | 'stream-until-stop'): void;
  readInvocations(): CapabilityCodexInvocation[];
  readOperations(): Array<{ method: string; params: Record<string, unknown> }>;
  resetRecords(): void;
  cleanup(): void;
} {
  const rootDir = mkdtempSync(join(tmpdir(), 'e2e2565-capability-codex-'));
  const executablePath = join(rootDir, 'codex');
  const codexHomeDirectory = join(rootDir, 'codex-home');
  const recordsDirectory = join(codexHomeDirectory, 'e2e-records');
  const invocationsPath = join(recordsDirectory, 'invocations.jsonl');
  const operationsPath = join(recordsDirectory, 'operations.jsonl');
  const modelStatePath = join(rootDir, 'model-state.json');
  writeFileSync(modelStatePath, JSON.stringify({ mode: 'complete' }));
  const commandAnswer = options.commandAnswer ?? 'E2E2565_CUSTOM_COMMAND_APPLIED';
  const memoryAnswer = options.memoryAnswer ?? 'E2E2565_MEMORY_APPLIED';
  const structuredAnswer = options.structuredAnswer ?? '{"answer":42,"units":"bp"}';
  const agentJobProbe = options.agentJobProbe ?? false;
  mkdirSync(recordsDirectory, { recursive: true });
  writeFileSync(
    executablePath,
    [
      '#!/usr/bin/env node',
      '(' + fakeCodexProgram.toString() + ')(',
      JSON.stringify(invocationsPath) + ',',
      JSON.stringify(operationsPath) + ',',
      JSON.stringify(commandAnswer) + ',',
      JSON.stringify(memoryAnswer) + ',',
      JSON.stringify(structuredAnswer) + ',',
      JSON.stringify(agentJobProbe) + ',',
      JSON.stringify(AGENT_JOB_PROBE_PROMPT) + ',',
      JSON.stringify(modelStatePath) + ',',
      JSON.stringify(options.responses ?? []) + ',',
      JSON.stringify(options.mcpServerNames ?? []),
      ');',
      '',
    ].join('\n')
  );
  chmodSync(executablePath, 0o755);

  return {
    executablePath,
    codexHomeDirectory,
    invocationsPath,
    setModelState: (mode) => writeFileSync(modelStatePath, JSON.stringify({ mode })),
    readInvocations: () => {
      if (!existsSync(invocationsPath)) return [];
      return readFileSync(invocationsPath, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as CapabilityCodexInvocation);
    },
    readOperations: () => {
      if (!existsSync(operationsPath)) return [];
      return readFileSync(operationsPath, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line) as { method: string; params: Record<string, unknown> });
    },
    resetRecords: () => {
      rmSync(invocationsPath, { force: true });
      rmSync(operationsPath, { force: true });
    },
    cleanup: () => rmSync(rootDir, { recursive: true, force: true }),
  };
}
