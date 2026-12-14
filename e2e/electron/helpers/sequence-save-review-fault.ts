import { randomUUID } from 'node:crypto';
import type { ElectronApplication, Page } from '@playwright/test';

interface SequenceSaveVerificationBridge {
  failSequenceSaveVerificationForTest(documentId: string, message: string): void;
  finishSequenceSaveVerificationFaultForTest(): number;
}

export async function withSequenceSaveReviewFault(
  page: Page,
  app: ElectronApplication,
  input: {
    documentId: string;
    sourcePath: string;
    kind: 'projection' | 'write-receipt';
    failureMessage?: string;
  },
  observe: () => Promise<void>
): Promise<void> {
  const key = `sequence-save-review-${randomUUID()}`;
  const setup = await Promise.allSettled([
    (async () => {
      if (input.kind === 'write-receipt') {
        await app.evaluate(
          (_electron, fault) =>
            (
              globalThis as unknown as { __waypointTest: SequenceSaveVerificationBridge }
            ).__waypointTest.failSequenceSaveVerificationForTest(fault.documentId, fault.message),
          {
            documentId: input.documentId,
            message: input.failureMessage ?? 'Synthetic Save verification failure after file write',
          }
        );
      } else {
        await page.evaluate(
          ({ key, input }) => {
            let hits = 0;
            const descriptor = Object.getOwnPropertyDescriptor(window, 'dispatchEvent');
            const original = window.dispatchEvent;
            const replacement: typeof original = function (event) {
              const detail: unknown = event instanceof CustomEvent ? event.detail : undefined;
              if (
                hits === 0 &&
                event.type === 'waypoint:lims-registration-changed' &&
                typeof detail === 'object' &&
                detail !== null &&
                'documentId' in detail &&
                detail.documentId === input.documentId
              ) {
                hits += 1;
                throw new Error(
                  input.failureMessage ?? 'Synthetic post-save LIMS notification failure'
                );
              }
              return original.call(window, event);
            };
            Reflect.set(window, key, {
              restore: () => {
                if (window.dispatchEvent !== replacement)
                  throw new Error('Save projection fault ownership changed');
                if (descriptor) Object.defineProperty(window, 'dispatchEvent', descriptor);
                else Reflect.deleteProperty(window, 'dispatchEvent');
                Reflect.deleteProperty(window, key);
                return hits;
              },
            });
            window.dispatchEvent = replacement;
          },
          { key, input }
        );
      }
      await observe();
    })(),
  ]);
  const cleanup = await Promise.allSettled([
    input.kind === 'projection'
      ? page.evaluate((key) => {
          const state: unknown = Reflect.get(window, key);
          if (state === undefined) return;
          if (
            typeof state !== 'object' ||
            state === null ||
            !('restore' in state) ||
            typeof state.restore !== 'function'
          )
            throw new Error('Save renderer fault restoration is unavailable');
          if (state.restore() !== 1)
            throw new Error('Save renderer fault did not occur exactly once');
        }, key)
      : app
          .evaluate(() =>
            (
              globalThis as unknown as { __waypointTest: SequenceSaveVerificationBridge }
            ).__waypointTest.finishSequenceSaveVerificationFaultForTest()
          )
          .then((hits) => {
            if (hits !== 1)
              throw new Error('Native Save verification fault did not occur exactly once');
          }),
  ]);
  const failures = [...setup, ...cleanup]
    .filter((result) => result.status === 'rejected')
    .map((result) => result.reason);
  if (failures.length)
    throw new AggregateError(failures, 'Save review or fault restoration failed');
}
