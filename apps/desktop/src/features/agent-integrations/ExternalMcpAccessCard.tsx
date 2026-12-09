import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CheckIcon, CopyIcon } from '../../components/icons/glyphs';
import {
  Button,
  Notice,
  SegmentedControl,
  Select,
  Switch,
  UI_CARD_CLASS,
} from '../../components/ui';
import { platform } from '../../platform';
import {
  externalMcpClientSnippets,
  externalMcpHttpSnippets,
} from '../../shared/external-mcp-client-snippets';
import type {
  ExternalMcpRegistrationResult,
  ExternalMcpRegistrationSnapshot,
  ExternalMcpRegistrationStatus,
} from '../../shared/external-mcp-registration';
import { DEFAULT_MCP_HTTP_PORT, launcherPlatform, type McpHttpStatus } from '../../shared/mcp-http';

const MANAGED_CLIENTS: readonly ExternalMcpRegistrationResult['client'][] = [
  'Claude Code',
  'Codex',
  'Claude Desktop',
  'Cursor',
];

type SnippetTransport = 'stdio' | 'http';

type BadgeTone = 'neutral' | 'success' | 'warning' | 'error';

const CLIENT_STATUS_BADGE: Record<
  ExternalMcpRegistrationStatus,
  { label: string; tone: BadgeTone }
> = {
  current: { label: 'Configured', tone: 'success' },
  registered: { label: 'Configured', tone: 'success' },
  repaired: { label: 'Repaired', tone: 'success' },
  'not-installed': { label: 'Not detected', tone: 'neutral' },
  'name-conflict': { label: 'Conflict', tone: 'warning' },
  failed: { label: 'Failed', tone: 'error' },
};

const HTTP_STATE_BADGE: Record<McpHttpStatus['state'], { label: string; tone: BadgeTone }> = {
  listening: { label: 'Listening', tone: 'success' },
  off: { label: 'Off', tone: 'neutral' },
  'port-in-use': { label: 'Port in use', tone: 'warning' },
  error: { label: 'Error', tone: 'error' },
  unavailable: { label: 'Unavailable', tone: 'neutral' },
};

function StatusBadge({
  tone,
  children,
  testId,
}: {
  tone: BadgeTone;
  children: string;
  testId?: string;
}) {
  return (
    <span
      data-testid={testId}
      className={`shrink-0 rounded px-1.5 py-0.5 text-xs font-medium ${
        tone === 'success'
          ? 'bg-success/10 text-success'
          : tone === 'warning'
            ? 'bg-warning/10 text-warning'
            : tone === 'error'
              ? 'bg-error/10 text-error'
              : 'bg-bg-muted text-fg-subtle'
      }`}
    >
      {children}
    </span>
  );
}

function unavailableHttpStatus(): McpHttpStatus {
  return {
    enabled: false,
    port: DEFAULT_MCP_HTTP_PORT,
    allowedHosts: [],
    state: 'unavailable',
    url: null,
  };
}

