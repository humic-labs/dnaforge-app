import { z } from 'zod';
import { isPathInsideBoundary } from '@waypoint/scientific-artifacts/shared/path-boundary';
import type { WorkspaceFolder } from '../../../stores/workspaceStore';
import {
  CodeExecutionFailureError,
  extractCodeExecutionErrorDetail,
  isRunnableCodeArtifactFile,
  runCodeArtifact,
  type CodeExecutionReceipt,
} from '../../code-execution';
import { resultTool, toolFailure, toolSuccess } from '../../agent-bridge/public/tool-result';
import { getUserFolders, resolveMultiRootPath } from './path-utils';

const boundedPath = z.string().trim().min(1).max(4096);

export const runCodeArtifactSchema = z
  .object({
    scriptPath: boundedPath.describe(
      'Path to a runnable script (.py, .R, .sh, .js, .mjs, .jl) inside an open DNAForge project. With multiple projects open, prefix relative paths with the project name.'
    ),
    runtime: z
      .enum(['auto', 'uv', 'pixi', 'direct'])
      .optional()
      .describe('Execution runtime. Defaults to "auto" (prefers PEP 723 uv, pixi.toml, or uv project).'),
    lockMode: z
      .enum(['lock_if_missing', 'require_lock', 'allow_unpinned'])
      .optional()
      .describe(
        'Environment locking policy. Defaults to "lock_if_missing"; use "require_lock" to verify byte-identical repeatability against an existing lockfile.'
      ),
    args: z.array(z.string().max(1024)).max(64).optional().describe('Optional CLI arguments passed to the script.'),
    inputPaths: z
      .array(boundedPath)
      .max(64)
      .optional()
      .describe('Optional project file paths hashed into the run receipt for input provenance.'),
    outputDir: boundedPath
      .optional()
      .describe('Optional project subdirectory for outputs; defaults to <scriptDir>/.dnaforge-outputs/<scriptStem>.'),
    workingDir: boundedPath
      .optional()
      .describe('Optional working directory inside the same project; defaults to the script parent directory.'),
    pixiEnvironment: z
      .string()
      .trim()
      .min(1)
      .max(128)
      .optional()
      .describe('Optional named pixi environment when running under pixi.'),
    deterministicEnv: z
      .boolean()
      .optional()
      .describe('Apply deterministic environment variables (PYTHONHASHSEED=0, TZ=UTC, single-threaded BLAS). Defaults to true.'),
    timeoutSeconds: z
      .number()
      .int()
      .min(5)
      .max(3600)
      .optional()
      .describe('Maximum execution time in seconds (5–3600). Defaults to 600.'),
  })
  .strict();

export type RunCodeArtifactInput = z.infer<typeof runCodeArtifactSchema>;

const outputRecordSchema = z
  .object({
    relativePath: z.string(),
    absolutePath: z.string(),
    sha256: z.string(),
    sizeBytes: z.number().int().nonnegative(),
    kind: z.string(),
    interactiveOfflineSafe: z.boolean().nullable(),
  })
  .strict();

export const runCodeArtifactOutputSchema = z
  .object({
    ok: z.literal(true),
    runId: z.string(),
    workspaceRoot: z.string(),
    scriptPath: z.string(),
    outputDir: z.string(),
    receiptPath: z.string().nullable(),
    runtime: z.enum(['uv', 'pixi', 'direct']),
    lockStatus: z.enum(['locked', 'inline_pinned', 'unpinned']),
    lockCreated: z.boolean(),
    verificationStatus: z.enum([
      'first_run',
      'verified_identical',
      'outputs_changed',
      'unverified_environment',
    ]),
    verificationDiff: z.string().nullable(),
    exitCode: z.number().int(),
    durationMs: z.number().int().nonnegative(),
    outputs: z.array(outputRecordSchema),
    interactiveViews: z.array(outputRecordSchema),
    stdoutTail: z.string(),
    stderrTail: z.string(),
  })
  .strict();

export const RUN_CODE_ARTIFACT_DESCRIPTION =
  'Execute a plain-code scientific analysis script (.py, .R, .sh, .js, .mjs, .jl) inside an open DNAForge project through the managed reproducible runtime (uv, pixi, or direct). Injects DNAFORGE_OUTPUT_DIR, DNAFORGE_WORKSPACE_ROOT, DNAFORGE_SCRIPT_PATH, DNAFORGE_CACHE_DIR, DNAFORGE_ALIGNER_INDEX_DIR, and space-free DNAFORGE_TEMP_DIR, writes a hashed .dnaforge-run.json provenance receipt, classifies offline-safe interactive HTML artifacts, and verifies byte-identical repeatability on reruns with lockMode:"require_lock". Returns structured outputs, verification status, and stdout/stderr diagnostics.';

function failRun(code: string, error: string, stateChanged: false | 'unknown' = false) {
  return toolFailure({
    code,
    error,
    retriable: false,
    stateChanged,
    partialEffects: [],
  });
}

