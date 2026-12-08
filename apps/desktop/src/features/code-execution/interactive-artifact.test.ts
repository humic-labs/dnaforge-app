// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  CODE_EXECUTION_RECEIPT_FILENAME,
  MAX_INTERACTIVE_HTML_BYTES,
  defaultOutputDirForScript,
  defaultReceiptPathForScript,
  findMatchingOutputRecord,
  formatExecutionDuration,
  isNamedInteractiveArtifactFile,
  isRunnableCodeArtifactFile,
  isSelfContainedInteractiveHtml,
  parseCodeExecutionReceipt,
  runtimeBadgeLabel,
  siblingReceiptPath,
  sortOutputArtifacts,
  verificationBadgeMeta,
} from './interactive-artifact';

const SHA_A = 'a'.repeat(64);
const SHA_B = 'b'.repeat(64);
const SHA_C = 'c'.repeat(64);

function makeReceiptJson(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    runId: 'run-1',
    workspaceRoot: '/ws',
    scriptPath: '/ws/scripts/dms_plot.py',
    scriptSha256: SHA_A,
    workingDir: '/ws/scripts',
    outputDir: '/ws/scripts/.dnaforge-outputs/dms_plot',
    receiptPath: '/ws/scripts/.dnaforge-outputs/dms_plot/.dnaforge-run.json',
    runtime: {
      runtime: 'uv',
      executable: '/usr/local/bin/uv',
      command: ['uv', 'run', '--frozen', '--script', '/ws/scripts/dms_plot.py'],
      manifestPath: '/ws/scripts/dms_plot.py',
      manifestSha256: SHA_A,
      lockfilePath: '/ws/scripts/dms_plot.py.lock',
      lockfileSha256: SHA_B,
      lockStatus: 'locked',
      lockCreated: false,
    },
    inputs: [
      {
        relativePath: 'data/scores.csv',
        absolutePath: '/ws/data/scores.csv',
        sha256: SHA_C,
        sizeBytes: 128,
        kind: 'table',
        interactiveOfflineSafe: null,
      },
    ],
    outputs: [
      {
        relativePath: 'summary.csv',
        absolutePath: '/ws/scripts/.dnaforge-outputs/dms_plot/summary.csv',
        sha256: SHA_B,
        sizeBytes: 64,
        kind: 'table',
        interactiveOfflineSafe: null,
      },
      {
        relativePath: 'dms_heatmap.html',
        absolutePath: '/ws/scripts/.dnaforge-outputs/dms_plot/dms_heatmap.html',
        sha256: SHA_C,
        sizeBytes: 2048,
        kind: 'interactive_view',
        interactiveOfflineSafe: true,
      },
    ],
    interactiveViews: [
      {
        relativePath: 'dms_heatmap.html',
        absolutePath: '/ws/scripts/.dnaforge-outputs/dms_plot/dms_heatmap.html',
        sha256: SHA_C,
        sizeBytes: 2048,
        kind: 'interactive_view',
        interactiveOfflineSafe: true,
      },
    ],
    verificationStatus: 'verified_identical',
    verificationDiff: {
      comparedReceiptId: 'run-0',
      added: [],
      removed: [],
      changed: [],
      unchanged: ['dms_heatmap.html', 'summary.csv'],
    },
    exitCode: 0,
    durationMs: 420,
    stdoutTail: 'wrote dms_heatmap.html\n',
    stderrTail: '',
    provenanceFingerprint: `code-run-v1:sha256:${SHA_A}`,
    ...overrides,
  });
}

