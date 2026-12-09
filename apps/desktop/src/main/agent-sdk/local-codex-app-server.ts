import type { NativeTurnFailure } from '../../shared/native-turn-failure';
import { codexCompletedTool, codexTurnError } from './native-provider-error';
import { execFile, spawn as defaultSpawn } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import {
  AppServerSupervisor,
  type IncomingServerRequest,
  type SupervisedChild,
  type SupervisorTerminationReason,
} from './local-codex-supervisor';
import {
  ANSWERABLE_SERVER_REQUESTS,
  LOCAL_CODEX_PROTOCOL,
  REFUSED_SERVER_REQUESTS,
  type LocalCodexApprovalsReviewer,
  type LocalCodexAskForApproval,
  type LocalCodexInitializeParams,
  type LocalCodexListMcpServerStatusParams,
  type LocalCodexMcpServerElicitationRequestParams,
  type LocalCodexPersonality,
  type LocalCodexReasoningEffort,
  type LocalCodexSandboxMode,
  type LocalCodexSandboxPolicy,
  type LocalCodexThreadConfig,
  type LocalCodexThreadResumeParams,
  type LocalCodexThreadStartParams,
  type LocalCodexToolRequestUserInputParams,
  type LocalCodexTurnStartParams,
} from './local-codex-protocol';
import {
  answerCodexMcpElicitation,
  answerCodexRequestUserInput,
  answerCodexServerApproval,
  type RequestAgentUserInput,
} from './agent-user-input-adapters';
import { nodeAwareSpawn } from './cli-layout';
import { codexCliEnv } from './subprocess-env';
import { DNAFORGE_MCP_SERVER_NAME } from './cli-mcp';
import { CODEX_APP_MCP_FEATURES } from './codex-mcp-session-config';
import { codexProfile, type ResolvedAgentPermissions } from '../../shared/agent-permissions';
import type { ApprovalMemory } from './approval-memory';
import type { AgentProviderInputLimit } from '../../shared/agent-runtime-ipc';
import { isProviderContextError } from './provider-input-limit';
import type { ApprovalRoot } from './approval-rules';

export const LOCAL_CODEX_MAX_FRAME_BYTES = 16 * 1024 * 1024;

export interface LocalCodexAppServer {
  supervisor: AppServerSupervisor;
  runtimeDir: string;
  protocol: LocalCodexProtocol;
  dispose(): Promise<void>;
}

type SpawnLocalAppServer = (
  command: string,
  args: readonly string[],
  options: { cwd: string; env: NodeJS.ProcessEnv; stdio: 'pipe' }
) => SupervisedChild;

export interface LocalCodexProtocol {
  client: string[];
  server: string[];
  notification: string[];
}

const REQUIRED_LOCAL_CODEX_CLIENT_METHODS = LOCAL_CODEX_PROTOCOL.requiredClientMethods;
const REQUIRED_LOCAL_CODEX_SERVER_METHODS = LOCAL_CODEX_PROTOCOL.requiredServerMethods;

export function validateLocalCodexProtocol(protocol: LocalCodexProtocol): LocalCodexProtocol {
  const missingClient = REQUIRED_LOCAL_CODEX_CLIENT_METHODS.filter(
    (method) => !protocol.client.includes(method)
  );
  const missingServer = REQUIRED_LOCAL_CODEX_SERVER_METHODS.filter(
    (method) => !protocol.server.includes(method)
  );
  const undecidedServer = protocol.server.filter(
    (method) =>
      !ANSWERABLE_SERVER_REQUESTS.includes(method) &&
      !Object.hasOwn(REFUSED_SERVER_REQUESTS, method)
  );
  if (missingClient.length || missingServer.length || undecidedServer.length) {
    throw new Error(
      [
        missingClient.length ? `missing client methods: ${missingClient.join(', ')}` : null,
        missingServer.length ? `missing interaction methods: ${missingServer.join(', ')}` : null,
        undecidedServer.length ? `undecided server requests: ${undecidedServer.join(', ')}` : null,
      ]
        .filter(Boolean)
        .join('; ')
    );
  }
  return protocol;
}

function declaredMethods(schema: unknown): string[] {
  const root = record(schema);
  const variants = Array.isArray(root?.oneOf) ? root.oneOf : [];
  return [
    ...new Set(
      variants.flatMap((variant) => {
        const properties = record(record(variant)?.properties);
        const method = record(properties?.method);
        if (Array.isArray(method?.enum)) {
          return method.enum.filter((value): value is string => typeof value === 'string');
        }
        return typeof method?.const === 'string' ? [method.const] : [];
      })
    ),
  ].sort();
}

