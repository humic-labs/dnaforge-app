import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { stageLiteralOpenSnapshot } from '../features/document-opening/literal-open-snapshot';

const mocks = vi.hoisted(() => ({
  readTextFile: vi.fn(),
  htmlViewerDocuments: undefined as
    | { open: (html: string) => Promise<string>; close: (url: string) => Promise<void> }
    | undefined,
}));

vi.mock('../platform', () => ({
  platform: () => ({
    fs: { readTextFile: mocks.readTextFile },
    htmlViewerDocuments: mocks.htmlViewerDocuments,
  }),
}));

vi.mock('../hooks/resolveFilePath', () => ({
  resolveFilePathWithFallback: (p: string) => p,
}));

import { HtmlViewerTab } from './HtmlViewerTab';

const SAMPLE_HTML = '<html><body><h1>QC Report</h1><p>passed</p></body></html>';

describe('HtmlViewerTab ', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.readTextFile.mockResolvedValue(SAMPLE_HTML);
    mocks.htmlViewerDocuments = undefined;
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
});
