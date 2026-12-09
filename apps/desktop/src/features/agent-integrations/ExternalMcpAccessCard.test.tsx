import { heldPromise } from '../../test/fixtures/held-promise';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ExternalMcpAccessCard } from './ExternalMcpAccessCard';
import type { ExternalMcpRegistrationSnapshot } from '../../shared/external-mcp-registration';
import {
  DEFAULT_MCP_HTTP_PORT,
  type McpHttpSettings,
  type McpHttpStatus,
} from '../../shared/mcp-http';

const getExternalMcpRegistration = vi.fn<() => Promise<ExternalMcpRegistrationSnapshot>>();
const refreshExternalMcpRegistration = vi.fn<() => Promise<ExternalMcpRegistrationSnapshot>>();
const getMcpHttpStatus = vi.fn<() => Promise<McpHttpStatus>>();
const setMcpHttp = vi.fn<(settings: McpHttpSettings) => Promise<McpHttpStatus>>();

vi.mock('../../platform', () => ({
  platform: () => ({
    agentSdk: {
      getExternalMcpRegistration,
      refreshExternalMcpRegistration,
      getMcpHttpStatus,
      setMcpHttp,
    },
  }),
}));

const HTTP_OFF: McpHttpStatus = {
  enabled: false,
  port: DEFAULT_MCP_HTTP_PORT,
  allowedHosts: [],
  state: 'off',
  url: null,
};

const HTTP_LISTENING: McpHttpStatus = {
  enabled: true,
  port: DEFAULT_MCP_HTTP_PORT,
  allowedHosts: [],
  state: 'listening',
  url: `http://127.0.0.1:${DEFAULT_MCP_HTTP_PORT}/mcp`,
};

