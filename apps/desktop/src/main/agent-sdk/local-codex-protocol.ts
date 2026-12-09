type JsonValue =
  | number
  | string
  | boolean
  | Array<JsonValue>
  | { [key in string]?: JsonValue }
  | null;

export const ANSWERABLE_SERVER_REQUESTS: readonly string[] = [
  'item/tool/call',
  'item/tool/requestUserInput',
  'item/commandExecution/requestApproval',
  'item/fileChange/requestApproval',
  'item/permissions/requestApproval',
];

export const REFUSED_SERVER_REQUESTS: Readonly<Record<string, string>> = {
  execCommandApproval: 'this runtime never runs commands for the model',
  applyPatchApproval: 'patches are applied through the product tool surface, not the model',
  'mcpServer/elicitation/request': 'MCP servers are not exposed to the Hosted runtime',
  'account/chatgptAuthTokens/refresh':
    'this runtime authenticates through the Hosted gateway and holds no ChatGPT tokens',
  'attestation/generate': 'attestation is not part of the Hosted contract',
  'currentTime/read': 'this runtime does not answer clock reads for the model',
};

export const LOCAL_CODEX_PROTOCOL = {
  requiredClientMethods: [
    'initialize',
    'thread/start',
    'thread/resume',
    'turn/start',
    'turn/interrupt',
  ] as const,
  requiredServerMethods: [
    'item/tool/requestUserInput',
    'mcpServer/elicitation/request',
    'item/commandExecution/requestApproval',
    'item/fileChange/requestApproval',
    'item/permissions/requestApproval',
  ] as const,
  reviewedUpstreamMethods: {
    client: [
      'account/login/start',
      'account/logout',
      'account/read',
      'collaborationMode/list',
      'config/read',
      'initialize',
      'mcpServerStatus/list',
      'memory/reset',
      'plugin/list',
      'skills/list',
      'thread/fork',
      'thread/list',
      'thread/queue/add',
      'thread/resume',
      'thread/start',
      'turn/interrupt',
      'turn/start',
      'turn/steer',
    ] as const,
    server: [...ANSWERABLE_SERVER_REQUESTS, ...Object.keys(REFUSED_SERVER_REQUESTS)] as const,
    notification: [
      'error',
      'item/agentMessage/delta',
      'item/completed',
      'item/mcpToolCall/progress',
      'item/plan/delta',
      'item/reasoning/summaryTextDelta',
      'item/started',
      'mcpServer/startupStatus/updated',
      'thread/status/changed',
      'turn/completed',
      'turn/diff/updated',
      'turn/plan/updated',
      'turn/started',
      'warning',
    ] as const,
  },
} as const;

export type LocalCodexReasoningEffort = string;

export type LocalCodexPersonality = 'none' | 'friendly' | 'pragmatic';

export type LocalCodexAskForApproval =
  | 'untrusted'
  | 'on-request'
  | {
      granular: {
        sandbox_approval: boolean;
        rules: boolean;
        skill_approval: boolean;
        request_permissions: boolean;
        mcp_elicitations: boolean;
      };
    }
  | 'never';

export type LocalCodexApprovalsReviewer = 'user' | 'auto_review' | 'guardian_subagent';

export type LocalCodexSandboxMode = 'read-only' | 'workspace-write' | 'danger-full-access';

export type LocalCodexSandboxPolicy =
  | { type: 'dangerFullAccess' }
  | { type: 'readOnly'; networkAccess: boolean }
  | { type: 'externalSandbox'; networkAccess: 'restricted' | 'enabled' }
  | {
      type: 'workspaceWrite';
      writableRoots: string[];
      networkAccess: boolean;
      excludeTmpdirEnvVar: boolean;
      excludeSlashTmp: boolean;
    };

export type LocalCodexThreadConfig = { [key in string]?: JsonValue };

export interface LocalCodexInitializeParams {
  clientInfo: {
    name: string;
    title: string | null;
    version: string;
  };
  capabilities: {
    experimentalApi: boolean;
    requestAttestation: boolean;
    mcpServerOpenaiFormElicitation?: boolean;
    optOutNotificationMethods?: string[] | null;
    extensions?: { [key in string]?: JsonValue } | null;
  } | null;
}

export interface LocalCodexThreadStartParams {
  model?: string | null;
  modelProvider?: string | null;
  serviceTier?: string | null;
  cwd?: string | null;
  approvalPolicy?: LocalCodexAskForApproval | null;
  approvalsReviewer?: LocalCodexApprovalsReviewer | null;
  sandbox?: LocalCodexSandboxMode | null;
  config?: LocalCodexThreadConfig | null;
  developerInstructions?: string | null;
  personality?: LocalCodexPersonality | null;
  ephemeral?: boolean | null;
  environments?: unknown[] | null;
}

