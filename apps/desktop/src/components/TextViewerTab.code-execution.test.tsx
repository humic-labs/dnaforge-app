/** @vitest-environment jsdom */
import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import type { OperationSnapshot } from '@waypoint/api-client';
import type { CodeExecutionReceipt } from '../features/code-execution';

const mocks = vi.hoisted(() => ({
  readFile: vi.fn(),
  readTextFile: vi.fn(),
  writeTextFileAtomic: vi.fn(),
  stat: vi.fn(),
  exists: vi.fn(),
  openInFocusedPanel: vi.fn(),
  runCodeArtifact: vi.fn(),
  cancelCodeExecutionOperation: vi.fn(),
  workspaceFolders: [{ path: '/ws', name: 'ws', addedAt: 0 }],
  terminal: undefined as Record<string, unknown> | undefined,
  runInIntegratedTerminal: vi.fn(),
}));

vi.mock('../utils/environment', () => ({
  isBrowserOnly: () => true,
  isHostedBrowserRuntime: () => false,
}));

vi.mock('../platform', () => ({
  platform: () => ({
    fs: {
      readFile: mocks.readFile,
      readTextFile: mocks.readTextFile,
      writeTextFileAtomic: mocks.writeTextFileAtomic,
      readDir: vi.fn().mockResolvedValue([]),
      mkdir: vi.fn().mockResolvedValue(undefined),
      stat: mocks.stat,
      exists: mocks.exists,
      rename: vi.fn().mockResolvedValue(undefined),
    },
    terminal: mocks.terminal,
  }),
}));

vi.mock('../features/terminal/terminal-events', () => ({
  runInIntegratedTerminal: mocks.runInIntegratedTerminal,
}));

vi.mock('../stores/workspaceStore', () => ({
  useWorkspaceStore: Object.assign(
    (selector: (state: { folders: typeof mocks.workspaceFolders }) => unknown) =>
      selector({ folders: mocks.workspaceFolders }),
    { getState: () => ({ folders: mocks.workspaceFolders }) }
  ),
}));

vi.mock('../features/canvas/store', () => ({
  useCanvasStore: Object.assign(
    (selector: (state: unknown) => unknown) =>
      selector({
        openInFocusedPanel: mocks.openInFocusedPanel,
        panels: {},
        focusedPanelId: null,
      }),
    {
      getState: () => ({
        openInFocusedPanel: mocks.openInFocusedPanel,
        panels: {},
      }),
    }
  ),
}));

vi.mock('../features/code-execution', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../features/code-execution')>();
  return {
    ...actual,
    runCodeArtifact: mocks.runCodeArtifact,
    cancelCodeExecutionOperation: mocks.cancelCodeExecutionOperation,
  };
});

function MockCodeEditor({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <textarea
      data-testid="text-editor-textarea"
      value={value}
      onChange={(event) => onChange(event.target.value)}
    />
  );
}

vi.mock('./CodeEditor', () => ({
  __esModule: true,
  default: MockCodeEditor,
  CodeEditor: MockCodeEditor,
}));

import { TextViewerTab } from './TextViewerTab';

const SHA = 'a'.repeat(64);
const SCRIPT_PATH = '/ws/scripts/dms_plot.py';
const RECEIPT_PATH = '/ws/scripts/.dnaforge-outputs/dms_plot/.dnaforge-run.json';