export function ExternalMcpAccessCard() {
  const [snapshot, setSnapshot] = useState<ExternalMcpRegistrationSnapshot | null>(null);
  const [retrying, setRetrying] = useState(false);
  const retryAction = useRef<(() => void) | null>(null);

  const [httpStatus, setHttpStatus] = useState<McpHttpStatus | null>(null);
  const [httpUpdating, setHttpUpdating] = useState(false);
  const [httpUpdateFailed, setHttpUpdateFailed] = useState(false);
  const httpUpdatingRef = useRef(false);
  const mountedRef = useRef(true);

  const [snippetsOpen, setSnippetsOpen] = useState(false);
  const [snippetTransport, setSnippetTransport] = useState<SnippetTransport>('stdio');
  const [selectedClientId, setSelectedClientId] = useState('claude-code');
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const copyResetTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyResetTimerRef.current !== undefined) {
        clearTimeout(copyResetTimerRef.current);
        copyResetTimerRef.current = undefined;
      }
    };
  }, []);

  useEffect(() => {
    let active = true;
    let request = 0;
    let refreshPending = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const cancelTimer = () => {
      if (timer !== undefined) clearTimeout(timer);
      timer = undefined;
    };
    const load = async (refresh = false): Promise<void> => {
      if (!active || refreshPending) return;
      const owner = ++request;
      cancelTimer();
      if (refresh) {
        refreshPending = true;
        setRetrying(true);
      }
      let nextDelay = 15_000;
      try {
        const next = await (refresh
          ? platform().agentSdk.refreshExternalMcpRegistration()
          : platform().agentSdk.getExternalMcpRegistration());
        if (!active || owner !== request) return;
        setSnapshot(next);
        nextDelay = next.state === 'pending' ? 1_000 : 15_000;
      } catch {
        if (active && owner === request) {
          setSnapshot({ state: 'failed', launcher: null, clients: [] });
        }
      } finally {
        if (active && owner === request) {
          refreshPending = false;
          setRetrying(false);
          timer = setTimeout(() => void load(), nextDelay);
        }
      }
    };
    retryAction.current = () => void load(true);
    void load();
    return () => {
      active = false;
      request += 1;
      retryAction.current = null;
      cancelTimer();
    };
  }, []);

  useEffect(() => {
    let active = true;
    const loadHttpStatus = async () => {
      try {
        const next = await platform().agentSdk.getMcpHttpStatus();
        if (active) setHttpStatus(next);
      } catch {
        if (active) setHttpStatus(unavailableHttpStatus());
      }
    };
    void loadHttpStatus();
    return () => {
      active = false;
    };
  }, []);

  const refreshRegistration = useCallback(() => retryAction.current?.(), []);

  const handleToggleHttp = useCallback(
    async (nextEnabled: boolean) => {
      if (httpUpdatingRef.current || !httpStatus || httpStatus.state === 'unavailable') return;
      httpUpdatingRef.current = true;
      setHttpUpdating(true);
      setHttpUpdateFailed(false);
      try {
        const next = await platform().agentSdk.setMcpHttp({
          enabled: nextEnabled,
          port: httpStatus.port || DEFAULT_MCP_HTTP_PORT,
          allowedHosts: httpStatus.allowedHosts,
        });
        if (mountedRef.current) setHttpStatus(next);
      } catch {
        if (mountedRef.current) setHttpUpdateFailed(true);
      } finally {
        httpUpdatingRef.current = false;
        if (mountedRef.current) setHttpUpdating(false);
      }
    },
    [httpStatus]
  );

  const clientStatuses = useMemo(() => {
    const byClient = new Map(
      (snapshot?.clients ?? []).map((entry) => [entry.client, entry.status])
    );
    return MANAGED_CLIENTS.map((client) => ({
      client,
      status: byClient.get(client) ?? ('not-installed' as const),
    }));
  }, [snapshot]);

  const failures = useMemo(
    () =>
      snapshot?.clients.filter(({ status }) => status === 'failed' || status === 'name-conflict') ??
      [],
    [snapshot]
  );

  const effectivePort = httpStatus?.port || DEFAULT_MCP_HTTP_PORT;
  const effectiveHttpUrl = httpStatus?.url ?? `http://127.0.0.1:${effectivePort}/mcp`;
  const effectiveLauncher = snapshot?.launcher ?? 'dnaforge';

  const snippets = useMemo(
    () =>
      snippetTransport === 'stdio'
        ? externalMcpClientSnippets(effectiveLauncher, launcherPlatform(effectiveLauncher))
        : externalMcpHttpSnippets(effectiveHttpUrl),
    [effectiveHttpUrl, effectiveLauncher, snippetTransport]
  );

  const activeSnippet = useMemo(
    () => snippets.find((entry) => entry.id === selectedClientId) ?? snippets[0],
    [selectedClientId, snippets]
  );

  const selectOptions = useMemo(
    () => snippets.map((entry) => ({ value: entry.id, label: entry.client })),
    [snippets]
  );

  const resetCopyState = useCallback(() => {
    if (copyResetTimerRef.current !== undefined) {
      clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = undefined;
    }
    setCopyState('idle');
  }, []);

  const handleTransportChange = useCallback(
    (next: string) => {
      if (next !== 'stdio' && next !== 'http') return;
      setSnippetTransport(next);
      resetCopyState();
    },
    [resetCopyState]
  );

  const handleClientChange = useCallback(
    (next: string) => {
      setSelectedClientId(next);
      resetCopyState();
    },
    [resetCopyState]
  );

  const handleCopySnippet = useCallback(async () => {
    if (!activeSnippet) return;
    resetCopyState();
    try {
      const clipboard = navigator.clipboard;
      if (typeof clipboard?.writeText !== 'function') {
        throw new Error('Clipboard unavailable');
      }
      await clipboard.writeText(activeSnippet.text);
      if (!mountedRef.current) return;
      setCopyState('copied');
      copyResetTimerRef.current = setTimeout(() => {
        if (mountedRef.current) setCopyState('idle');
      }, 2_000);
    } catch {
      if (mountedRef.current) setCopyState('failed');
    }
  }, [activeSnippet, resetCopyState]);

  const isDevBuild = snapshot?.state === 'development-build';
  const hasIssues = snapshot?.state === 'failed' || failures.length > 0;
  const httpBadge = httpStatus ? HTTP_STATE_BADGE[httpStatus.state] : null;
  const httpToggleDisabled = httpUpdating || !httpStatus || httpStatus.state === 'unavailable';

  return (
    <div className={`${UI_CARD_CLASS} space-y-4`} data-testid="external-mcp-access-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-fg">External AI Agents (MCP)</h3>
          <p className="mt-0.5 text-xs text-fg-muted">
            Connect Claude Code, Codex, Claude Desktop, Cursor, or other MCP clients to DNAForge
            tools.
          </p>
        </div>
        <Button
          variant="compact-secondary"
          disabled={retrying || isDevBuild}
          onClick={refreshRegistration}
          data-testid="external-mcp-refresh-button"
        >
          {retrying ? 'Checking…' : hasIssues ? 'Repair setup' : 'Install / Repair'}
        </Button>
      </div>

      {snapshot === null || snapshot.state === 'pending' ? (
        <p className="text-xs text-fg-muted" data-testid="external-mcp-checking">
          Checking external client setup…
        </p>
      ) : isDevBuild ? (
        <Notice tone="neutral" testId="external-mcp-dev-build-notice">
          Automatic client setup runs in installed DNAForge builds.
        </Notice>
      ) : (
        <div
          className="grid grid-cols-1 gap-1.5 sm:grid-cols-2"
          data-testid="external-mcp-client-list"
        >
          {clientStatuses.map(({ client, status }) => {
            const badge = CLIENT_STATUS_BADGE[status];
            return (
              <div
                key={client}
                data-testid={`external-mcp-client-${client.toLowerCase().replace(/\s+/g, '-')}`}
                className="flex items-center justify-between gap-2 rounded bg-bg px-2.5 py-1.5 text-xs"
              >
                <span className="truncate font-medium text-fg">{client}</span>
                <StatusBadge tone={badge.tone}>{badge.label}</StatusBadge>
              </div>
            );
          })}
        </div>
      )}

      {hasIssues && (
        <Notice tone="warning" testId="external-app-registration-issues">
          {snapshot?.state === 'failed' ? 'Could not check access for other AI apps.' : null}
          {failures.map(({ client, status }, index) => (
            <span
              key={client}
              className={index > 0 || snapshot?.state === 'failed' ? 'block mt-1' : 'block'}
            >
              {status === 'name-conflict'
                ? `${client} already has a different tool server named dnaforge. Its settings were left unchanged.`
                : `Could not add DNAForge tools to ${client}.`}
            </span>
          ))}
        </Notice>
      )}

      <div className="space-y-2 border-t border-border/60 pt-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-fg">Local HTTP MCP</span>
              <StatusBadge
                tone={httpBadge ? httpBadge.tone : 'neutral'}
                testId="external-mcp-http-status"
              >
                {httpBadge ? httpBadge.label : 'Checking…'}
              </StatusBadge>
            </div>
            <p className="mt-0.5 text-xs text-fg-muted">
              {httpStatus?.state === 'listening' && httpStatus.url ? (
                <>
                  Listening on{' '}
                  <code className="font-mono text-fg" data-testid="external-mcp-http-url">
                    {httpStatus.url}
                  </code>
                  . Clients authenticate with a key created under Script access below.
                </>
              ) : httpStatus?.state === 'unavailable' ? (
                'Available in installed DNAForge desktop builds.'
              ) : (
                <>
                  Opt-in local endpoint at{' '}
                  <code className="font-mono text-fg" data-testid="external-mcp-http-url">
                    {effectiveHttpUrl}
                  </code>
                  . Clients authenticate with a key created under Script access below.
                </>
              )}
            </p>
          </div>
          <Switch
            label="Enable local HTTP MCP"
            checked={Boolean(httpStatus?.enabled)}
            disabled={httpToggleDisabled}
            onChange={(checked) => void handleToggleHttp(checked)}
          />
        </div>

        {httpUpdateFailed || httpStatus?.state === 'error' ? (
          <Notice tone="error" testId="external-mcp-http-notice">
            Could not update the local HTTP MCP endpoint. Try again.
          </Notice>
        ) : httpStatus?.state === 'port-in-use' ? (
          <Notice tone="warning" testId="external-mcp-http-notice">
            Port {httpStatus.port} is already in use by another program. Stop that program or choose
            a different port before enabling local HTTP MCP.
          </Notice>
        ) : null}
      </div>

      <div className="space-y-2.5 border-t border-border/60 pt-3">
        <div className="flex items-center justify-between gap-3">
          <div className="min-w-0">
            <span className="text-xs font-medium text-fg">Manual setup</span>
            <p className="mt-0.5 text-xs text-fg-muted">
              Copy command or JSON configuration for stdio and HTTP MCP clients.
            </p>
          </div>
          <Button
            variant="compact-secondary"
            aria-expanded={snippetsOpen}
            onClick={() => setSnippetsOpen((open) => !open)}
            data-testid="external-mcp-snippets-toggle"
          >
            {snippetsOpen ? 'Hide snippets' : 'Show snippets'}
          </Button>
        </div>

        {snippetsOpen && activeSnippet && (
          <div className="space-y-2.5 pt-1" data-testid="external-mcp-snippets-panel">
            <div className="grid grid-cols-1 items-center gap-2 sm:grid-cols-2">
              <SegmentedControl
                value={snippetTransport}
                options={[
                  { value: 'stdio', label: 'Stdio (Local)' },
                  { value: 'http', label: `HTTP (Port ${effectivePort})` },
                ]}
                onChange={handleTransportChange}
                testIdPrefix="external-mcp-transport"
              />
              <Select
                value={activeSnippet.id}
                options={selectOptions}
                onValueChange={handleClientChange}
                ariaLabel="MCP client"
                testId="external-mcp-client-select"
              />
            </div>

            {snippetTransport === 'stdio' && !snapshot?.launcher && (
              <p className="text-xs text-fg-muted">
                Showing example command. Installed builds substitute the full DNAForge launcher
                path.
              </p>
            )}

            {snippetTransport === 'http' && (
              <p className="text-xs text-fg-muted">
                {httpStatus?.state === 'listening'
                  ? 'Create an access key under Script access below and replace the placeholder token.'
                  : 'Enable Local HTTP MCP above and create a key under Script access below before connecting.'}
              </p>
            )}

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="min-w-0 truncate text-xs text-fg-muted">
                  {activeSnippet.where}
                </span>
                <Button
                  variant="compact-secondary"
                  onClick={() => void handleCopySnippet()}
                  data-testid="external-mcp-copy-snippet"
                >
                  <span className="inline-flex items-center gap-1">
                    {copyState === 'copied' ? <CheckIcon size={12} /> : <CopyIcon size={12} />}
                    {copyState === 'copied' ? 'Copied' : 'Copy'}
                  </span>
                </Button>
              </div>
              <pre
                data-testid="external-mcp-snippet-code"
                className="overflow-x-auto rounded bg-bg p-2.5 font-mono text-xs leading-5 text-fg select-text"
              >
                <code>{activeSnippet.text}</code>
              </pre>
              {copyState === 'failed' && (
                <p role="alert" className="text-xs text-error">
                  Could not copy snippet. Select the text and copy manually.
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