export interface LocalCodexThreadResumeParams {
  threadId: string;
  model?: string | null;
  modelProvider?: string | null;
  serviceTier?: string | null;
  cwd?: string | null;
  approvalPolicy?: LocalCodexAskForApproval | null;
  approvalsReviewer?: LocalCodexApprovalsReviewer | null;
  sandbox?: LocalCodexSandboxMode | null;
  config?: LocalCodexThreadConfig | null;
  developerInstructions?: string | null;
  personality?: LocalCodexPersonality | null;
  excludeTurns?: boolean;
}

type LocalCodexUserInput = {
  type: 'text';
  text: string;
  text_elements: unknown[];
};

export interface LocalCodexTurnStartParams {
  threadId: string;
  input: LocalCodexUserInput[];
  environments?: unknown[] | null;
  sandboxPolicy?: LocalCodexSandboxPolicy | null;
  effort?: LocalCodexReasoningEffort | null;
}

export interface LocalCodexListMcpServerStatusParams {
  cursor?: string | null;
  limit?: number | null;
  detail?: 'full' | 'toolsAndAuthOnly' | null;
  threadId?: string | null;
}

interface LocalCodexToolRequestUserInputOption {
  label: string;
  description: string;
}

interface LocalCodexToolRequestUserInputQuestion {
  id: string;
  header: string;
  question: string;
  isOther: boolean;
  isSecret: boolean;
  options: LocalCodexToolRequestUserInputOption[] | null;
}

export interface LocalCodexToolRequestUserInputParams {
  threadId: string;
  turnId: string;
  itemId: string;
  questions: LocalCodexToolRequestUserInputQuestion[];
  isBlocking: boolean;
  autoResolutionMs: number | null;
}

export interface LocalCodexToolRequestUserInputResponse {
  answers: { [key in string]?: { answers: string[] } };
}

interface LocalCodexMcpElicitationSchema {
  $schema?: string;
  type: 'object';
  properties: Record<string, unknown>;
  required?: string[];
}

export type LocalCodexMcpServerElicitationRequestParams = {
  threadId: string;
  turnId: string | null;
  serverName: string;
} & (
  | {
      mode: 'form';
      _meta: JsonValue | null;
      message: string;
      requestedSchema: LocalCodexMcpElicitationSchema;
    }
  | {
      mode: 'openai/form';
      _meta: JsonValue | null;
      message: string;
      requestedSchema: JsonValue;
    }
  | {
      mode: 'url';
      _meta: JsonValue | null;
      message: string;
      url: string;
      elicitationId: string;
    }
);

export interface LocalCodexMcpServerElicitationRequestResponse {
  action: 'accept' | 'decline' | 'cancel';
  content: JsonValue | null;
  _meta: JsonValue | null;
}

export type LocalCodexCommandExecutionApprovalDecision =
  | 'accept'
  | 'acceptForSession'
  | { acceptWithExecpolicyAmendment: { execpolicy_amendment: unknown } }
  | { applyNetworkPolicyAmendment: { network_policy_amendment: unknown } }
  | 'decline'
  | 'cancel';

export interface LocalCodexCommandExecutionRequestApprovalParams {
  threadId: string;
  turnId: string;
  itemId: string;
  startedAtMs: number;
  approvalId?: string | null;
  environmentId: string | null;
  reason?: string | null;
  command?: string | null;
  cwd?: string | null;
  availableDecisions?: LocalCodexCommandExecutionApprovalDecision[] | null;
}

export interface LocalCodexCommandExecutionRequestApprovalResponse {
  decision: LocalCodexCommandExecutionApprovalDecision;
}

export type LocalCodexFileChangeApprovalDecision =
  | 'accept'
  | 'acceptForSession'
  | 'decline'
  | 'cancel';

export interface LocalCodexFileChangeRequestApprovalParams {
  threadId: string;
  turnId: string;
  itemId: string;
  startedAtMs: number;
  reason?: string | null;
  grantRoot?: string | null;
}

export interface LocalCodexFileChangeRequestApprovalResponse {
  decision: LocalCodexFileChangeApprovalDecision;
}

interface LocalCodexAdditionalNetworkPermissions {
  enabled: boolean | null;
}

interface LocalCodexAdditionalFileSystemPermissions {
  read: string[] | null;
  write: string[] | null;
  globScanMaxDepth?: number;
  entries?: unknown[];
}

export interface LocalCodexPermissionsRequestApprovalParams {
  threadId: string;
  turnId: string;
  itemId: string;
  environmentId: string | null;
  startedAtMs: number;
  cwd: string;
  reason: string | null;
  permissions: {
    network: LocalCodexAdditionalNetworkPermissions | null;
    fileSystem: LocalCodexAdditionalFileSystemPermissions | null;
  };
}

export interface LocalCodexPermissionsRequestApprovalResponse {
  permissions: {
    network?: LocalCodexAdditionalNetworkPermissions;
    fileSystem?: LocalCodexAdditionalFileSystemPermissions;
  };
  scope: 'turn' | 'session';
  strictAutoReview?: boolean;
}