function makeReceipt(overrides: Partial<CodeExecutionReceipt> = {}): CodeExecutionReceipt {
  return {
    runId: 'run-1',
    workspaceRoot: '/ws',
    scriptPath: SCRIPT_PATH,
    scriptSha256: SHA,
    workingDir: '/ws/scripts',
    outputDir: '/ws/scripts/.dnaforge-outputs/dms_plot',
    receiptPath: RECEIPT_PATH,
    runtime: {
      runtime: 'uv',
      executable: '/usr/local/bin/uv',
      command: ['uv', 'run', '--frozen', '--script', SCRIPT_PATH],
      manifestPath: SCRIPT_PATH,
      manifestSha256: SHA,
      lockfilePath: `${SCRIPT_PATH}.lock`,
      lockfileSha256: SHA,
      lockStatus: 'locked',
      lockCreated: false,
    },
    inputs: [],
    outputs: [
      {
        relativePath: 'summary.csv',
        absolutePath: '/ws/scripts/.dnaforge-outputs/dms_plot/summary.csv',
        sha256: SHA,
        sizeBytes: 64,
        kind: 'table',
        interactiveOfflineSafe: null,
      },
      {
        relativePath: 'dms_heatmap.html',
        absolutePath: '/ws/scripts/.dnaforge-outputs/dms_plot/dms_heatmap.html',
        sha256: SHA,
        sizeBytes: 2048,
        kind: 'interactive_view',
        interactiveOfflineSafe: true,
      },
    ],
    interactiveViews: [
      {
        relativePath: 'dms_heatmap.html',
        absolutePath: '/ws/scripts/.dnaforge-outputs/dms_plot/dms_heatmap.html',
        sha256: SHA,
        sizeBytes: 2048,
        kind: 'interactive_view',
        interactiveOfflineSafe: true,
      },
    ],
    verificationStatus: 'first_run',
    verificationDiff: null,
    exitCode: 0,
    durationMs: 420,
    stdoutTail: 'Generated DMS heatmap\n',
    stderrTail: '',
    provenanceFingerprint: `code-run-v1:sha256:${SHA}`,
    ...overrides,
  };
}

