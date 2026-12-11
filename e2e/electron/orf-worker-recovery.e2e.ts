// @electron-lane macos-gpu

import { jsonAttachment } from '../helpers/test-attachments';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test as base, expect, fileTreeItemByName } from './electron-fixtures';

const fileName = 'native-orf-worker-recovery.gb';
const sequence = 'atg'.repeat(40) + 'taa';
const test = base.extend({
  workspace: async ({ workspace }, use) => {
    const gbFile = join(workspace.dir, fileName);
    writeFileSync(
      gbFile,
      [
        'LOCUS       native-orf-worker-recovery 123 bp    DNA     linear   SYN 28-OCT-2026',
        'FEATURES             Location/Qualifiers',
        'ORIGIN',
        `        1 ${sequence.toLowerCase()}`,
        '//',
        '',
      ].join('\n')
    );
    await use({ ...workspace, gbFile, files: [...workspace.files, gbFile] });
  },
});

type WorkerFailure = {
  errors: Array<{ message: string; trusted: boolean }>;
  terminatedFailures: number;
  restore: () => void;
};

test('a native worker ErrorEvent disposes the worker and deliberate retry computes real ORFs', async ({
  page,
  workspace,
}, testInfo) => {
  const originalFile = readFileSync(workspace.gbFile);
  await page.evaluate(() => {
    const target = window as typeof window & {
      __orfNativeFailure?: WorkerFailure;
      __webglExposeForTests?: boolean;
      __orfDetectorEvents?: Array<Record<string, unknown>>;
    };
    const NativeWorker = window.Worker;
    const createObjectURL = URL.createObjectURL;
    const originalExpose = target.__webglExposeForTests;
    const urls = new Set<string>();
    const failedWorkers = new WeakSet<Worker>();
    const state: WorkerFailure = {
      errors: [],
      terminatedFailures: 0,
      restore: () => {
        window.Worker = NativeWorker;
        URL.createObjectURL = createObjectURL;
        target.__webglExposeForTests = originalExpose;
        for (const url of urls) URL.revokeObjectURL(url);
      },
    };
    target.__orfNativeFailure = state;
    target.__webglExposeForTests = true;
    target.__orfDetectorEvents = [];
    localStorage.setItem('waypoint-orf-visible', 'true');
    localStorage.setItem('waypoint-orf-min-length', '100');

    function failFixtureRequest(event: MessageEvent<unknown>) {
      const request = event.data;
      if (
        typeof request !== 'object' ||
        request === null ||
        !('type' in request) ||
        request.type !== 'detect' ||
        !('sequence' in request) ||
        request.sequence !== 'atg'.repeat(40) + 'taa' ||
        !('minLength' in request) ||
        request.minLength !== 100 ||
        !('jobId' in request) ||
        typeof request.jobId !== 'number' ||
        !('geneticCode' in request) ||
        request.geneticCode !== 1
      ) {
        return;
      }
      event.stopImmediatePropagation();
      throw new Error(`e2e3366-native-worker-error ${JSON.stringify(request)}`);
    }

    const prefix = `self.addEventListener('message', ${failFixtureRequest.toString()});\n`;
    URL.createObjectURL = (value) => {
      if (!(value instanceof Blob) || value.type !== 'text/javascript;charset=utf-8') {
        return createObjectURL.call(URL, value);
      }
      const url = createObjectURL.call(URL, new Blob([prefix, value], { type: value.type }));
      urls.add(url);
      return url;
    };
    window.Worker = class extends NativeWorker {
      constructor(...args: ConstructorParameters<typeof Worker>) {
        super(...args);
        this.addEventListener('error', (event) => {
          if (!event.message.includes('e2e3366-native-worker-error ')) return;
          failedWorkers.add(this);
          state.errors.push({ message: event.message, trusted: event.isTrusted });
        });
      }

      terminate() {
        if (failedWorkers.has(this)) state.terminatedFailures += 1;
        super.terminate();
      }
    };
  });

  try {
    await fileTreeItemByName(page, fileName).dblclick();
    await expect(page.getByTestId('sequence-viewer-container')).toBeVisible();
    const status = page.getByTestId('orf-detection-status');
    await expect(status).toHaveAttribute('data-state', 'failed');
    await expect(status).toContainText('Open reading frame detection failed.');
    const failure = await page.evaluate(() => {
      const state = (window as typeof window & { __orfNativeFailure: WorkerFailure })
        .__orfNativeFailure;
      return { errors: state.errors, terminatedFailures: state.terminatedFailures };
    });
    expect(failure.terminatedFailures).toBe(1);
    expect(failure.errors).toHaveLength(1);
    expect(failure.errors[0].trusted).toBe(true);
    const marker = 'e2e3366-native-worker-error ';
    const message = failure.errors[0].message;
    expect(JSON.parse(message.slice(message.indexOf(marker) + marker.length))).toMatchObject({
      type: 'detect',
      sequence,
      minLength: 100,
      geneticCode: 1,
    });
    await status.getByRole('button', { name: 'Retry ORF detection' }).click();
    await expect(status).toHaveAttribute('data-state', 'ready-results');
    await expect(status).toHaveText('1 open reading frame');
    await expect(status.getByRole('button', { name: 'Retry ORF detection' })).toHaveCount(0);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const report = (
            window as typeof window & {
              __canvasContentReport?: {
                sequenceLength: number;
                isCircular: boolean;
                totalForwardOrfs: number;
                totalReverseOrfs: number;
              };
            }
          ).__canvasContentReport;
          return (
            report && {
              length: report.sequenceLength,
              circular: report.isCircular,
              hasForward: report.totalForwardOrfs > 0,
              reverse: report.totalReverseOrfs,
            }
          );
        })
      )
      .toEqual({ length: 123, circular: false, hasForward: true, reverse: 0 });
    const events = await page.evaluate(
      () =>
        (window as typeof window & { __orfDetectorEvents?: Array<Record<string, unknown>> })
          .__orfDetectorEvents ?? []
    );
    const lifecycle = events.filter((event) =>
      ['worker-detect-start', 'worker-error', 'fallback-detect-start', 'done', 'commit'].includes(
        String(event.event)
      )
    );
    expect(lifecycle.map((event) => event.event)).toEqual([
      'worker-detect-start',
      'worker-error',
      'fallback-detect-start',
      'done',
      'commit',
    ]);
    expect(lifecycle[0]).toMatchObject({ sequenceLength: 123, minLength: 100 });
    expect(lifecycle[2]).toMatchObject({ sequenceLength: 123, minLength: 100 });
    expect(lifecycle[3]).toMatchObject({ source: 'array', count: 1 });
    expect(lifecycle[4]).toMatchObject({ count: 1 });
    expect(readFileSync(workspace.gbFile)).toEqual(originalFile);
  } finally {
    const receipt = await page.evaluate(() => {
      const target = window as typeof window & {
        __orfNativeFailure: WorkerFailure;
        __orfDetectorEvents?: Array<Record<string, unknown>>;
        __canvasContentReport?: unknown;
      };
      const state = target.__orfNativeFailure;
      const receipt = {
        errors: state.errors,
        terminatedFailures: state.terminatedFailures,
        events: target.__orfDetectorEvents ?? [],
        canvas: target.__canvasContentReport ?? null,
        status: document.querySelector('[data-testid="orf-detection-status"]')?.textContent,
      };
      state.restore();
      return receipt;
    });
    await testInfo.attach('orf-native-worker-error-and-retry', jsonAttachment(receipt));
  }
});
