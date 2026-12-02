// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { TextViewerTab } from './TextViewerTab';
import { useWorkspaceStore } from '../stores/workspaceStore';
import { MAX_SEQUENCE_TEXT_RANGE_BYTES } from '../shared/sequence-text-range';

const mocks = vi.hoisted(() => ({
  stat: vi.fn(),
  readFile: vi.fn(),
  readSequenceTextRange: vi.fn(),
  writeTextFile: vi.fn(),
  updateTabByEntityId: vi.fn(),
}));

vi.mock('../utils/environment', () => ({
  isBrowserOnly: () => false,
  isHostedBrowserRuntime: () => false,
}));

vi.mock('../platform', () => ({
  platform: () => ({
    fs: {
      stat: mocks.stat,
      readFile: mocks.readFile,
      readSequenceTextRange: mocks.readSequenceTextRange,
      readTextFile: vi.fn(),
      writeTextFile: mocks.writeTextFile,
    },
  }),
}));

vi.mock('../features/canvas/store', () => {
  const state = { panels: {}, updateTabByEntityId: mocks.updateTabByEntityId };
  return {
    useCanvasStore: Object.assign((selector: (state: unknown) => unknown) => selector(state), {
      getState: () => state,
    }),
  };
});

vi.mock('./CodeEditor', () => ({
  __esModule: true,
  default: () => <div data-testid="code-editor-mounted" />,
}));

function encode(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

describe('TextViewerTab large preview', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useWorkspaceStore.setState({ folders: [{ path: '/ws', name: 'Project', addedAt: 1 }] });
  });

  afterEach(() => useWorkspaceStore.setState({ folders: [] }));

  it('loads a large project FASTQ through bounded reads when the text tab mounts', async () => {
    const size = 3 * 1024 ** 3;
    mocks.stat.mockResolvedValue({
      size,
      isFile: true,
      isDirectory: false,
      mtime: 0,
    });
    mocks.readSequenceTextRange.mockImplementation(async ({ length }: { length: number }) => {
      const bytes = new Uint8Array(length).fill(65);
      bytes.set(encode('@first_read\nACGTACGT\n+\nIIIIIIII\n'));
      return { bytes, revision: 'revision' };
    });

    render(<TextViewerTab filePath="/ws/huge.FQ" />);

    expect(await screen.findByText('@first_read')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Sequence text' })).toBeInTheDocument();
    expect(screen.getByRole('slider', { name: 'File position' })).toBeInTheDocument();
    expect(screen.getByText('huge.FQ')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Copy Path' })).toBeInTheDocument();
    expect(mocks.readSequenceTextRange).toHaveBeenCalledExactlyOnceWith({
      path: '/ws/huge.FQ',
      workspaceRoot: '/ws',
      expectedSize: size,
      offset: 0,
      length: MAX_SEQUENCE_TEXT_RANGE_BYTES,
    });
    expect(mocks.readFile).not.toHaveBeenCalled();
    expect(screen.queryByTestId('code-editor-mounted')).not.toBeInTheDocument();
  });

  it('keeps the sampled preview for other text files', async () => {
    const content = '@read_000001\nACGTACGTACGT\n+\nIIIIIIIIIIII\n';
    mocks.stat.mockResolvedValue({
      size: 10 * 1024 * 1024,
      isFile: true,
      isDirectory: false,
      mtime: 0,
    });
    mocks.readFile.mockResolvedValue(encode(content));

    render(<TextViewerTab filePath="/ws/notes.txt" />);

    expect(await screen.findByTestId('large-text-preview')).toBeInTheDocument();
    expect(screen.getByText('notes.txt')).toBeInTheDocument();
    expect(screen.getByText('10.0 MB')).toBeInTheDocument();
    expect(screen.getByText(/showing the first/i)).toBeInTheDocument();
    expect(screen.getByText(/@read_000001/)).toBeInTheDocument();
    expect(screen.queryByText('Failed to load file')).not.toBeInTheDocument();
    expect(screen.queryByTestId('code-editor-mounted')).not.toBeInTheDocument();
  });

  it('does not use project streaming for a retained external FASTQ', async () => {
    mocks.stat.mockResolvedValue({
      size: 80 * 1024 * 1024,
      isFile: true,
      isDirectory: false,
      mtime: 0,
    });

    render(
      <TextViewerTab filePath="/ws/archive/huge.fastq" sourceFileName="huge.fastq" readOnly />
    );

    expect(await screen.findByTestId('large-text-preview')).toBeInTheDocument();
    expect(screen.getByText('80.0 MB')).toBeInTheDocument();
    expect(screen.getByText(/Preview is skipped/i)).toBeInTheDocument();
    expect(mocks.readSequenceTextRange).not.toHaveBeenCalled();
    expect(mocks.readFile).not.toHaveBeenCalled();
    expect(screen.queryByTestId('code-editor-mounted')).not.toBeInTheDocument();
  });
});
