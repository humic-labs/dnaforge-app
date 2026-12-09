import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ARTIFACT_BRIDGE_MESSAGE_TYPE, ARTIFACT_BRIDGE_RESULT_TYPE } from '../../../code-execution';
import { useWorkspaceStore } from '../../../../stores/workspaceStore';

const mocks = vi.hoisted(() => ({
  readTextFile: vi.fn(),
  exists: vi.fn(),
  dialogOpen: vi.fn(),
  openInFocusedPanel: vi.fn(),
  dispatchArtifactBridgeAction: vi.fn(),
  htmlViewerDocuments: undefined as
    | {
        open: (html: string, options?: { offlineInteractive?: boolean }) => Promise<string>;
        close: (url: string) => Promise<void>;
      }
    | undefined,
}));

vi.mock('../../../../platform', () => ({
  platform: () => ({
    fs: { readTextFile: mocks.readTextFile, exists: mocks.exists },
    dialog: { open: mocks.dialogOpen },
    htmlViewerDocuments: mocks.htmlViewerDocuments,
  }),
}));

vi.mock('../../../canvas/public/canvas-store', () => ({
  useCanvasStore: {
    getState: () => ({ openInFocusedPanel: mocks.openInFocusedPanel }),
  },
}));

vi.mock('../../../../hooks/resolveFilePath', () => ({
  resolveFilePathWithFallback: (p: string) => p,
}));

vi.mock('../../../code-execution', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../code-execution')>();
  return {
    ...actual,
    dispatchArtifactBridgeAction: mocks.dispatchArtifactBridgeAction,
  };
});

import { embedRegistry } from '../registry';
import { InteractiveArtifactRenderer, clampInteractiveArtifactHeight } from './index';

const SHA = 'a'.repeat(64);
const ARTIFACT_PATH = '/ws/scripts/.dnaforge-outputs/dms_plot/dms_heatmap.html';
const RECEIPT_PATH = '/ws/scripts/.dnaforge-outputs/dms_plot/.dnaforge-run.json';
const INTERACTIVE_HTML =
  '<!doctype html><html><body><div id="plot"></div><script>plot.textContent = "ready"</script></body></html>';
const EXTERNAL_HTML =
  '<!doctype html><html><body><script src="https://cdn.example.com/plotly.js"></script></body></html>';

function makeReceipt() {
  return {
    runId: 'run-1',
    workspaceRoot: '/ws',
    scriptPath: '/ws/scripts/dms_plot.py',
    scriptSha256: SHA,
    workingDir: '/ws/scripts',
    outputDir: '/ws/scripts/.dnaforge-outputs/dms_plot',
    receiptPath: RECEIPT_PATH,
    runtime: {
      runtime: 'uv',
      executable: '/usr/local/bin/uv',
      command: ['uv', 'run', '--frozen', '--script', '/ws/scripts/dms_plot.py'],
      manifestPath: '/ws/scripts/dms_plot.py',
      manifestSha256: SHA,
      lockfilePath: '/ws/scripts/dms_plot.py.lock',
      lockfileSha256: SHA,
      lockStatus: 'locked',
      lockCreated: false,
    },
    inputs: [],
    outputs: [
      {
        relativePath: 'dms_heatmap.html',
        absolutePath: ARTIFACT_PATH,
        sha256: SHA,
        sizeBytes: INTERACTIVE_HTML.length,
        kind: 'interactive_view',
        interactiveOfflineSafe: true,
      },
    ],
    interactiveViews: [
      {
        relativePath: 'dms_heatmap.html',
        absolutePath: ARTIFACT_PATH,
        sha256: SHA,
        sizeBytes: INTERACTIVE_HTML.length,
        kind: 'interactive_view',
        interactiveOfflineSafe: true,
      },
    ],
    verificationStatus: 'verified_identical',
    verificationDiff: null,
    exitCode: 0,
    durationMs: 240,
    stdoutTail: '',
    stderrTail: '',
    provenanceFingerprint: `code-run-v1:sha256:${SHA}`,
  };
}