function execFileBounded(
  file: string,
  args: string[],
  options: { cwd: string; env: NodeJS.ProcessEnv }
): Promise<void> {
  return new Promise((resolve, reject) => {
    execFile(file, args, { ...options, timeout: 10_000, maxBuffer: 2_000_000 }, (error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

const protocolByExecutable = new Map<string, Promise<LocalCodexProtocol>>();

async function discoverLocalCodexProtocol(
  executablePath: string,
  env: NodeJS.ProcessEnv,
  cwd: string
): Promise<LocalCodexProtocol> {
  const existing = protocolByExecutable.get(executablePath);
  if (existing) return existing;
  const work = (async () => {
    const out = mkdtempSync(path.join(tmpdir(), 'dnaforge-codex-protocol-'));
    try {
      const spawnable = nodeAwareSpawn(
        executablePath,
        ['app-server', 'generate-json-schema', '--out', out],
        env
      );
      await execFileBounded(spawnable.file, spawnable.args, { cwd, env: spawnable.env });
      return validateLocalCodexProtocol({
        client: declaredMethods(
          JSON.parse(readFileSync(path.join(out, 'ClientRequest.json'), 'utf8'))
        ),
        server: declaredMethods(
          JSON.parse(readFileSync(path.join(out, 'ServerRequest.json'), 'utf8'))
        ),
        notification: declaredMethods(
          JSON.parse(readFileSync(path.join(out, 'ServerNotification.json'), 'utf8'))
        ),
      });
    } finally {
      rmSync(out, { recursive: true, force: true });
    }
  })();
  protocolByExecutable.set(executablePath, work);
  try {
    return await work;
  } catch (cause) {
    protocolByExecutable.delete(executablePath);
    throw cause;
  }
}

function sameDirectory(reported: unknown, expected: string): boolean {
  if (typeof reported !== 'string' || reported.length === 0) return false;
  try {
    return realpathSync(reported) === realpathSync(expected);
  } catch {
    return false;
  }
}

export async function launchLocalCodexAppServer(options: {
  binaryPath: string;
  rootDir: string;
  molecularTrialAuthor?: true;
  hostEnv?: NodeJS.ProcessEnv;
  spawn?: SpawnLocalAppServer;
  requestTimeoutMs?: number;
}): Promise<LocalCodexAppServer> {
  mkdirSync(options.rootDir, { recursive: true, mode: 0o700 });
  const runtimeDir = mkdtempSync(path.join(options.rootDir, 'local-codex-app-server-'));
  const env = codexCliEnv(options.hostEnv);
  let supervisor: AppServerSupervisor | null = null;
  let disposal: Promise<void> | null = null;
  const dispose = (): Promise<void> => {
    if (disposal) return disposal;
    disposal = (async () => {
      try {
        await supervisor?.shutdownAndWait();
      } finally {
        rmSync(runtimeDir, { recursive: true, force: true });
      }
    })();
    return disposal;
  };

  try {
    const executablePath = realpathSync(options.binaryPath);
    const protocol = await discoverLocalCodexProtocol(executablePath, env, runtimeDir);
    const startupOverrides = options.molecularTrialAuthor
      ? Object.entries(FRESH_MOLECULAR_AUTHOR_CONFIG).flatMap(([key, value]) =>
          key === 'features'
            ? Object.entries(FRESH_MOLECULAR_AUTHOR_CONFIG.features).flatMap(
                ([feature, enabled]) => ['-c', `features.${feature}=${enabled}`]
              )
            : ['-c', `${key}=${JSON.stringify(value)}`]
        )
      : [];
    const featureArgs = Object.entries(CODEX_APP_MCP_FEATURES).flatMap(([name, enabled]) => [
      '-c',
      `features.${name}=${String(enabled)}`,
    ]);
    const spawnable = nodeAwareSpawn(
      executablePath,
      [...featureArgs, 'app-server', ...startupOverrides],
      env
    );
    const child = (options.spawn ?? defaultSpawn)(spawnable.file, spawnable.args, {
      cwd: runtimeDir,
      env: spawnable.env,
      stdio: 'pipe',
    });
    child.stderr?.on('data', () => undefined);
    supervisor = new AppServerSupervisor({
      child,
      maxFrameBytes: LOCAL_CODEX_MAX_FRAME_BYTES,
      allowedNotifications: protocol.notification,
      answerableRequests: ANSWERABLE_SERVER_REQUESTS,
      refusedRequests: REFUSED_SERVER_REQUESTS,
      requestTimeoutMs: options.requestTimeoutMs ?? 120_000,
    });
    child.on('exit', () => {
      void dispose().catch((error: unknown) => {
        console.error('[agent-sdk] Failed to dispose the local Codex App Server:', error);
      });
    });

    const initialized = (await supervisor.request('initialize', {
      clientInfo: { name: 'dnaforge-local', title: 'DNAForge', version: '1' },
      capabilities: {
        experimentalApi: true,
        requestAttestation: false,
        mcpServerOpenaiFormElicitation: false,
        optOutNotificationMethods: [],
        extensions: {},
      },
    } satisfies LocalCodexInitializeParams)) as { codexHome?: unknown } | null;
    const expectedCodexHome = env.CODEX_HOME?.trim() || path.join(homedir(), '.codex');
    if (!initialized || !sameDirectory(initialized.codexHome, expectedCodexHome)) {
      throw new Error('The Codex App Server did not confirm the installed CLI credential home.');
    }
    return { supervisor, runtimeDir, protocol, dispose };
  } catch (cause) {
    await dispose();
    throw cause;
  }
}

export interface LocalCodexAppServerTransport {
  request(method: string, params?: unknown): Promise<unknown>;
  onNotification(listener: (notification: { method: string; params: unknown }) => void): void;
  onServerRequest(listener: (request: IncomingServerRequest) => void): void;
  onExit(listener: (reason?: SupervisorTerminationReason | null) => void): void;
  interrupt(): void;
}

export interface LocalCodexAppServerTurnResult extends TerminalResult {
  confirmedFinalReply?: boolean;
  text: string;
  threadId: string;
  turnId: string | null;
  completedTool?: true;
}

export const FRESH_MOLECULAR_AUTHOR_CONFIG = {
  project_doc_max_bytes: 0,
  project_doc_fallback_filenames: [],
  web_search: 'disabled',
  features: {
    shell_tool: false,
    unified_exec: false,
    view_image: false,
    code_mode: false,
    code_mode_host: true,
    multi_agent: false,
    multi_agent_v2: false,
    request_permissions_tool: false,
    artifact: false,
    apps: false,
    enable_mcp_apps: false,
    hooks: false,
    memories: false,
    external_agent_memory_import: false,
    plugins: false,
    recommended_plugins: false,
    remote_plugin: false,
    plugin_sharing: false,
    computer_use: false,
    browser_use: false,
    in_app_browser: false,
    skill_mcp_dependency_install: false,
    skill_search: false,
    skip_host_skill_discovery: true,
  },
} as const;

export async function freshMolecularAuthorConfig(
  transport: Pick<LocalCodexAppServerTransport, 'request'>,
  cwd: string,
  supplied: LocalCodexThreadConfig
): Promise<LocalCodexThreadConfig> {
  const suppliedServers = supplied.mcp_servers;
  const dnaforge =
    suppliedServers && typeof suppliedServers === 'object' && !Array.isArray(suppliedServers)
      ? suppliedServers.dnaforge
      : undefined;
  if (!dnaforge || typeof dnaforge !== 'object' || Array.isArray(dnaforge))
    throw new Error('Fresh protein authors require the scoped DNAForge MCP server.');
  const resolved = record(await transport.request('config/read', { cwd, includeLayers: false }));
  const config = record(resolved?.config);
  if (!config) throw new Error('Codex did not provide its resolved configuration.');
  for (const key of [
    'model_instructions_file',
    'experimental_compact_prompt_file',
    'compact_prompt',
    'instructions',
  ])
    if (config[key])
      throw new Error(
        'Fresh protein authors cannot load external instruction or compaction files.'
      );
  const inheritedServers = record(config.mcp_servers) ?? {};
  return {
    ...supplied,
    ...FRESH_MOLECULAR_AUTHOR_CONFIG,
    project_doc_fallback_filenames: [
      ...FRESH_MOLECULAR_AUTHOR_CONFIG.project_doc_fallback_filenames,
    ],
    features: { ...record(supplied.features), ...FRESH_MOLECULAR_AUTHOR_CONFIG.features },
    mcp_servers: {
      ...Object.fromEntries(
        Object.keys(inheritedServers)
          .filter((name) => name !== 'dnaforge')
          .map((name) => [name, { enabled: false }])
      ),
      dnaforge,
    },
    skills: { config: [] },
  };
}

interface TerminalResult {
  finalReply?: { turnId: string; text: string };
  providerInputLimit?: AgentProviderInputLimit;
  ok: boolean;
  failure?: NativeTurnFailure;
  error?: string;
}

function appServerExitMessage(reason?: SupervisorTerminationReason | null): string {
  if (!reason || reason === 'child_exit') return 'The Codex App Server exited.';
  const explanations: Record<Exclude<SupervisorTerminationReason, 'child_exit'>, string> = {
    shutdown: 'it was shut down',
    interrupted: 'a stop was requested',
    malformed_frame: 'it sent an invalid JSON message',
    oversized_frame: 'a response exceeded the transport message-size limit',
    forbidden_server_method: 'it attempted a forbidden server request',
    unknown_server_method: 'it sent an unrecognized server request',
    request_timeout: 'a response timed out',
  };
  return `DNAForge stopped the Codex App Server because ${explanations[reason]} (${reason}).`;
}

function nestedId(value: unknown, key: 'thread' | 'turn'): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const nested = (value as Record<string, unknown>)[key];
  if (!nested || typeof nested !== 'object' || Array.isArray(nested)) return null;
  const id = (nested as Record<string, unknown>).id;
  return typeof id === 'string' && id.length > 0 ? id : null;
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function codexFailure(value: unknown, fallback: string): TerminalResult {
  const error = record(value);
  const message = typeof error?.message === 'string' ? error.message : fallback;
  return {
    ok: false,
    error: message,
    failure: codexTurnError(value),
    ...(error?.codexErrorInfo === 'contextWindowExceeded' || isProviderContextError(message)
      ? { providerInputLimit: 'context-window' as const }
      : {}),
  };
}

export async function isCodexChatGptDefault(
  transport: Pick<LocalCodexAppServerTransport, 'request'>,
  cwd: string
): Promise<boolean> {
  const [accountResponse, configResponse] = await Promise.all([
    transport.request('account/read', { refreshToken: false }),
    transport.request('config/read', { cwd, includeLayers: false }),
  ]).catch(() => []);
  const account = record(record(accountResponse)?.account);
  const config = record(record(configResponse)?.config);
  const providers = record(config?.model_providers);
  return (
    account?.type === 'chatgpt' &&
    config !== null &&
    (config.model_provider === null || config.model_provider === 'openai') &&
    config.service_tier === null &&
    config.openai_base_url == null &&
    config.chatgpt_base_url == null &&
    (config.model_providers == null || (providers !== null && Object.keys(providers).length === 0))
  );
}

export function isDefaultCodexThread(result: unknown): boolean {
  const thread = record(result);
  return thread?.modelProvider === 'openai' && thread.serviceTier === null;
}

function itemAgentText(params: unknown): string | null {
  const item = record(record(params)?.item);
  return item?.type === 'agentMessage' && typeof item.text === 'string' ? item.text : null;
}

const CODEX_ITEM_TYPES: Readonly<Record<string, string>> = {
  agentMessage: 'agent_message',
  commandExecution: 'command_execution',
  fileChange: 'file_change',
  mcpToolCall: 'mcp_tool_call',
  webSearch: 'web_search',
  plan: 'todo_list',
};

function sdkItem(value: unknown): unknown {
  const item = record(value);
  if (!item) return value;
  return {
    ...item,
    type: typeof item.type === 'string' ? (CODEX_ITEM_TYPES[item.type] ?? item.type) : item.type,
    status: item.status === 'inProgress' ? 'in_progress' : item.status,
  };
}

function codexPlanText(params: Record<string, unknown> | null): string {
  const explanation = typeof params?.explanation === 'string' ? params.explanation.trim() : '';
  const steps = Array.isArray(params?.plan)
    ? params.plan.flatMap((candidate) => {
        const step = record(candidate);
        if (!step || typeof step.step !== 'string') return [];
        const marker = step.status === 'completed' ? '✓' : step.status === 'inProgress' ? '→' : '○';
        return [`${marker} ${step.step}`];
      })
    : [];
  return [explanation, ...steps].filter(Boolean).join('\n');
}

export function appServerNotificationAsCodexSdkEvent(notification: {
  method: string;
  params: unknown;
}): unknown {
  const params = record(notification.params);
  if (notification.method === 'item/started' || notification.method === 'item/completed') {
    return {
      type: notification.method.replace('/', '.'),
      item: sdkItem(params?.item),
      appServer: notification,
    };
  }
  if (notification.method === 'turn/plan/updated') {
    return {
      type: 'item.updated',
      item: {
        id: typeof params?.turnId === 'string' ? `plan:${params.turnId}` : 'turn-plan',
        type: 'todo_list',
        text: codexPlanText(params),
        items: params?.plan,
      },
      appServer: notification,
    };
  }
  if (notification.method === 'item/plan/delta') {
    return {
      type: 'item.updated',
      item: {
        id: typeof params?.itemId === 'string' ? params.itemId : 'turn-plan',
        type: 'todo_list',
        text: typeof params?.delta === 'string' ? params.delta : '',
      },
      appServer: notification,
    };
  }
  if (notification.method === 'turn/completed') {
    const turn = record(params?.turn);
    return {
      type: turn?.status === 'failed' ? 'turn.failed' : 'turn.completed',
      ...(turn?.error ? { error: turn.error } : {}),
      appServer: notification,
    };
  }
  if (notification.method === 'turn/started') {
    return { type: 'turn.started', appServer: notification };
  }
  if (notification.method === 'error') {
    return { type: 'error', error: params?.error, appServer: notification };
  }
  return { type: notification.method.replaceAll('/', '.'), appServer: notification };
}

function inputParams(value: unknown): LocalCodexToolRequestUserInputParams {
  const params = record(value);
  if (!params || !Array.isArray(params.questions)) {
    throw new Error('Codex sent malformed request_user_input parameters.');
  }
  return value as LocalCodexToolRequestUserInputParams;
}

async function waitForThreadMcpTools(options: {
  transport: LocalCodexAppServerTransport;
  threadId: string;
  signal: AbortSignal;
  requiredTools: readonly string[];
  startupFailure: () => string | null;
}): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    options.signal.throwIfAborted();
    const failure = options.startupFailure();
    if (failure) throw new Error(failure);
    let cursor: string | null = null;
    for (let page = 0; page < 20; page++) {
      options.signal.throwIfAborted();
      let timer: ReturnType<typeof setTimeout> | undefined;
      let abort: (() => void) | undefined;
      const inventory = await Promise.race([
        options.transport.request('mcpServerStatus/list', {
          threadId: options.threadId,
          cursor,
          detail: 'toolsAndAuthOnly',
          limit: 100,
        } satisfies LocalCodexListMcpServerStatusParams),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('DNAForge tools did not become ready in the agent runtime.')),
            Math.max(1, deadline - Date.now())
          );
          abort = () => reject(new Error('Stop requested.'));
          if (options.signal.aborted) abort();
          else options.signal.addEventListener('abort', abort, { once: true });
        }),
      ]).finally(() => {
        clearTimeout(timer);
        if (abort) options.signal.removeEventListener('abort', abort);
      });
      options.signal.throwIfAborted();
      const currentFailure = options.startupFailure();
      if (currentFailure) throw new Error(currentFailure);
      const response = record(inventory);
      if (!Array.isArray(response?.data))
        throw new Error('The agent runtime returned an invalid DNAForge tool inventory.');
      const server = response.data
        .map(record)
        .find((item) => item?.name === DNAFORGE_MCP_SERVER_NAME);
      const tools = record(server?.tools);
      const names = new Set(
        Object.values(tools ?? {}).flatMap((tool) => {
          const name = record(tool)?.name;
          return typeof name === 'string' ? [name] : [];
        })
      );
      if (names.size && options.requiredTools.every((name) => names.has(name))) return;
      cursor = typeof response.nextCursor === 'string' ? response.nextCursor : null;
      if (!cursor) break;
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('DNAForge tools did not become ready in the agent runtime.');
}

type ThreadConfig = LocalCodexThreadConfig;

function threadPermissionParams(
  config: ThreadConfig,
  permissions: ResolvedAgentPermissions | undefined,
  molecularTrialAuthor: true | undefined,
  appSupervised: boolean
): {
  config: ThreadConfig;
  approvalPolicy?: LocalCodexAskForApproval;
  approvalsReviewer?: LocalCodexApprovalsReviewer;
  sandbox?: LocalCodexSandboxMode;
} {
  if (molecularTrialAuthor) return { config, approvalPolicy: 'never', sandbox: 'read-only' };
  if (appSupervised) {
    return {
      config: { ...config, web_search: 'disabled' },
      approvalPolicy: 'never',
      sandbox: 'read-only',
    };
  }
  if (!permissions) return { config, approvalPolicy: 'on-request', sandbox: 'workspace-write' };
  return {
    config: { ...config, default_permissions: codexProfile(permissions.codex) },
    ...(permissions.codexApproval
      ? { approvalPolicy: permissions.codexApproval as LocalCodexAskForApproval }
      : {}),
    ...(permissions.codexReviewer
      ? {
          approvalsReviewer: permissions.codexReviewer as LocalCodexApprovalsReviewer,
        }
      : {}),
  };
}

function turnSandboxPolicy(options: {
  cwd: string;
  writableRoots?: readonly string[];
  permissions?: ResolvedAgentPermissions;
  permissionMode?: 'app-supervised' | 'native-cli';
  molecularTrialAuthor?: true;
}): LocalCodexSandboxPolicy | null {
  if (options.molecularTrialAuthor) return null;
  if (options.permissionMode === 'app-supervised')
    return { type: 'readOnly', networkAccess: false };
  if (options.permissions && codexProfile(options.permissions.codex) !== ':workspace') return null;
  if (!options.writableRoots?.length) return null;
  return {
    type: 'workspaceWrite',
    writableRoots: [...new Set([options.cwd, ...options.writableRoots])],
    networkAccess: false,
    excludeTmpdirEnvVar: false,
    excludeSlashTmp: false,
  };
}

export async function runLocalCodexAppServerTurn(options: {
  transport: LocalCodexAppServerTransport;
  message: string;
  cwd: string;
  writableRoots?: readonly string[];
  permissionMode?: 'app-supervised' | 'native-cli';
  permissions?: ResolvedAgentPermissions;
  approvalMemory?: ApprovalMemory | null;
  approvalRoots?: readonly ApprovalRoot[];
  conversationId: string | null;
  providerConversationId?: string;
  model?: string;
  effort?: LocalCodexReasoningEffort | null;
  serviceTier?: string | null;
  personality?: LocalCodexPersonality | null;
  config: LocalCodexThreadConfig;
  requiredMcpTools?: readonly string[];
  molecularTrialAuthor?: true;
  developerInstructions?: string;
  requestUserInput?: RequestAgentUserInput;
  signal: AbortSignal;
  onNotification?: (notification: { method: string; params: unknown }) => void;
}): Promise<LocalCodexAppServerTurnResult> {
  if (options.molecularTrialAuthor && options.providerConversationId)
    throw new Error('Fresh protein authors cannot resume a previous Codex thread.');
  let threadId = options.providerConversationId ?? null;
  let turnId: string | null = null;
  let deltaText = '';
  let completedText: string | null = null;
  const finalItems = new Map<string, string | null>();
  let completedTool = false;
  let settle: ((result: TerminalResult) => void) | null = null;
  const terminal = new Promise<TerminalResult>((resolve) => {
    settle = resolve;
  });
  const finish = (result: TerminalResult): void => {
    const resolve = settle;
    settle = null;
    resolve?.(result);
  };
  const pendingRequests = new Set<Promise<void>>();
  let mcpStartupFailure: string | null = null;

  options.transport.onNotification((notification) => {
    options.onNotification?.(notification);
    const params = record(notification.params);
    if (
      notification.method === 'mcpServer/startupStatus/updated' &&
      threadId !== null &&
      params?.threadId === threadId &&
      params?.name === DNAFORGE_MCP_SERVER_NAME &&
      (params.status === 'failed' || params.status === 'cancelled')
    )
      mcpStartupFailure = 'The DNAForge tool companion failed to start in the agent runtime.';
    const notifiedTurnId = nestedId(notification.params, 'turn');
    if (notifiedTurnId) turnId = notifiedTurnId;
    if (notification.method === 'item/agentMessage/delta' && typeof params?.delta === 'string') {
      deltaText += params.delta;
      return;
    }
    if (notification.method === 'item/completed') {
      completedTool ||= codexCompletedTool(sdkItem(params?.item));
      const text = itemAgentText(notification.params);
      completedText = text ?? completedText;
      if (
        text &&
        params?.threadId === threadId &&
        typeof params.turnId === 'string' &&
        record(params.item)?.phase === 'final_answer'
      ) {
        finalItems.set(params.turnId, finalItems.has(params.turnId) ? null : text);
      }
      return;
    }
    if (notification.method === 'error' && params?.willRetry !== true) {
      finish(codexFailure(params?.error, 'The Codex App Server failed.'));

      return;
    }
    if (notification.method !== 'turn/completed') return;
    const turn = record(params?.turn);
    if (
      turn?.status === 'completed' &&
      params?.threadId === threadId &&
      typeof turn.id === 'string' &&
      !turn.error
    ) {
      const items = Array.isArray(turn.items) ? turn.items.map(record) : [];
      const replies = items.filter(
        (item) => item?.type === 'agentMessage' && item.phase === 'final_answer'
      );
      const standalone = finalItems.get(turn.id);
      const text =
        replies.length === 1 ? replies[0]?.text : replies.length === 0 ? standalone : null;
      const confirmed =
        typeof text === 'string' && (standalone === undefined || standalone === text);
      finish({
        ok: true,
        ...(confirmed ? { finalReply: { turnId: turn.id, text } } : {}),
      });
    } else if (turn?.status === 'completed') finish({ ok: true });
    else if (turn?.status === 'interrupted')
      finish({
        ok: false,
        error: 'Stop requested.',
        failure: { reason: 'provider_cancelled', stage: 'provider_stream' },
      });
    else finish(codexFailure(turn?.error, 'The Codex turn failed.'));
  });

  options.transport.onServerRequest((request) => {
    const work = (async () => {
      try {
        if (options.signal.aborted) {
          request.refuse('The turn was stopped.');
          return;
        }
        if (request.method === 'item/tool/requestUserInput') {
          if (!options.requestUserInput) {
            request.refuse('Interactive user input is unavailable for this turn.');
            return;
          }
          request.respond(
            await answerCodexRequestUserInput({
              params: inputParams(request.params),
              conversationId: options.conversationId,
              signal: options.signal,
              requestUserInput: options.requestUserInput,
            })
          );
          return;
        }
        if (request.method === 'mcpServer/elicitation/request') {
          if (!options.requestUserInput) {
            request.refuse('Interactive MCP elicitation is unavailable for this turn.');
            return;
          }
          request.respond(
            await answerCodexMcpElicitation({
              params: request.params as LocalCodexMcpServerElicitationRequestParams,
              conversationId: options.conversationId,
              signal: options.signal,
              requestUserInput: options.requestUserInput,
            })
          );
          return;
        }
        if (
          request.method === 'item/commandExecution/requestApproval' ||
          request.method === 'item/fileChange/requestApproval' ||
          request.method === 'item/permissions/requestApproval'
        ) {
          if (options.molecularTrialAuthor) {
            request.refuse('Fresh protein authors cannot request native host permissions.');
            return;
          }
          if (!options.requestUserInput) {
            request.refuse('Interactive approval requests are unavailable for this turn.');
            return;
          }
          const response = await answerCodexServerApproval({
            method: request.method,
            params: request.params as Parameters<typeof answerCodexServerApproval>[0]['params'],
            conversationId: options.conversationId,
            signal: options.signal,
            requestUserInput: options.requestUserInput,
            approvalMemory: options.approvalMemory ?? null,
            approvalRoots: options.approvalRoots ?? [],
          });
          if (response === null) request.refuse('The user denied the requested permissions.');
          else request.respond(response);
          return;
        }
        request.refuse(`DNAForge does not handle ${request.method}.`);
      } catch (cause) {
        request.refuse(cause instanceof Error ? cause.message : 'The interaction failed.');
      }
    })();
    pendingRequests.add(work);
    void work.finally(() => pendingRequests.delete(work));
  });
  options.transport.onExit((reason) => {
    const stage = turnId ? 'provider_stream' : 'provider_start';
    const failure: NativeTurnFailure = {
      reason:
        reason === 'child_exit'
          ? 'process_exit'
          : reason === 'request_timeout'
            ? 'provider_timeout'
            : 'unknown',
      stage,
    };
    finish({ ok: false, error: appServerExitMessage(reason), failure });
  });

  const abort = (): void => options.transport.interrupt();
  if (options.signal.aborted) abort();
  else options.signal.addEventListener('abort', abort, { once: true });

  try {
    const config = options.molecularTrialAuthor
      ? await freshMolecularAuthorConfig(options.transport, options.cwd, options.config)
      : options.config;
    const threadParams = {
      cwd: options.cwd,
      ...threadPermissionParams(
        config,
        options.permissions,
        options.molecularTrialAuthor,
        options.permissionMode === 'app-supervised'
      ),
      ...(options.developerInstructions !== undefined
        ? { developerInstructions: options.developerInstructions }
        : {}),
      ...(options.model ? { model: options.model } : {}),
      ...(options.serviceTier ? { serviceTier: options.serviceTier } : {}),
      ...(options.personality ? { personality: options.personality } : {}),
    };
    if (threadId) {
      const resumed = await options.transport.request('thread/resume', {
        threadId,
        excludeTurns: true,
        ...threadParams,
      } satisfies LocalCodexThreadResumeParams);
      threadId = nestedId(resumed, 'thread') ?? threadId;
    } else {
      const started = await options.transport.request('thread/start', {
        ...threadParams,
        ephemeral: options.molecularTrialAuthor === true,
        ...(options.molecularTrialAuthor ? { environments: [] } : {}),
      } satisfies LocalCodexThreadStartParams);
      if (options.molecularTrialAuthor) {
        const environments = record(record(started)?.thread)?.environments;
        if (!Array.isArray(environments) || environments.length !== 0)
          throw new Error('Codex did not confirm an environment-free protein author thread.');
      }
      threadId = nestedId(started, 'thread');
    }
    if (!threadId) throw new Error('The Codex App Server did not return a thread id.');

    const dnaforgeServer = record(record(options.config.mcp_servers)?.[DNAFORGE_MCP_SERVER_NAME]);
    if (dnaforgeServer && dnaforgeServer.enabled !== false)
      await waitForThreadMcpTools({
        transport: options.transport,
        threadId,
        signal: options.signal,
        requiredTools: options.requiredMcpTools ?? [],
        startupFailure: () => mcpStartupFailure,
      });
    if (options.molecularTrialAuthor) {
      let cursor: string | null = null;
      let dnaforgeFound = false;
      do {
        const page = record(
          await options.transport.request('mcpServerStatus/list', { threadId, cursor, limit: 100 })
        );
        if (!page || !Array.isArray(page.data))
          throw new Error('Codex did not provide its thread MCP catalog.');
        for (const candidate of page.data) {
          const server = record(candidate);
          const tools = record(server?.tools);
          const resources = server?.resources;
          const templates = server?.resourceTemplates;
          if (!tools || !Array.isArray(resources) || !Array.isArray(templates))
            throw new Error('Codex did not provide its complete thread MCP inventory.');
          if (server?.name === 'dnaforge') {
            dnaforgeFound = Object.keys(tools).length > 0;
          } else if (Object.keys(tools).length || resources.length || templates.length) {
            throw new Error('Fresh protein authors refuse inherited MCP tools and resources.');
          }
        }
        cursor = typeof page.nextCursor === 'string' ? page.nextCursor : null;
      } while (cursor);
      if (!dnaforgeFound) throw new Error('The scoped DNAForge MCP server is unavailable.');
    }

    const sandboxPolicy = turnSandboxPolicy(options);
    const started = await options.transport.request('turn/start', {
      threadId,
      input: [{ type: 'text', text: options.message, text_elements: [] }],
      ...(options.molecularTrialAuthor ? { environments: [] } : {}),
      ...(sandboxPolicy ? { sandboxPolicy } : {}),
      ...(options.effort ? { effort: options.effort } : {}),
    } satisfies LocalCodexTurnStartParams);
    turnId = nestedId(started, 'turn') ?? turnId;
    const outcome = await terminal;
    await Promise.allSettled([...pendingRequests]);
    const { finalReply, ...status } = outcome;
    const confirmedText =
      finalReply && finalReply.turnId === nestedId(started, 'turn') ? finalReply.text.trim() : '';
    return {
      ...status,
      ...(confirmedText ? { confirmedFinalReply: true } : {}),
      text: confirmedText || (completedText ?? deltaText).trim(),
      threadId,
      turnId,
      ...(completedTool ? { completedTool: true } : {}),
    };
  } finally {
    options.signal.removeEventListener('abort', abort);
  }
}
