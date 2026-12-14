export type NativeWorkflowPrivacyEvent = {
  event?: string;
  properties?: Record<string, unknown>;
};

export interface NativeWorkflowPrivacyCollector {
  waitForAcceptedEvent(
    predicate: (event: NativeWorkflowPrivacyEvent) => boolean,
    options?: { after?: number; timeoutMs?: number }
  ): Promise<NativeWorkflowPrivacyEvent>;
  waitForTrafficQuiet(options?: { quietMs?: number; timeoutMs?: number }): Promise<number>;
  findLeaks(values: string[], options?: { ignoreReplay?: boolean }): unknown[];
  volume(): {
    requestCount: number;
    eventCount: number;
    replayRequestCount: number;
    rawBytes: number;
    decodedBytes: number;
    replayDecodedBytes: number;
  };
  close(): Promise<void>;
}

type LifecycleCallbacks = {
  use(): Promise<void>;
  assertReleased(): void;
  restore(): void;
  report(evidence: Record<string, unknown>): Promise<void>;
};

const registeredValues = new WeakMap<NativeWorkflowPrivacyCollector, Set<string>>();

export function registerNativeWorkflowPrivacyValues(
  collector: NativeWorkflowPrivacyCollector,
  values: string[]
): void {
  const registered = registeredValues.get(collector);
  if (!registered) throw new Error('Native workflow collector has no fixture lifecycle');
  for (const value of values) registered.add(value);
}

export async function runNativeWorkflowPrivacyLifecycle(
  collector: NativeWorkflowPrivacyCollector,
  callbacks: LifecycleCallbacks
): Promise<void> {
  const values = new Set<string>();
  const failures: unknown[] = [];
  registeredValues.set(collector, values);
  try {
    await callbacks.use();
  } catch (error) {
    failures.push(error);
  }
  let released = false;
  try {
    callbacks.assertReleased();
    released = true;
  } catch (error) {
    failures.push(error);
  }
  let positiveReplaySnapshotCount = 0;
  let quiet = false;
  if (released && values.size > 0) {
    try {
      const snapshot = await collector.waitForAcceptedEvent(
        (event) =>
          event.event === '$snapshot' &&
          Array.isArray(event.properties?.$snapshot_data) &&
          event.properties.$snapshot_data.length > 0,
        { timeoutMs: 15_000 }
      );
      const data = snapshot.properties?.$snapshot_data;
      positiveReplaySnapshotCount = Array.isArray(data) ? data.length : 0;
    } catch (error) {
      failures.push(error);
    }
    try {
      await collector.waitForTrafficQuiet({ quietMs: 1_000, timeoutMs: 15_000 });
      quiet = true;
    } catch (error) {
      failures.push(error);
    }
  }
  let collectorClosed = false;
  try {
    await collector.close();
    collectorClosed = true;
  } catch (error) {
    failures.push(error);
  }
  if (values.size > 0) {
    let leaks: unknown[] | undefined;
    let volume: ReturnType<NativeWorkflowPrivacyCollector['volume']> | undefined;
    if (released) {
      try {
        leaks = collector.findLeaks([...values], { ignoreReplay: false });
        if (leaks.length > 0)
          failures.push(new Error(`Native workflow wire contains ${leaks.length} privacy leaks`));
      } catch (error) {
        failures.push(error);
      }
      try {
        volume = collector.volume();
        if (positiveReplaySnapshotCount > 0 && volume.replayRequestCount === 0)
          failures.push(new Error('Accepted replay snapshot has no replay request evidence'));
      } catch (error) {
        failures.push(error);
      }
    }
    try {
      await callbacks.report({
        released,
        collectorClosed,
        quiet,
        ignoreReplay: false,
        sentinelCount: values.size,
        positiveReplaySnapshotCount,
        replayQualification:
          positiveReplaySnapshotCount > 0 && volume && volume.replayRequestCount > 0
            ? 'observed'
            : 'UNQUALIFIED',
        finalScanQualification:
          released && collectorClosed && quiet && leaks !== undefined ? 'observed' : 'UNQUALIFIED',
        leakCount: leaks?.length,
        volume,
      });
    } catch (error) {
      failures.push(error);
    }
  }
  registeredValues.delete(collector);
  try {
    callbacks.restore();
  } catch (error) {
    failures.push(error);
  }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1)
    throw new AggregateError(failures, 'Native workflow privacy lifecycle failed');
}
