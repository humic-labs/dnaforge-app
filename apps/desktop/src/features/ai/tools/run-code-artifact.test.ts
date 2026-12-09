import { describe, expect, it, vi } from 'vitest';
import { CodeExecutionFailureError, type CodeExecutionReceipt } from '../../code-execution';
import {
  createRunCodeArtifactTool,
  runCodeArtifactOutputSchema,
  runCodeArtifactSchema,
} from './run-code-artifact';
import { execTool } from './test-helpers';

const SHA = 'a'.repeat(64);

function makeReceipt(overrides: Partial<CodeExecutionReceipt> = {}): CodeExecutionReceipt {
  return {
    runId: 'run-42',
    workspaceRoot: '/project',
    scriptPath: '/project/rnaseq/02_deseq2_and_explorer.py',
    scriptSha256: SHA,
    workingDir: '/project/rnaseq',
    outputDir: '/project/rnaseq/.dnaforge-outputs/02_deseq2_and_explorer',
    receiptPath: '/project/rnaseq/.dnaforge-outputs/02_deseq2_and_explorer/.dnaforge-run.json',
    runtime: {
      runtime: 'pixi',
      executable: '/opt/homebrew/bin/pixi',
      command: ['pixi', 'run', '--frozen', 'python', '/project/rnaseq/02_deseq2_and_explorer.py'],
      manifestPath: '/project/rnaseq/pixi.toml',
      manifestSha256: SHA,
      lockfilePath: '/project/rnaseq/pixi.lock',
      lockfileSha256: SHA,
      lockStatus: 'locked',
      lockCreated: false,
    },
    inputs: [],
    outputs: [
      {
        relativePath: 'explorer.html',
        absolutePath: '/project/rnaseq/.dnaforge-outputs/02_deseq2_and_explorer/explorer.html',
        sha256: SHA,
        sizeBytes: 1200,
        kind: 'interactive_view',
        interactiveOfflineSafe: true,
      },
      {
        relativePath: 'results.csv',
        absolutePath: '/project/rnaseq/.dnaforge-outputs/02_deseq2_and_explorer/results.csv',
        sha256: SHA,
        sizeBytes: 600,
        kind: 'table',
        interactiveOfflineSafe: null,
      },
    ],
    interactiveViews: [
      {
        relativePath: 'explorer.html',
        absolutePath: '/project/rnaseq/.dnaforge-outputs/02_deseq2_and_explorer/explorer.html',
        sha256: SHA,
        sizeBytes: 1200,
        kind: 'interactive_view',
        interactiveOfflineSafe: true,
      },
    ],
    verificationStatus: 'verified_identical',
    verificationDiff: null,
    exitCode: 0,
    durationMs: 1250,
    stdoutTail: 'PyDESeq2 complete',
    stderrTail: '',
    deterministicEnvApplied: { PYTHONHASHSEED: '0' },
    provenanceFingerprint: `code-run-v1:sha256:${SHA}`,
    ...overrides,
  };
}

describe('run_code_artifact agent tool', () => {
  const folders = [
    { path: '/project', name: 'My Project', addedAt: 0 },
    { path: '/other', name: 'Other Project', addedAt: 1 },
  ];

  it('grounds paths inside one open project and returns schema-valid provenance', async () => {
    const execute = vi.fn().mockResolvedValue(makeReceipt());
    const tool = createRunCodeArtifactTool(folders, { execute });
    const parsedInput = runCodeArtifactSchema.parse({
      scriptPath: 'My Project/rnaseq/02_deseq2_and_explorer.py',
      lockMode: 'require_lock',
      inputPaths: ['My Project/rnaseq/counts.txt'],
    });
    const result = await execTool(tool, parsedInput);
    expect(runCodeArtifactOutputSchema.parse(result)).toMatchObject({
      ok: true,
      runtime: 'pixi',
      lockStatus: 'locked',
      verificationStatus: 'verified_identical',
      interactiveViews: [{ relativePath: 'explorer.html', interactiveOfflineSafe: true }],
    });
    expect(execute).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceRoot: '/project',
        scriptPath: '/project/rnaseq/02_deseq2_and_explorer.py',
        inputPaths: ['/project/rnaseq/counts.txt'],
        lockMode: 'require_lock',
      }),
      expect.any(Object)
    );
  });

  it('rejects unsupported extensions and cross-project output or input paths', async () => {
    const execute = vi.fn();
    const tool = createRunCodeArtifactTool(folders, { execute });

    const badExt = await execTool<{ ok: false; code: string }>(tool, {
      scriptPath: 'My Project/notes.md',
    });
    expect(badExt).toMatchObject({ ok: false, code: 'UNSUPPORTED_SCRIPT' });

    const crossProject = await execTool<{ ok: false; code: string }>(tool, {
      scriptPath: 'My Project/rnaseq/02_deseq2_and_explorer.py',
      outputDir: 'Other Project/out',
    });
    expect(crossProject).toMatchObject({ ok: false, code: 'INVALID_PATH' });
    expect(execute).not.toHaveBeenCalled();
  });

  it('preserves structured failure codes and stderr details when execution fails', async () => {
    const execute = vi.fn().mockRejectedValue(
      new CodeExecutionFailureError('Script exited with code 1: KeyError: gene_id', {
        code: 'CODE_EXECUTION_NONZERO_EXIT',
        state: 'failed',
        operationId: 'op-99',
      })
    );
    const tool = createRunCodeArtifactTool(folders, { execute });
    const result = await execTool<{ ok: false; code: string; error: string }>(tool, {
      scriptPath: 'My Project/rnaseq/02_deseq2_and_explorer.py',
    });
    expect(result).toMatchObject({
      ok: false,
      code: 'CODE_EXECUTION_NONZERO_EXIT',
    });
    expect(result.error).toContain('KeyError: gene_id');
  });
});