function resolveInsideSameProject(
  userFolders: WorkspaceFolder[],
  projectRoot: string,
  rawPath: string,
  label: string
): string {
  const resolved = resolveMultiRootPath(userFolders, rawPath);
  if (!isPathInsideBoundary(resolved.absolutePath, projectRoot)) {
    throw new Error(`${label} must resolve inside the same open project as scriptPath.`);
  }
  return resolved.absolutePath;
}

export function createRunCodeArtifactTool(
  folders: WorkspaceFolder[],
  dependencies?: { readonly execute?: typeof runCodeArtifact }
) {
  const executeArtifact = dependencies?.execute ?? runCodeArtifact;

  return resultTool({
    description: RUN_CODE_ARTIFACT_DESCRIPTION,
    inputSchema: runCodeArtifactSchema as z.ZodTypeAny,
    execute: async (input: RunCodeArtifactInput, options?: { abortSignal?: AbortSignal }) => {
      if (options?.abortSignal?.aborted) {
        return failRun('CANCELLED', 'Code execution was cancelled before it started.');
      }
      const userFolders = getUserFolders(folders);
      if (userFolders.length === 0) {
        return failRun('NO_WORKSPACE', 'Open a project before running a reproducible code artifact.');
      }

      let workspaceRoot: string;
      let scriptPath: string;
      let outputDir: string | undefined;
      let workingDir: string | undefined;
      let inputPaths: string[] | undefined;

      try {
        const resolvedScript = resolveMultiRootPath(userFolders, input.scriptPath);
        workspaceRoot = resolvedScript.folder.path;
        scriptPath = resolvedScript.absolutePath;
        if (!isRunnableCodeArtifactFile(scriptPath)) {
          return failRun(
            'UNSUPPORTED_SCRIPT',
            `Script ${input.scriptPath} does not have a runnable extension (.py, .R, .sh, .js, .mjs, .jl).`
          );
        }
        if (input.outputDir) {
          outputDir = resolveInsideSameProject(userFolders, workspaceRoot, input.outputDir, 'outputDir');
        }
        if (input.workingDir) {
          workingDir = resolveInsideSameProject(userFolders, workspaceRoot, input.workingDir, 'workingDir');
        }
        if (input.inputPaths && input.inputPaths.length > 0) {
          inputPaths = input.inputPaths.map((item) =>
            resolveInsideSameProject(userFolders, workspaceRoot, item, 'inputPath')
          );
        }
      } catch (error) {
        return failRun(
          'INVALID_PATH',
          error instanceof Error ? error.message : 'Could not resolve script paths inside the open project.'
        );
      }

      const timeoutSeconds = input.timeoutSeconds ?? 600;
      try {
        const receipt: CodeExecutionReceipt = await executeArtifact(
          {
            workspaceRoot,
            scriptPath,
            runtime: input.runtime ?? 'auto',
            lockMode: input.lockMode ?? 'lock_if_missing',
            ...(input.args ? { args: input.args } : {}),
            ...(inputPaths ? { inputPaths } : {}),
            ...(outputDir ? { outputDir } : {}),
            ...(workingDir ? { workingDir } : {}),
            ...(input.pixiEnvironment ? { pixiEnvironment: input.pixiEnvironment } : {}),
            ...(input.deterministicEnv !== undefined
              ? { deterministicEnv: input.deterministicEnv }
              : {}),
            timeoutSeconds,
          },
          {
            ...(options?.abortSignal ? { signal: options.abortSignal } : {}),
            timeoutMs: (timeoutSeconds + 60) * 1000,
          }
        );

        return toolSuccess({
          runId: receipt.runId,
          workspaceRoot: receipt.workspaceRoot,
          scriptPath: receipt.scriptPath,
          outputDir: receipt.outputDir,
          receiptPath: receipt.receiptPath,
          runtime: receipt.runtime.runtime,
          lockStatus: receipt.runtime.lockStatus,
          lockCreated: receipt.runtime.lockCreated,
          verificationStatus: receipt.verificationStatus,
          verificationDiff: receipt.verificationDiff,
          exitCode: receipt.exitCode,
          durationMs: receipt.durationMs,
          outputs: receipt.outputs.map((item) => ({
            relativePath: item.relativePath,
            absolutePath: item.absolutePath,
            sha256: item.sha256,
            sizeBytes: item.sizeBytes,
            kind: item.kind,
            interactiveOfflineSafe: item.interactiveOfflineSafe,
          })),
          interactiveViews: receipt.interactiveViews.map((item) => ({
            relativePath: item.relativePath,
            absolutePath: item.absolutePath,
            sha256: item.sha256,
            sizeBytes: item.sizeBytes,
            kind: item.kind,
            interactiveOfflineSafe: item.interactiveOfflineSafe,
          })),
          stdoutTail: receipt.stdoutTail,
          stderrTail: receipt.stderrTail,
        });
      } catch (error) {
        const code =
          error instanceof CodeExecutionFailureError && error.code
            ? error.code
            : 'CODE_EXECUTION_FAILED';
        const message = extractCodeExecutionErrorDetail(error) ?? 'Code execution failed.';
        return failRun(code, message, 'unknown');
      }
    },
  });
}
