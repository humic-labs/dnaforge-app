import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { StrictMode } from 'react';
import { stageLiteralOpenSnapshot } from '../features/document-opening/literal-open-snapshot';

const mocks = vi.hoisted(() => ({
  readTextFile: vi.fn(),
  exists: vi.fn(),
  runCodeArtifact: vi.fn(),
  dispatchArtifactBridgeAction: vi.fn(),
  openInFocusedPanel: vi.fn(),
  htmlViewerDocuments: undefined as
    | {
        open: (html: string, options?: { offlineInteractive?: boolean }) => Promise<string>;
        close: (url: string) => Promise<void>;
      }
    | undefined,
}));

vi.mock('../platform', () => ({
  platform: () => ({
    fs: { readTextFile: mocks.readTextFile, exists: mocks.exists },
    htmlViewerDocuments: mocks.htmlViewerDocuments,
  }),
}));

vi.mock('../features/canvas/store', () => ({
  useCanvasStore: {
    getState: () => ({ openInFocusedPanel: mocks.openInFocusedPanel }),
  },
}));

vi.mock('../features/code-execution', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../features/code-execution')>();
  return {
    ...actual,
    runCodeArtifact: mocks.runCodeArtifact,
    dispatchArtifactBridgeAction: mocks.dispatchArtifactBridgeAction,
  };
});

vi.mock('../hooks/resolveFilePath', () => ({
  resolveFilePathWithFallback: (p: string) => p,
}));

import { HtmlViewerTab } from './HtmlViewerTab';
import {
  ARTIFACT_BRIDGE_MESSAGE_TYPE,
  ARTIFACT_BRIDGE_RESULT_TYPE,
} from '../features/code-execution';
import { useWorkspaceStore } from '../stores/workspaceStore';

const SAMPLE_HTML = '<html><body><h1>QC Report</h1><p>passed</p></body></html>';