describe('InteractiveArtifactRenderer', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.exists.mockResolvedValue(false);
    mocks.readTextFile.mockResolvedValue(INTERACTIVE_HTML);
    mocks.htmlViewerDocuments = undefined;
    useWorkspaceStore.setState({ folders: [] });
  });

  it('registers interactive-artifact in embedRegistry slash commands and clamps height', () => {
    const command = embedRegistry
      .getSlashCommands()
      .find((entry) => entry.name === 'interactive-artifact');
    expect(command).toMatchObject({
      name: 'interactive-artifact',
      label: 'Interactive plot',
      keywords: ['plot', 'heatmap', 'chart', 'interactive', 'artifact', 'html'],
    });
    expect(embedRegistry.getRenderer('interactive-artifact', 1)).toBe(InteractiveArtifactRenderer);
    expect(clampInteractiveArtifactHeight(undefined)).toBe(420);
    expect(clampInteractiveArtifactHeight(100)).toBe(200);
    expect(clampInteractiveArtifactHeight(1400)).toBe(900);
    expect(clampInteractiveArtifactHeight(560)).toBe(560);
  });

  it('renders self-contained offline interactive HTML with provenance badges, Open in tab, and cleanup', async () => {
    const open = vi.fn(
      async (html: string) => `waypoint-html-viewer://document/embed-${html.length}`
    );
    const close = vi.fn(async () => undefined);
    mocks.htmlViewerDocuments = { open, close };
    mocks.exists.mockImplementation(async (path: string) => path === RECEIPT_PATH);
    mocks.readTextFile.mockImplementation(async (path: string) =>
      path === RECEIPT_PATH ? JSON.stringify(makeReceipt()) : INTERACTIVE_HTML
    );

    const { unmount } = render(
      <InteractiveArtifactRenderer
        type="interactive-artifact"
        refId="ia-1"
        attrs={{ filePath: ARTIFACT_PATH, title: 'DMS Heatmap', height: 500 }}
        selected={false}
        onRemove={vi.fn()}
      />
    );

    const iframe = await screen.findByTestId('interactive-artifact-embed-iframe');
    expect(open).toHaveBeenCalledWith(INTERACTIVE_HTML, { offlineInteractive: true });
    expect(iframe).toHaveAttribute(
      'src',
      `waypoint-html-viewer://document/embed-${INTERACTIVE_HTML.length}`
    );
    expect(iframe).toHaveAttribute('sandbox', 'allow-scripts');
    expect(iframe.getAttribute('sandbox')).not.toContain('allow-same-origin');
    expect(iframe).toHaveAttribute('referrerpolicy', 'no-referrer');
    expect(iframe).toHaveStyle({ height: '500px' });

    expect(screen.getByTestId('interactive-artifact-embed-runtime')).toHaveTextContent(
      'uv · locked'
    );
    expect(screen.getByTestId('interactive-artifact-embed-verification')).toHaveTextContent(
      'Byte-identical verified'
    );

    fireEvent.click(screen.getByTestId('interactive-artifact-embed-open-tab'));
    expect(mocks.openInFocusedPanel).toHaveBeenCalledWith('html', ARTIFACT_PATH, 'DMS Heatmap');

    unmount();
    expect(close).toHaveBeenCalledWith(
      `waypoint-html-viewer://document/embed-${INTERACTIVE_HTML.length}`
    );
  });

  it('dispatches allowlisted bridge messages from the embedded iframe and ignores foreign sources', async () => {
    mocks.exists.mockImplementation(async (path: string) => path === RECEIPT_PATH);
    mocks.readTextFile.mockImplementation(async (path: string) =>
      path === RECEIPT_PATH ? JSON.stringify(makeReceipt()) : INTERACTIVE_HTML
    );
    mocks.dispatchArtifactBridgeAction.mockResolvedValue({
      ok: true,
      action: 'focus-residue',
      summary: 'Focused chain A residue 55',
    });

    render(
      <InteractiveArtifactRenderer
        type="interactive-artifact"
        refId="ia-2"
        attrs={{ filePath: ARTIFACT_PATH }}
        selected={false}
        onRemove={vi.fn()}
      />
    );

    const iframe = (await screen.findByTestId(
      'interactive-artifact-embed-iframe'
    )) as HTMLIFrameElement;
    const postMessage = vi.fn();
    const frameWindow = { postMessage } as unknown as Window;
    Object.defineProperty(iframe, 'contentWindow', {
      value: frameWindow,
      configurable: true,
    });

    window.dispatchEvent(
      new MessageEvent('message', {
        source: { postMessage: vi.fn() } as unknown as Window,
        data: {
          type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
          action: 'focus-residue',
          residueNumber: 55,
          chain: 'A',
          requestId: 'foreign-1',
        },
      })
    );
    expect(mocks.dispatchArtifactBridgeAction).not.toHaveBeenCalled();

    window.dispatchEvent(
      new MessageEvent('message', {
        source: frameWindow,
        data: {
          type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
          action: 'focus-residue',
          residueNumber: 55,
          chain: 'A',
          requestId: 'embed-req-1',
        },
      })
    );

    await waitFor(() =>
      expect(mocks.dispatchArtifactBridgeAction).toHaveBeenCalledWith(
        {
          action: 'focus-residue',
          residueNumber: 55,
          chain: 'A',
          requestId: 'embed-req-1',
        },
        { workspaceRoot: null }
      )
    );
    await waitFor(() =>
      expect(postMessage).toHaveBeenCalledWith(
        {
          type: ARTIFACT_BRIDGE_RESULT_TYPE,
          requestId: 'embed-req-1',
          ok: true,
          action: 'focus-residue',
          summary: 'Focused chain A residue 55',
          code: undefined,
        },
        '*'
      )
    );
    expect(screen.getByTestId('interactive-artifact-embed-bridge-status')).toHaveTextContent(
      'Focused chain A residue 55'
    );
  });

  it('passes only the mounted workspace folder boundary to bridge actions', async () => {
    useWorkspaceStore.setState({
      folders: [{ path: '/ws', name: 'ws', addedAt: 1 }],
    });
    mocks.dispatchArtifactBridgeAction.mockResolvedValue({
      ok: true,
      action: 'open-file',
      summary: 'Opened dms.csv',
    });

    render(
      <InteractiveArtifactRenderer
        type="interactive-artifact"
        refId="ia-2b"
        attrs={{ filePath: ARTIFACT_PATH }}
        selected={false}
        onRemove={vi.fn()}
      />
    );

    const iframe = (await screen.findByTestId(
      'interactive-artifact-embed-iframe'
    )) as HTMLIFrameElement;
    const frameWindow = { postMessage: vi.fn() } as unknown as Window;
    Object.defineProperty(iframe, 'contentWindow', {
      value: frameWindow,
      configurable: true,
    });

    window.dispatchEvent(
      new MessageEvent('message', {
        source: frameWindow,
        data: {
          type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
          action: 'open-file',
          relativePath: 'scripts/dms.csv',
          requestId: 'embed-open-1',
        },
      })
    );

    await waitFor(() =>
      expect(mocks.dispatchArtifactBridgeAction).toHaveBeenCalledWith(
        {
          action: 'open-file',
          relativePath: 'scripts/dms.csv',
          requestId: 'embed-open-1',
        },
        { workspaceRoot: '/ws' }
      )
    );
  });

  it('refuses external-network HTML without opening an offline document or mounting an iframe', async () => {
    const open = vi.fn();
    mocks.htmlViewerDocuments = { open, close: vi.fn(async () => undefined) };
    mocks.readTextFile.mockResolvedValue(EXTERNAL_HTML);

    render(
      <InteractiveArtifactRenderer
        type="interactive-artifact"
        refId="ia-3"
        attrs={{ filePath: ARTIFACT_PATH }}
        selected={false}
        onRemove={vi.fn()}
      />
    );

    expect(await screen.findByTestId('interactive-artifact-embed-blocked')).toBeInTheDocument();
    expect(screen.queryByTestId('interactive-artifact-embed-iframe')).toBeNull();
    expect(open).not.toHaveBeenCalled();
  });

  it('allows selecting a workspace HTML artifact path when newly inserted without a filePath', () => {
    const onUpdateAttrs = vi.fn();

    render(
      <InteractiveArtifactRenderer
        type="interactive-artifact"
        refId="ia-4"
        attrs={{}}
        selected={false}
        onRemove={vi.fn()}
        onUpdateAttrs={onUpdateAttrs}
      />
    );

    const input = screen.getByTestId('interactive-artifact-embed-path-input');
    fireEvent.change(input, { target: { value: 'outputs/volcano.dnaforge-view.html' } });
    fireEvent.click(screen.getByTestId('interactive-artifact-embed-submit'));

    expect(onUpdateAttrs).toHaveBeenCalledWith({
      filePath: 'outputs/volcano.dnaforge-view.html',
    });
  });
});