describe('ExternalMcpAccessCard', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    getMcpHttpStatus.mockResolvedValue(HTTP_OFF);
    setMcpHttp.mockResolvedValue(HTTP_LISTENING);
  });

  it('displays auto-configured client statuses and repairs setup on click', async () => {
    getExternalMcpRegistration.mockResolvedValue({
      state: 'complete',
      launcher: '/Applications/DNAForge.app/Contents/MacOS/dnaforge',
      clients: [
        { client: 'Claude Code', status: 'registered' },
        { client: 'Codex', status: 'failed' },
        { client: 'Claude Desktop', status: 'not-installed' },
        { client: 'Cursor', status: 'repaired' },
      ],
    });
    refreshExternalMcpRegistration.mockResolvedValue({
      state: 'complete',
      launcher: '/Applications/DNAForge.app/Contents/MacOS/dnaforge',
      clients: [
        { client: 'Claude Code', status: 'current' },
        { client: 'Codex', status: 'registered' },
        { client: 'Claude Desktop', status: 'not-installed' },
        { client: 'Cursor', status: 'current' },
      ],
    });

    render(<ExternalMcpAccessCard />);

    expect(await screen.findByTestId('external-mcp-client-claude-code')).toHaveTextContent(
      'Configured'
    );
    expect(screen.getByTestId('external-mcp-client-codex')).toHaveTextContent('Failed');
    expect(screen.getByTestId('external-mcp-client-claude-desktop')).toHaveTextContent(
      'Not detected'
    );
    expect(screen.getByTestId('external-mcp-client-cursor')).toHaveTextContent('Repaired');
    expect(screen.getByTestId('external-app-registration-issues')).toHaveTextContent(
      'Could not add DNAForge tools to Codex.'
    );

    fireEvent.click(screen.getByTestId('external-mcp-refresh-button'));

    await waitFor(() =>
      expect(screen.queryByTestId('external-app-registration-issues')).not.toBeInTheDocument()
    );
    expect(refreshExternalMcpRegistration).toHaveBeenCalledOnce();
    expect(screen.getByTestId('external-mcp-client-codex')).toHaveTextContent('Configured');
  });

  it('handles development-build gracefully and disables Install / Repair', async () => {
    getExternalMcpRegistration.mockResolvedValue({
      state: 'development-build',
      launcher: null,
      clients: [],
    });
    getMcpHttpStatus.mockResolvedValue({
      ...HTTP_OFF,
      state: 'unavailable',
    });

    render(<ExternalMcpAccessCard />);

    expect(await screen.findByTestId('external-mcp-dev-build-notice')).toHaveTextContent(
      'Automatic client setup runs in installed DNAForge builds.'
    );
    expect(screen.getByTestId('external-mcp-refresh-button')).toBeDisabled();
    expect(screen.getByRole('switch', { name: 'Enable local HTTP MCP' })).toBeDisabled();
    expect(screen.getByTestId('external-mcp-http-status')).toHaveTextContent('Unavailable');
  });

  it('settles a rejected status read without an endless Checking message', async () => {
    getExternalMcpRegistration.mockRejectedValue(new Error('IPC failed'));

    render(<ExternalMcpAccessCard />);

    expect(await screen.findByTestId('external-app-registration-issues')).toHaveTextContent(
      'Could not check access for other AI apps.'
    );
    expect(screen.queryByTestId('external-mcp-checking')).not.toBeInTheDocument();
  });

  it('identifies a preserved name conflict without inventing a connection', async () => {
    getExternalMcpRegistration.mockResolvedValue({
      state: 'complete',
      launcher: null,
      clients: [{ client: 'Cursor', status: 'name-conflict' }],
    });

    render(<ExternalMcpAccessCard />);

    expect(await screen.findByTestId('external-app-registration-issues')).toHaveTextContent(
      'Cursor already has a different tool server named dnaforge'
    );
    expect(screen.getByTestId('external-mcp-client-cursor')).toHaveTextContent('Conflict');
    expect(screen.queryByText(/Ready|Connected/)).not.toBeInTheDocument();
  });

  it('toggles local HTTP MCP on and off while preserving port and allowedHosts', async () => {
    getExternalMcpRegistration.mockResolvedValue({
      state: 'complete',
      launcher: '/Applications/DNAForge.app/Contents/MacOS/dnaforge',
      clients: [],
    });
    getMcpHttpStatus.mockResolvedValue({
      enabled: false,
      port: DEFAULT_MCP_HTTP_PORT,
      allowedHosts: ['lab.tailnet.ts.net'],
      state: 'off',
      url: null,
    });
    setMcpHttp
      .mockResolvedValueOnce({
        enabled: true,
        port: DEFAULT_MCP_HTTP_PORT,
        allowedHosts: ['lab.tailnet.ts.net'],
        state: 'listening',
        url: `http://127.0.0.1:${DEFAULT_MCP_HTTP_PORT}/mcp`,
      })
      .mockResolvedValueOnce({
        enabled: false,
        port: DEFAULT_MCP_HTTP_PORT,
        allowedHosts: ['lab.tailnet.ts.net'],
        state: 'off',
        url: null,
      });

    render(<ExternalMcpAccessCard />);

    const toggle = await screen.findByRole('switch', { name: 'Enable local HTTP MCP' });
    await waitFor(() => expect(toggle).toBeEnabled());
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    expect(screen.getByTestId('external-mcp-http-status')).toHaveTextContent('Off');

    fireEvent.click(toggle);

    await waitFor(() =>
      expect(screen.getByTestId('external-mcp-http-status')).toHaveTextContent('Listening')
    );
    expect(setMcpHttp).toHaveBeenNthCalledWith(1, {
      enabled: true,
      port: DEFAULT_MCP_HTTP_PORT,
      allowedHosts: ['lab.tailnet.ts.net'],
    });
    expect(toggle).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByTestId('external-mcp-http-url')).toHaveTextContent(
      `http://127.0.0.1:${DEFAULT_MCP_HTTP_PORT}/mcp`
    );

    fireEvent.click(toggle);

    await waitFor(() =>
      expect(screen.getByTestId('external-mcp-http-status')).toHaveTextContent('Off')
    );
    expect(setMcpHttp).toHaveBeenNthCalledWith(2, {
      enabled: false,
      port: DEFAULT_MCP_HTTP_PORT,
      allowedHosts: ['lab.tailnet.ts.net'],
    });
  });

  it('surfaces port-in-use and HTTP update errors without leaking raw diagnostics', async () => {
    getExternalMcpRegistration.mockResolvedValue({
      state: 'complete',
      launcher: '/Applications/DNAForge.app/Contents/MacOS/dnaforge',
      clients: [],
    });
    getMcpHttpStatus.mockResolvedValue(HTTP_OFF);
    setMcpHttp.mockResolvedValueOnce({
      enabled: true,
      port: DEFAULT_MCP_HTTP_PORT,
      allowedHosts: [],
      state: 'port-in-use',
      url: null,
      message: 'EADDRINUSE private raw diagnostic',
    });

    render(<ExternalMcpAccessCard />);

    const toggle = await screen.findByRole('switch', { name: 'Enable local HTTP MCP' });
    await waitFor(() => expect(toggle).toBeEnabled());
    fireEvent.click(toggle);

    expect(await screen.findByTestId('external-mcp-http-status')).toHaveTextContent('Port in use');
    expect(screen.getByTestId('external-mcp-http-notice')).toHaveTextContent(
      `Port ${DEFAULT_MCP_HTTP_PORT} is already in use`
    );
    expect(screen.queryByText(/EADDRINUSE/)).not.toBeInTheDocument();

    setMcpHttp.mockRejectedValueOnce(new Error('raw IPC socket error'));
    fireEvent.click(toggle);
    await waitFor(() =>
      expect(screen.getByTestId('external-mcp-http-notice')).toHaveTextContent(
        'Could not update the local HTTP MCP endpoint.'
      )
    );
    expect(screen.queryByText(/raw IPC socket error/)).not.toBeInTheDocument();
  });

  it('expands copyable stdio and HTTP setup snippets for supported clients', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });
    getExternalMcpRegistration.mockResolvedValue({
      state: 'complete',
      launcher: '/Applications/DNAForge.app/Contents/MacOS/dnaforge',
      clients: [{ client: 'Claude Code', status: 'registered' }],
    });
    getMcpHttpStatus.mockResolvedValue(HTTP_LISTENING);

    render(<ExternalMcpAccessCard />);

    await screen.findByTestId('external-mcp-client-claude-code');
    expect(screen.queryByTestId('external-mcp-snippets-panel')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('external-mcp-snippets-toggle'));
    expect(screen.getByTestId('external-mcp-snippets-panel')).toBeInTheDocument();
    expect(screen.getByTestId('external-mcp-snippet-code')).toHaveTextContent(
      'claude mcp add --scope user dnaforge -- /Applications/DNAForge.app/Contents/MacOS/dnaforge mcp'
    );

    fireEvent.click(screen.getByTestId('external-mcp-copy-snippet'));
    await waitFor(() => expect(writeText).toHaveBeenCalledOnce());
    expect(screen.getByTestId('external-mcp-copy-snippet')).toHaveTextContent('Copied');

    fireEvent.click(screen.getByTestId('external-mcp-client-select'));
    fireEvent.click(screen.getByRole('option', { name: 'Any other MCP client' }));
    expect(screen.getByTestId('external-mcp-snippet-code')).toHaveTextContent(
      '"command": "/Applications/DNAForge.app/Contents/MacOS/dnaforge"'
    );

    fireEvent.click(screen.getByTestId('external-mcp-transport-http'));
    expect(screen.getByTestId('external-mcp-snippet-code')).toHaveTextContent(
      `http://127.0.0.1:${DEFAULT_MCP_HTTP_PORT}/mcp`
    );
    expect(screen.getByTestId('external-mcp-snippet-code')).toHaveTextContent(
      'Authorization: Bearer <your DNAForge API key>'
    );

    fireEvent.click(screen.getByTestId('external-mcp-client-select'));
    fireEvent.click(screen.getByRole('option', { name: 'Cursor' }));
    expect(screen.getByTestId('external-mcp-snippet-code')).toHaveTextContent('"mcpServers"');
  });
});