describe('HtmlViewerTab ', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.readTextFile.mockResolvedValue(SAMPLE_HTML);
    mocks.exists.mockResolvedValue(false);
    mocks.htmlViewerDocuments = undefined;
    useWorkspaceStore.setState({ folders: [] });
  });

  it('frames the document served by the platform so its scripts are not bound by the app policy', async () => {
    const open = vi.fn(async (html: string) => `waypoint-html-viewer://document/${html.length}`);
    const close = vi.fn(async () => undefined);
    mocks.htmlViewerDocuments = { open, close };
    const url = `waypoint-html-viewer://document/${SAMPLE_HTML.length}`;

    const { rerender, unmount } = render(<HtmlViewerTab filePath="/ws/report.html" />);
    const iframe = await screen.findByTestId('html-viewer-iframe');
    expect(open).toHaveBeenCalledWith(SAMPLE_HTML);
    expect(iframe).toHaveAttribute('src', url);
    expect(iframe).not.toHaveAttribute('srcdoc');
    fireEvent.click(screen.getByTestId('html-viewer-enable-scripts'));
    expect(screen.getByTestId('html-viewer-iframe')).toHaveAttribute('sandbox', 'allow-scripts');
    expect(screen.getByTestId('html-viewer-iframe')).toHaveAttribute('src', url);

    mocks.readTextFile.mockResolvedValue('<p>next</p>');
    rerender(<HtmlViewerTab filePath="/ws/next.html" />);
    await waitFor(() =>
      expect(screen.getByTestId('html-viewer-iframe')).toHaveAttribute(
        'src',
        'waypoint-html-viewer://document/11'
      )
    );
    expect(close).toHaveBeenCalledWith(url);

    unmount();
    expect(close).toHaveBeenLastCalledWith('waypoint-html-viewer://document/11');
  });

  it('renders the HTML in a fully-sandboxed iframe by default (no scripts)', async () => {
    render(<HtmlViewerTab filePath="/ws/report.html" />);
    const iframe = await screen.findByTestId('html-viewer-iframe');
    expect(iframe).toHaveAttribute('srcdoc', SAMPLE_HTML);
    expect(iframe.getAttribute('sandbox')).toBe('');
  });

  it('shows the admitted HTML through initial effect replay after the path is replaced', async () => {
    const filePath = '/ws/admitted.html';
    stageLiteralOpenSnapshot(filePath, { kind: 'html', text: SAMPLE_HTML });
    mocks.readTextFile.mockResolvedValue('<h1>Replacement</h1>');

    render(
      <StrictMode>
        <HtmlViewerTab filePath={filePath} />
      </StrictMode>
    );

    const iframe = await screen.findByTestId('html-viewer-iframe');
    expect(iframe).toHaveAttribute('srcdoc', SAMPLE_HTML);
    expect(mocks.readTextFile).not.toHaveBeenCalled();
  });

  it('names each file and sandbox instance independently without exposing its path', async () => {
    const { rerender } = render(<HtmlViewerTab filePath="/private-project/report.html" />);
    const initial = await screen.findByTestId('html-viewer-iframe');
    const initialName = initial.getAttribute('name');
    expect(initialName).toMatch(/^dnaforge-tab-frame:[0-9a-f-]{36}$/);
    expect(initialName).not.toContain('private-project');
    fireEvent.click(screen.getByTestId('html-viewer-enable-scripts'));
    const scripted = await screen.findByTestId('html-viewer-iframe');
    expect(scripted).not.toBe(initial);
    expect(scripted.getAttribute('name')).not.toBe(initialName);

    rerender(<HtmlViewerTab filePath="/private-project/next.html" />);

    await waitFor(() => {
      const next = screen.getByTestId('html-viewer-iframe');
      expect(next).not.toBe(scripted);
      expect(next.getAttribute('name')).toMatch(/^dnaforge-tab-frame:[0-9a-f-]{36}$/);
      expect(next.getAttribute('name')).not.toBe(scripted.getAttribute('name'));
      expect(next.getAttribute('sandbox')).toBe('');
    });
  });

  it('enabling scripts adds ONLY allow-scripts — never allow-same-origin', async () => {
    render(<HtmlViewerTab filePath="/ws/report.html" />);
    await screen.findByTestId('html-viewer-iframe');

    fireEvent.click(screen.getByTestId('html-viewer-enable-scripts'));

    const iframe = await screen.findByTestId('html-viewer-iframe');
    const sandbox = iframe.getAttribute('sandbox') ?? '';
    expect(sandbox).toContain('allow-scripts');
    expect(sandbox).not.toContain('allow-same-origin');
  });

  it('source mode shows the raw HTML as escaped text (no iframe)', async () => {
    render(<HtmlViewerTab filePath="/ws/report.html" />);
    await screen.findByTestId('html-viewer-iframe');

    fireEvent.click(screen.getByTestId('html-viewer-mode-source'));

    const source = await screen.findByTestId('html-viewer-source');
    expect(source.textContent).toContain('<h1>QC Report</h1>');
    expect(screen.queryByTestId('html-viewer-iframe')).toBeNull();
  });

  it('shows the loading placeholder while the read is in flight, then clears it', async () => {
    let resolveRead!: (html: string) => void;
    mocks.readTextFile.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          resolveRead = resolve;
        })
    );

    render(<HtmlViewerTab filePath="/ws/report.html" />);
    expect(screen.getByText('Loading HTML…')).toBeInTheDocument();
    expect(screen.queryByTestId('html-viewer-iframe')).toBeNull();

    resolveRead(SAMPLE_HTML);

    const iframe = await screen.findByTestId('html-viewer-iframe');
    expect(iframe).toHaveAttribute('srcdoc', SAMPLE_HTML);
    expect(screen.queryByText('Loading HTML…')).toBeNull();
  });

  it('copies the file path to the clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.assign(navigator, { clipboard: { writeText } });

    render(<HtmlViewerTab filePath="/ws/report.html" />);
    await screen.findByTestId('html-viewer-iframe');

    fireEvent.click(screen.getByText('Copy Path'));

    await waitFor(() => expect(writeText).toHaveBeenCalledWith('/ws/report.html'));
  });

  it('surfaces a read error instead of mounting an iframe', async () => {
    mocks.readTextFile.mockRejectedValue(new Error('EACCES: permission denied'));
    render(<HtmlViewerTab filePath="/ws/locked.html" />);
    expect(await screen.findByText('Failed to open HTML')).toBeInTheDocument();
    expect(screen.queryByTestId('html-viewer-iframe')).toBeNull();
  });

  it('re-reads and resets scripts-off when the file path changes', async () => {
    const { rerender } = render(<HtmlViewerTab filePath="/ws/a.html" />);
    await screen.findByTestId('html-viewer-iframe');
    fireEvent.click(screen.getByTestId('html-viewer-enable-scripts'));
    expect(screen.getByTestId('html-viewer-iframe').getAttribute('sandbox')).toBe('allow-scripts');

    mocks.readTextFile.mockResolvedValue('<p>second file</p>');
    rerender(<HtmlViewerTab filePath="/ws/b.html" />);

    await waitFor(() =>
      expect(screen.getByTestId('html-viewer-iframe')).toHaveAttribute(
        'srcdoc',
        '<p>second file</p>'
      )
    );
    expect(screen.getByTestId('html-viewer-iframe').getAttribute('sandbox')).toBe('');
    expect(mocks.readTextFile).toHaveBeenCalledTimes(2);
  });

  describe('interactive visualization artifacts', () => {
    const SHA = 'a'.repeat(64);
    const INTERACTIVE_HTML =
      '<!doctype html><html><body><div id="plot"></div><script>plot.textContent = "interactive"</script></body></html>';
    const EXTERNAL_HTML =
      '<!doctype html><html><body><script src="https://cdn.example.com/plotly.js"></script></body></html>';
    const ARTIFACT_PATH = '/ws/scripts/.dnaforge-outputs/dms_plot/dms_heatmap.html';
    const RECEIPT_PATH = '/ws/scripts/.dnaforge-outputs/dms_plot/.dnaforge-run.json';

    function makeReceipt(overrides: Record<string, unknown> = {}) {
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
        inputs: [
          {
            relativePath: 'data/dms.csv',
            absolutePath: '/ws/data/dms.csv',
            sha256: SHA,
            sizeBytes: 128,
            kind: 'table',
            interactiveOfflineSafe: null,
          },
        ],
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
        durationMs: 280,
        stdoutTail: '',
        stderrTail: '',
        provenanceFingerprint: `code-run-v1:sha256:${SHA}`,
        ...overrides,
      };
    }

    it('opens receipt-backed self-contained interactive HTML immediately in strict offline interactive mode with provenance strip', async () => {
      const open = vi.fn(
        async (html: string, _options?: { offlineInteractive?: boolean }) =>
          `waypoint-html-viewer://document/offline-${html.length}`
      );
      const close = vi.fn(async () => undefined);
      mocks.htmlViewerDocuments = { open, close };
      const receipt = makeReceipt();
      mocks.exists.mockImplementation(async (path: string) => path === RECEIPT_PATH);
      mocks.readTextFile.mockImplementation(async (path: string) =>
        path === RECEIPT_PATH ? JSON.stringify(receipt) : INTERACTIVE_HTML
      );

      render(<HtmlViewerTab filePath={ARTIFACT_PATH} />);

      const iframe = await screen.findByTestId('html-viewer-iframe');
      expect(open).toHaveBeenCalledWith(INTERACTIVE_HTML, { offlineInteractive: true });
      expect(iframe).toHaveAttribute('sandbox', 'allow-scripts');
      expect(screen.queryByTestId('html-viewer-enable-scripts')).toBeNull();
      expect(screen.getByTestId('html-viewer-offline-interactive-badge')).toBeInTheDocument();
      expect(
        screen.getByText(
          'Offline interactive artifact (sandboxed, network blocked) — safe interactive plots with zero access to the app, files, or network.'
        )
      ).toBeInTheDocument();

      expect(screen.getByTestId('interactive-artifact-provenance')).toBeInTheDocument();
      expect(screen.getByTestId('interactive-artifact-runtime')).toHaveTextContent('uv · locked');
      expect(screen.getByTestId('interactive-artifact-verification-status')).toHaveTextContent(
        'Byte-identical verified'
      );

      fireEvent.click(screen.getByTestId('interactive-artifact-open-script'));
      expect(mocks.openInFocusedPanel).toHaveBeenCalledWith(
        'text',
        '/ws/scripts/dms_plot.py',
        'dms_plot.py'
      );
    });

    it('opens self-contained .dnaforge-view.html artifacts directly in offline interactive mode without a receipt', async () => {
      const open = vi.fn(
        async (html: string, _options?: { offlineInteractive?: boolean }) =>
          `waypoint-html-viewer://document/named-${html.length}`
      );
      mocks.htmlViewerDocuments = { open, close: vi.fn(async () => undefined) };
      mocks.readTextFile.mockResolvedValue(INTERACTIVE_HTML);

      render(<HtmlViewerTab filePath="/ws/volcano.dnaforge-view.html" />);

      const iframe = await screen.findByTestId('html-viewer-iframe');
      expect(open).toHaveBeenCalledWith(INTERACTIVE_HTML, { offlineInteractive: true });
      expect(iframe).toHaveAttribute('sandbox', 'allow-scripts');
      expect(screen.queryByTestId('interactive-artifact-provenance')).toBeNull();
    });

    it('reruns the generating script with preserved parameters and reloads the updated HTML and receipt in place', async () => {
      const open = vi.fn(
        async (html: string, _options?: { offlineInteractive?: boolean }) =>
          `waypoint-html-viewer://document/v-${html.length}`
      );
      const close = vi.fn(async () => undefined);
      mocks.htmlViewerDocuments = { open, close };

      let currentHtml = INTERACTIVE_HTML;
      let currentReceipt = makeReceipt({ verificationStatus: 'first_run' });
      mocks.exists.mockImplementation(async (path: string) => path === RECEIPT_PATH);
      mocks.readTextFile.mockImplementation(async (path: string) =>
        path === RECEIPT_PATH ? JSON.stringify(currentReceipt) : currentHtml
      );
      mocks.runCodeArtifact.mockImplementation(async () => {
        currentHtml = `${INTERACTIVE_HTML}<!-- updated -->`;
        currentReceipt = makeReceipt({ verificationStatus: 'verified_identical' });
        return currentReceipt;
      });

      render(<HtmlViewerTab filePath={ARTIFACT_PATH} />);

      expect(
        await screen.findByTestId('interactive-artifact-verification-status')
      ).toHaveTextContent('First run');

      fireEvent.click(screen.getByTestId('interactive-artifact-rerun'));

      await waitFor(() =>
        expect(mocks.runCodeArtifact).toHaveBeenCalledWith({
          workspaceRoot: '/ws',
          scriptPath: '/ws/scripts/dms_plot.py',
          workingDir: '/ws/scripts',
          outputDir: '/ws/scripts/.dnaforge-outputs/dms_plot',
          inputPaths: ['data/dms.csv'],
          lockMode: 'require_lock',
        })
      );

      await waitFor(() =>
        expect(screen.getByTestId('interactive-artifact-verification-status')).toHaveTextContent(
          'Byte-identical verified'
        )
      );
      expect(open).toHaveBeenLastCalledWith(`${INTERACTIVE_HTML}<!-- updated -->`, {
        offlineInteractive: true,
      });
    });

    it('refuses auto-interactive mode when HTML references external https URLs', async () => {
      const open = vi.fn(
        async (html: string, _options?: { offlineInteractive?: boolean }) =>
          `waypoint-html-viewer://document/ext-${html.length}`
      );
      mocks.htmlViewerDocuments = { open, close: vi.fn(async () => undefined) };
      const receipt = makeReceipt();
      mocks.exists.mockImplementation(async (path: string) => path === RECEIPT_PATH);
      mocks.readTextFile.mockImplementation(async (path: string) =>
        path === RECEIPT_PATH ? JSON.stringify(receipt) : EXTERNAL_HTML
      );

      render(<HtmlViewerTab filePath={ARTIFACT_PATH} />);

      const iframe = await screen.findByTestId('html-viewer-iframe');
      expect(open).toHaveBeenCalledWith(EXTERNAL_HTML);
      expect(iframe).toHaveAttribute('sandbox', '');
      expect(screen.getByTestId('html-viewer-enable-scripts')).not.toBeChecked();
      expect(screen.queryByTestId('html-viewer-offline-interactive-badge')).toBeNull();
      expect(screen.getByTestId('interactive-artifact-provenance')).toBeInTheDocument();
    });

    it('dispatches allowlisted postMessage actions only from the matching offline-interactive iframe and posts results back', async () => {
      const open = vi.fn(
        async (html: string, _options?: { offlineInteractive?: boolean }) =>
          `waypoint-html-viewer://document/bridge-${html.length}`
      );
      mocks.htmlViewerDocuments = { open, close: vi.fn(async () => undefined) };
      const receipt = makeReceipt();
      mocks.exists.mockImplementation(async (path: string) => path === RECEIPT_PATH);
      mocks.readTextFile.mockImplementation(async (path: string) =>
        path === RECEIPT_PATH ? JSON.stringify(receipt) : INTERACTIVE_HTML
      );
      mocks.dispatchArtifactBridgeAction
        .mockResolvedValueOnce({
          ok: true,
          action: 'focus-residue',
          summary: 'Focused chain A residue 42',
        })
        .mockResolvedValueOnce({
          ok: true,
          action: 'navigate-genome',
          summary: 'Navigated to chr1:100-500',
        })
        .mockResolvedValueOnce({
          ok: true,
          action: 'open-file',
          summary: 'Opened dms.csv',
        });

      render(<HtmlViewerTab filePath={ARTIFACT_PATH} />);

      const iframe = (await screen.findByTestId('html-viewer-iframe')) as HTMLIFrameElement;
      const postMessage = vi.fn();
      const frameWindow = { postMessage } as unknown as Window;
      Object.defineProperty(iframe, 'contentWindow', {
        value: frameWindow,
        configurable: true,
      });

      const foreignWindow = { postMessage: vi.fn() } as unknown as Window;
      window.dispatchEvent(
        new MessageEvent('message', {
          source: foreignWindow,
          data: {
            type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
            action: 'focus-residue',
            residueNumber: 42,
            chain: 'A',
            requestId: 'foreign-req',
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
            residueNumber: 42,
            chain: 'A',
            requestId: 'req-1',
          },
        })
      );

      await waitFor(() =>
        expect(mocks.dispatchArtifactBridgeAction).toHaveBeenCalledWith(
          {
            action: 'focus-residue',
            residueNumber: 42,
            chain: 'A',
            requestId: 'req-1',
          },
          { workspaceRoot: null }
        )
      );
      await waitFor(() =>
        expect(postMessage).toHaveBeenCalledWith(
          {
            type: ARTIFACT_BRIDGE_RESULT_TYPE,
            requestId: 'req-1',
            ok: true,
            action: 'focus-residue',
            summary: 'Focused chain A residue 42',
            code: undefined,
          },
          '*'
        )
      );
      expect(screen.getByTestId('html-viewer-bridge-status')).toHaveTextContent(
        'Focused chain A residue 42'
      );

      window.dispatchEvent(
        new MessageEvent('message', {
          source: frameWindow,
          data: {
            type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
            action: 'navigate-genome',
            chrom: 'chr1',
            start0: 100,
            end0: 500,
            requestId: 'req-2',
          },
        })
      );
      await waitFor(() =>
        expect(mocks.dispatchArtifactBridgeAction).toHaveBeenCalledWith(
          {
            action: 'navigate-genome',
            chrom: 'chr1',
            start0: 100,
            end0: 500,
            requestId: 'req-2',
          },
          { workspaceRoot: null }
        )
      );

      act(() => {
        useWorkspaceStore.setState({
          folders: [{ path: '/ws/scripts', name: 'scripts', addedAt: 1 }],
        });
      });
      window.dispatchEvent(
        new MessageEvent('message', {
          source: frameWindow,
          data: {
            type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
            action: 'open-file',
            relativePath: 'data/dms.csv',
            requestId: 'req-3',
          },
        })
      );
      await waitFor(() =>
        expect(mocks.dispatchArtifactBridgeAction).toHaveBeenCalledWith(
          {
            action: 'open-file',
            relativePath: 'data/dms.csv',
            requestId: 'req-3',
          },
          { workspaceRoot: '/ws/scripts' }
        )
      );
    });

    it('ignores bridge messages for plain non-interactive HTML even when scripts are enabled', async () => {
      mocks.readTextFile.mockResolvedValue(SAMPLE_HTML);
      render(<HtmlViewerTab filePath="/ws/plain.html" />);

      await screen.findByTestId('html-viewer-iframe');
      fireEvent.click(screen.getByTestId('html-viewer-enable-scripts'));

      const iframe = screen.getByTestId('html-viewer-iframe') as HTMLIFrameElement;
      const postMessage = vi.fn();
      const frameWindow = { postMessage } as unknown as Window;
      Object.defineProperty(iframe, 'contentWindow', {
        value: frameWindow,
        configurable: true,
      });

      window.dispatchEvent(
        new MessageEvent('message', {
          source: frameWindow,
          data: {
            type: ARTIFACT_BRIDGE_MESSAGE_TYPE,
            action: 'focus-residue',
            residueNumber: 10,
            requestId: 'plain-req',
          },
        })
      );

      expect(mocks.dispatchArtifactBridgeAction).not.toHaveBeenCalled();
      expect(postMessage).not.toHaveBeenCalled();
    });
  });
});