describe('TextViewerTab reproducible code execution', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal('crypto', webcrypto);
    const scriptBytes = new TextEncoder().encode('print("hello")\n');
    mocks.stat.mockResolvedValue({
      size: scriptBytes.byteLength,
      isFile: true,
      isDirectory: false,
      mtime: 1,
    });
    mocks.readFile.mockResolvedValue(scriptBytes);
    mocks.exists.mockResolvedValue(false);
    mocks.readTextFile.mockRejectedValue(new Error('ENOENT'));
    mocks.writeTextFileAtomic.mockResolvedValue(undefined);
    mocks.cancelCodeExecutionOperation.mockResolvedValue({ accepted: true, outcome: 'requested' });
    mocks.terminal = undefined;
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it('runs a script, displays verification metadata and sorted output chips, and opens interactive views', async () => {
    const firstRun = makeReceipt({ verificationStatus: 'first_run' });
    const verifiedRerun = makeReceipt({
      runId: 'run-2',
      verificationStatus: 'verified_identical',
      durationMs: 1250,
    });
    mocks.runCodeArtifact
      .mockResolvedValueOnce(firstRun)
      .mockResolvedValueOnce(verifiedRerun);

    render(<TextViewerTab filePath={SCRIPT_PATH} />);

    const runButton = await screen.findByTestId('code-artifact-run');
    expect(screen.queryByTestId('text-editor-run-menu-trigger')).toBeNull();
    expect(screen.queryByTestId('code-artifact-verify-rerun')).toBeNull();

    fireEvent.click(runButton);

    await waitFor(() =>
      expect(mocks.runCodeArtifact).toHaveBeenCalledWith(
        {
          workspaceRoot: '/ws',
          scriptPath: SCRIPT_PATH,
          runtime: 'auto',
          lockMode: 'lock_if_missing',
        },
        expect.objectContaining({
          signal: expect.any(AbortSignal),
          onStarted: expect.any(Function),
        })
      )
    );

    expect(await screen.findByTestId('code-artifact-run-strip')).toBeInTheDocument();
    expect(screen.getByTestId('code-artifact-verification-status')).toHaveTextContent('First run');
    expect(screen.getByTestId('code-artifact-runtime')).toHaveTextContent('uv · locked');
    expect(screen.getByTestId('code-artifact-duration')).toHaveTextContent('420 ms');

    const chips = screen.getAllByTestId('code-artifact-output-chip');
    expect(chips.map((chip) => chip.textContent)).toEqual(['dms_heatmap.html', 'summary.csv']);

    fireEvent.click(chips[0]);
    expect(mocks.openInFocusedPanel).toHaveBeenCalledWith(
      'html',
      '/ws/scripts/.dnaforge-outputs/dms_plot/dms_heatmap.html',
      'dms_heatmap.html'
    );

    fireEvent.click(screen.getByTestId('text-editor-run-menu-trigger'));
    const verifyButton = await screen.findByTestId('code-artifact-verify-rerun');
    fireEvent.click(verifyButton);

    await waitFor(() =>
      expect(mocks.runCodeArtifact).toHaveBeenLastCalledWith(
        {
          workspaceRoot: '/ws',
          scriptPath: SCRIPT_PATH,
          runtime: 'auto',
          lockMode: 'require_lock',
        },
        expect.objectContaining({ signal: expect.any(AbortSignal) })
      )
    );

    await waitFor(() =>
      expect(screen.getByTestId('code-artifact-verification-status')).toHaveTextContent(
        'Byte-identical verified'
      )
    );
    expect(screen.getByTestId('code-artifact-duration')).toHaveTextContent('1.3 s');
  });

  it('loads an existing .dnaforge-run.json receipt on mount and toggles logs', async () => {
    const existingReceipt = makeReceipt({
      verificationStatus: 'verified_identical',
      runtime: {
        runtime: 'pixi',
        executable: '/usr/local/bin/pixi',
        command: ['pixi', 'run', '--frozen', 'python', SCRIPT_PATH],
        manifestPath: '/ws/pixi.toml',
        manifestSha256: SHA,
        lockfilePath: '/ws/pixi.lock',
        lockfileSha256: SHA,
        lockStatus: 'locked',
        lockCreated: false,
      },
      stdoutTail: 'rendered 128 variants\n',
      stderrTail: 'warning: minor clip\n',
    });
    mocks.exists.mockImplementation(async (path: string) => path === RECEIPT_PATH);
    mocks.readTextFile.mockImplementation(async (path: string) => {
      if (path === RECEIPT_PATH) return JSON.stringify(existingReceipt);
      throw new Error('ENOENT');
    });

    render(<TextViewerTab filePath={SCRIPT_PATH} />);

    expect(await screen.findByTestId('code-artifact-run-strip')).toBeInTheDocument();
    expect(screen.getByTestId('code-artifact-verification-status')).toHaveTextContent(
      'Byte-identical verified'
    );
    expect(screen.getByTestId('code-artifact-runtime')).toHaveTextContent('pixi · locked');
    fireEvent.click(screen.getByTestId('text-editor-run-menu-trigger'));
    expect(await screen.findByTestId('code-artifact-verify-rerun')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('code-artifact-logs-toggle'));
    const logs = screen.getByTestId('code-artifact-logs');
    expect(logs.textContent).toContain('rendered 128 variants');
    expect(logs.textContent).toContain('[stderr]');
    expect(logs.textContent).toContain('warning: minor clip');
  });

  it('shows a Cancel button while executing and forwards cancellation to the active operation', async () => {
    let rejectRun!: (error: Error) => void;
    mocks.runCodeArtifact.mockImplementation(
      (_input: unknown, options?: { onStarted?: (snapshot: OperationSnapshot) => void }) => {
        options?.onStarted?.({
          id: 'op-active-42',
          kind: 'code-execution',
          kind_contract_version: 1,
          state: 'running',
          version: 1,
          created_at: 1,
          updated_at: 1,
          actor_id: 'human',
          actor_kind: 'human',
          channel: 'desktop_ui',
          owner_instance_id: 'owner-1',
          cancellation_availability: 'available',
          cancellation_mode: 'cooperative',
          subject: { scope_id: 'ws', subject_id: 'sub', input_revision: 'rev' },
        });
        return new Promise<CodeExecutionReceipt>((_resolve, reject) => {
          rejectRun = reject;
        });
      }
    );

    render(<TextViewerTab filePath={SCRIPT_PATH} />);

    fireEvent.click(await screen.findByTestId('code-artifact-run'));

    const cancelButton = await screen.findByTestId('code-artifact-cancel');
    expect(cancelButton).not.toBeDisabled();

    fireEvent.click(cancelButton);
    expect(mocks.cancelCodeExecutionOperation).toHaveBeenCalledWith('op-active-42');

    rejectRun(new Error('Code execution was canceled.'));
    expect(await screen.findByTestId('code-artifact-run-error')).toHaveTextContent(
      'We couldn’t complete that action. Try again.'
    );
  });

  it('saves dirty script edits before running the code artifact', async () => {
    const order: string[] = [];
    mocks.writeTextFileAtomic.mockImplementation(async () => {
      order.push('save');
    });
    mocks.runCodeArtifact.mockImplementation(async () => {
      order.push('run');
      return makeReceipt({ verificationStatus: 'first_run' });
    });

    render(<TextViewerTab filePath={SCRIPT_PATH} />);

    const editor = await screen.findByTestId('text-editor-textarea');
    fireEvent.change(editor, { target: { value: 'print("updated")\n' } });
    expect(await screen.findByText('Modified')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('code-artifact-run'));

    await waitFor(() => expect(mocks.runCodeArtifact).toHaveBeenCalledOnce());
    expect(order).toEqual(['save', 'run']);
    expect(mocks.writeTextFileAtomic).toHaveBeenCalledWith(
      expect.objectContaining({
        path: SCRIPT_PATH,
        content: 'print("updated")\n',
      })
    );
  });

  it('does not show reproducible run controls for non-runnable text files', async () => {
    render(<TextViewerTab filePath="/ws/notes.md" />);
    await screen.findByTestId('text-editor-textarea');
    expect(screen.queryByTestId('code-artifact-run')).toBeNull();
    expect(screen.queryByTestId('code-artifact-run-strip')).toBeNull();
    expect(screen.queryByTestId('text-editor-run-menu-trigger')).toBeNull();
  });

  it('consolidates Verify rerun and terminal run actions inside the single Run options menu', async () => {
    mocks.terminal = {};
    const existingReceipt = makeReceipt({ verificationStatus: 'verified_identical' });
    mocks.exists.mockImplementation(async (path: string) => path === RECEIPT_PATH);
    mocks.readTextFile.mockImplementation(async (path: string) => {
      if (path === RECEIPT_PATH) return JSON.stringify(existingReceipt);
      throw new Error('ENOENT');
    });

    render(<TextViewerTab filePath={SCRIPT_PATH} />);

    expect(await screen.findByTestId('code-artifact-run')).toBeInTheDocument();
    expect(screen.queryByText('Run saved file')).toBeNull();
    expect(screen.queryByText('Run selection')).toBeNull();
    expect(screen.queryByText('Run in new terminal')).toBeNull();

    fireEvent.click(screen.getByTestId('text-editor-run-menu-trigger'));

    expect(await screen.findByTestId('code-artifact-verify-rerun')).toBeInTheDocument();
    const runFileItem = screen.getByTestId('text-editor-run-terminal-file');
    expect(screen.getByTestId('text-editor-run-terminal-selection')).toBeInTheDocument();
    expect(screen.getByTestId('text-editor-run-terminal-new')).toBeInTheDocument();

    fireEvent.click(runFileItem);
    expect(mocks.runInIntegratedTerminal).toHaveBeenCalledWith({ filePath: SCRIPT_PATH });
  });

  it('surfaces script failure exit code and stderr excerpt in the expandable logs panel', async () => {
    const { CodeExecutionFailureError } = await import('../features/code-execution');
    mocks.runCodeArtifact.mockRejectedValueOnce(
      new CodeExecutionFailureError(
        'Script exited with code 1: ModuleNotFoundError: No module named pydeseq2',
        { code: 'CODE_EXECUTION_NONZERO_EXIT', state: 'failed', operationId: 'op-fail-1' }
      )
    );

    render(<TextViewerTab filePath={SCRIPT_PATH} />);

    fireEvent.click(await screen.findByTestId('code-artifact-run'));

    expect(await screen.findByTestId('code-artifact-run-error')).toBeInTheDocument();
    const logs = await screen.findByTestId('code-artifact-logs');
    expect(logs).toHaveTextContent('CODE_EXECUTION_NONZERO_EXIT');
    expect(logs).toHaveTextContent('ModuleNotFoundError: No module named pydeseq2');
  });
});