describe('ExternalMcpAccessCard bounded registration read and explicit retry ownership', () => {
  const complete: ExternalMcpRegistrationSnapshot = {
    state: 'complete',
    launcher: null,
    clients: [],
  };
  const pending: ExternalMcpRegistrationSnapshot = {
    state: 'pending',
    launcher: null,
    clients: [],
  };
  const failed: ExternalMcpRegistrationSnapshot = {
    state: 'failed',
    launcher: null,
    clients: [],
  };

  beforeEach(() => {
    vi.resetAllMocks();
    getMcpHttpStatus.mockResolvedValue(HTTP_OFF);
    vi.useFakeTimers();
  });

  afterEach(() => vi.useRealTimers());

  const settle = async () => {
    await act(async () => {
      await Promise.resolve();
    });
  };
  const advance = async (milliseconds: number) => {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(milliseconds);
    });
  };
  function heldSnapshot() {
    return heldPromise<ExternalMcpRegistrationSnapshot>();
  }

  it('recovers an initial refused read on the settled cadence, then follows pending cadence without spinning', async () => {
    getExternalMcpRegistration
      .mockRejectedValueOnce(new Error('NONFUNCTIONAL_READ_REFUSAL'))
      .mockResolvedValueOnce(pending)
      .mockResolvedValue(complete);
    const view = render(<ExternalMcpAccessCard />);
    try {
      await settle();
      expect(screen.getByTestId('external-app-registration-issues')).toHaveTextContent(
        'Could not check access'
      );
      await advance(14_999);
      expect(getExternalMcpRegistration).toHaveBeenCalledTimes(1);
      await advance(1);
      expect(getExternalMcpRegistration).toHaveBeenCalledTimes(2);
      expect(screen.queryByTestId('external-app-registration-issues')).not.toBeInTheDocument();
      await advance(999);
      expect(getExternalMcpRegistration).toHaveBeenCalledTimes(2);
      await advance(1);
      expect(getExternalMcpRegistration).toHaveBeenCalledTimes(3);
      expect(screen.queryByTestId('external-app-registration-issues')).not.toBeInTheDocument();
      expect(refreshExternalMcpRegistration).not.toHaveBeenCalled();
    } finally {
      view.unmount();
    }
    await advance(60_000);
    expect(getExternalMcpRegistration).toHaveBeenCalledTimes(3);
  });

  it('restarts one polling chain after an explicit refresh returns pending', async () => {
    getExternalMcpRegistration
      .mockRejectedValueOnce(new Error('initial read'))
      .mockResolvedValue(complete);
    refreshExternalMcpRegistration.mockResolvedValue(pending);
    const view = render(<ExternalMcpAccessCard />);
    try {
      await settle();
      fireEvent.click(screen.getByTestId('external-mcp-refresh-button'));
      await settle();
      expect(refreshExternalMcpRegistration).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('external-app-registration-issues')).not.toBeInTheDocument();
      await advance(999);
      expect(getExternalMcpRegistration).toHaveBeenCalledTimes(1);
      await advance(1);
      expect(getExternalMcpRegistration).toHaveBeenCalledTimes(2);
      await advance(15_000);
      expect(getExternalMcpRegistration).toHaveBeenCalledTimes(3);
    } finally {
      view.unmount();
    }
  });

  it('keeps explicit retry authoritative over a held older poll and refuses duplicate refresh clicks', async () => {
    const old = heldSnapshot();
    const latest = heldSnapshot();
    getExternalMcpRegistration
      .mockRejectedValueOnce(new Error('initial read'))
      .mockImplementationOnce(() => old.promise)
      .mockResolvedValue(complete);
    refreshExternalMcpRegistration.mockImplementation(() => latest.promise);
    const view = render(<ExternalMcpAccessCard />);
    try {
      await settle();
      await advance(15_000);
      expect(getExternalMcpRegistration).toHaveBeenCalledTimes(2);
      const refreshButton = screen.getByTestId('external-mcp-refresh-button');
      fireEvent.click(refreshButton);
      expect(refreshButton).toBeDisabled();
      expect(refreshButton).toHaveTextContent('Checking…');
      fireEvent.click(refreshButton);
      expect(refreshExternalMcpRegistration).toHaveBeenCalledTimes(1);
      await advance(15_000);
      expect(getExternalMcpRegistration).toHaveBeenCalledTimes(2);
      await act(async () => {
        latest.resolve(complete);
      });
      expect(screen.queryByTestId('external-app-registration-issues')).not.toBeInTheDocument();
      await act(async () => {
        old.resolve(failed);
      });
      expect(screen.queryByTestId('external-app-registration-issues')).not.toBeInTheDocument();
      await advance(14_999);
      expect(getExternalMcpRegistration).toHaveBeenCalledTimes(2);
      await advance(1);
      expect(getExternalMcpRegistration).toHaveBeenCalledTimes(3);
      expect(refreshExternalMcpRegistration).toHaveBeenCalledTimes(1);
    } finally {
      view.unmount();
    }
  });

  it('does not let a refresh resolved after unmount schedule another read or mutate a remount', async () => {
    const old = heldSnapshot();
    getExternalMcpRegistration
      .mockRejectedValueOnce(new Error('initial read'))
      .mockResolvedValue(complete);
    refreshExternalMcpRegistration.mockImplementation(() => old.promise);
    const first = render(<ExternalMcpAccessCard />);
    await settle();
    fireEvent.click(screen.getByTestId('external-mcp-refresh-button'));
    first.unmount();
    const second = render(<ExternalMcpAccessCard />);
    try {
      await settle();
      await act(async () => {
        old.resolve(failed);
      });
      expect(screen.queryByTestId('external-app-registration-issues')).not.toBeInTheDocument();
      await advance(15_000);
      expect(getExternalMcpRegistration).toHaveBeenCalledTimes(3);
      expect(refreshExternalMcpRegistration).toHaveBeenCalledTimes(1);
    } finally {
      second.unmount();
    }
    await advance(60_000);
    expect(getExternalMcpRegistration).toHaveBeenCalledTimes(3);
  });
});