describe('interactive artifact helpers', () => {
  it('detects runnable script extensions case-insensitively and rejects non-scripts', () => {
    expect(isRunnableCodeArtifactFile('/ws/analyze.py')).toBe(true);
    expect(isRunnableCodeArtifactFile('/ws/plot.R')).toBe(true);
    expect(isRunnableCodeArtifactFile('/ws/run.sh')).toBe(true);
    expect(isRunnableCodeArtifactFile('/ws/chart.js')).toBe(true);
    expect(isRunnableCodeArtifactFile('/ws/chart.mjs')).toBe(true);
    expect(isRunnableCodeArtifactFile('/ws/model.jl')).toBe(true);
    expect(isRunnableCodeArtifactFile('/ws/readme.md')).toBe(false);
    expect(isRunnableCodeArtifactFile('/ws/report.html')).toBe(false);
    expect(isRunnableCodeArtifactFile('/ws/.py')).toBe(false);
    expect(isRunnableCodeArtifactFile('/ws/dir.py/notes.txt')).toBe(false);
  });

  it('detects named interactive artifact HTML suffixes case-insensitively', () => {
    expect(isNamedInteractiveArtifactFile('/ws/heatmap.dnaforge-view.html')).toBe(true);
    expect(isNamedInteractiveArtifactFile('/ws/volcano.dnaforge-plot.html')).toBe(true);
    expect(isNamedInteractiveArtifactFile('/ws/CHART.DNAFORGE-VIEW.HTML')).toBe(true);
    expect(isNamedInteractiveArtifactFile('/ws/report.html')).toBe(false);
    expect(isNamedInteractiveArtifactFile('/ws/dnaforge-view.html.txt')).toBe(false);
  });

  it('accepts self-contained offline interactive HTML and rejects external URLs or oversized payloads', () => {
    const cleanHtml =
      '<!doctype html><html><body><svg></svg><script>const data = "data:image/png;base64,AAA"; const b = new Blob(["1"]); URL.createObjectURL(b);</script></body></html>';
    expect(isSelfContainedInteractiveHtml(cleanHtml)).toBe(true);

    const externalSamples = [
      '<script src="https://cdn.example.com/plotly.min.js"></script>',
      '<link rel="stylesheet" href="http://cdn.example.com/style.css">',
      '<script src="//cdn.example.com/d3.js"></script>',
      '<object data="https://cdn.example.com/widget"></object>',
      '<script>fetch("https://api.example.com/data")</script>',
      '<script>fetch("//api.example.com/data")</script>',
      '<script>const x = new XMLHttpRequest(); x.open("GET", "https://api.example.com/x");</script>',
      '<script>req.open("GET", "http://example.com/x")</script>',
      '<style>@import url("https://fonts.googleapis.com/css");</style>',
      '<style>.bg { background: url(https://cdn.example.com/bg.png); }</style>',
      '<script type="module">import * as d3 from "https://esm.sh/d3";</script>',
      '<script>import("https://esm.sh/plotly")</script>',
      '<script>new WebSocket("wss://stream.example.com")</script>',
      '<script>new EventSource("https://stream.example.com/events")</script>',
    ];
    for (const sample of externalSamples) {
      expect(isSelfContainedInteractiveHtml(sample), sample).toBe(false);
    }

    expect(isSelfContainedInteractiveHtml('a'.repeat(MAX_INTERACTIVE_HTML_BYTES + 1))).toBe(false);
    expect(
      isSelfContainedInteractiveHtml('é'.repeat(Math.floor(MAX_INTERACTIVE_HTML_BYTES / 2) + 1))
    ).toBe(false);
  });

  it('computes default output dirs and sibling receipt paths on POSIX and Windows', () => {
    expect(defaultOutputDirForScript('/ws/scripts/dms_plot.py')).toBe(
      '/ws/scripts/.dnaforge-outputs/dms_plot'
    );
    expect(defaultReceiptPathForScript('/ws/scripts/dms_plot.py')).toBe(
      `/ws/scripts/.dnaforge-outputs/dms_plot/${CODE_EXECUTION_RECEIPT_FILENAME}`
    );
    expect(defaultOutputDirForScript('C:\\ws\\scripts\\dms_plot.py')).toBe(
      'C:\\ws\\scripts\\.dnaforge-outputs\\dms_plot'
    );
    expect(siblingReceiptPath('/ws/out/dms_heatmap.html')).toBe(
      `/ws/out/${CODE_EXECUTION_RECEIPT_FILENAME}`
    );
    expect(siblingReceiptPath('C:\\ws\\out\\dms_heatmap.html')).toBe(
      `C:\\ws\\out\\${CODE_EXECUTION_RECEIPT_FILENAME}`
    );
    expect(siblingReceiptPath('dms_heatmap.html')).toBe(CODE_EXECUTION_RECEIPT_FILENAME);
  });

  it('parses valid receipts, rejects malformed receipts, and matches outputs by absolute or relative path', () => {
    const receipt = parseCodeExecutionReceipt(makeReceiptJson());
    expect(receipt).not.toBeNull();
    expect(receipt?.runId).toBe('run-1');
    expect(receipt?.outputs).toHaveLength(2);

    expect(
      findMatchingOutputRecord(
        receipt!,
        '/ws/scripts/.dnaforge-outputs/dms_plot/dms_heatmap.html'
      )?.relativePath
    ).toBe('dms_heatmap.html');

    const macReceipt = parseCodeExecutionReceipt(
      makeReceiptJson({
        outputDir: '/private/var/folders/out',
        outputs: [
          {
            relativePath: 'plot.html',
            absolutePath: '/private/var/folders/out/plot.html',
            sha256: SHA_C,
            sizeBytes: 100,
            kind: 'interactive_view',
            interactiveOfflineSafe: true,
          },
        ],
      })
    );
    expect(findMatchingOutputRecord(macReceipt!, '/var/folders/out/plot.html')?.relativePath).toBe(
      'plot.html'
    );
    expect(findMatchingOutputRecord(receipt!, '/ws/other/dms_heatmap.html')).toBeNull();

    expect(parseCodeExecutionReceipt('{not json')).toBeNull();
    expect(parseCodeExecutionReceipt(makeReceiptJson({ scriptSha256: 'short' }))).toBeNull();
    expect(
      parseCodeExecutionReceipt(makeReceiptJson({ verificationStatus: 'unknown_status' }))
    ).toBeNull();
    expect(
      parseCodeExecutionReceipt(makeReceiptJson({ runtime: { runtime: 'conda' } }))
    ).toBeNull();
  });

  it('formats verification badges, runtime labels, durations, and sorts interactive views first', () => {
    expect(verificationBadgeMeta('verified_identical')).toEqual({
      label: 'Byte-identical verified',
      tone: 'success',
    });
    expect(verificationBadgeMeta('first_run')).toEqual({
      label: 'First run',
      tone: 'neutral',
    });
    expect(verificationBadgeMeta('output_changed')).toEqual({
      label: 'Output changed',
      tone: 'warning',
    });
    expect(verificationBadgeMeta('unverified_environment')).toEqual({
      label: 'Unverified env',
      tone: 'warning',
    });

    expect(runtimeBadgeLabel({ runtime: 'uv', lockStatus: 'locked' })).toBe('uv · locked');
    expect(runtimeBadgeLabel({ runtime: 'pixi', lockStatus: 'locked' })).toBe('pixi · locked');
    expect(runtimeBadgeLabel({ runtime: 'uv', lockStatus: 'inline_pinned' })).toBe('uv · inline');
    expect(runtimeBadgeLabel({ runtime: 'direct', lockStatus: 'unpinned' })).toBe(
      'direct · unpinned'
    );

    expect(formatExecutionDuration(420)).toBe('420 ms');
    expect(formatExecutionDuration(1520)).toBe('1.5 s');

    const receipt = parseCodeExecutionReceipt(makeReceiptJson())!;
    const sorted = sortOutputArtifacts(receipt.outputs);
    expect(sorted.map((item) => item.relativePath)).toEqual(['dms_heatmap.html', 'summary.csv']);
  });
});
