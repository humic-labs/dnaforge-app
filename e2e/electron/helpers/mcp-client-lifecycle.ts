import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { AjvJsonSchemaValidator } from '@modelcontextprotocol/sdk/validation/ajv-provider.js';
import type {
  JsonSchemaType,
  JsonSchemaValidator,
} from '@modelcontextprotocol/sdk/validation/types.js';

export function createMcpTestClient(identity: ConstructorParameters<typeof Client>[0]): Client {
  const validator = new AjvJsonSchemaValidator();
  return new Client(identity, {
    jsonSchemaValidator: {
      getValidator<T>(schema: JsonSchemaType): JsonSchemaValidator<T> {
        let compiled: JsonSchemaValidator<T> | undefined;
        return (value) => (compiled ??= validator.getValidator<T>(schema))(value);
      },
    },
  });
}

type PublicStdioTransport = Transport & { readonly pid: number | null };
type FixtureClient = {
  connect(transport: Transport): Promise<void>;
  close(): Promise<void>;
};
type Outcome = 'not-requested' | 'pending' | 'returned' | 'rejected';

export type StdioFixtureObservation = {
  label: string;
  phase: 'sdk-close-settled' | 'public-close-observed' | 'not-started';
  start: Outcome;
  clientClose: Outcome;
  sdkTransportClose: Outcome;
  retainedPids: number[];
  publicTransportCloseObserved: boolean;
  closeEvidence: 'PUBLIC_TRANSPORT_CALLBACK_ONLY';
  primaryPresent: boolean;
  secondaryFailureCount: number;

  rootAttentionRequired: boolean;
  outerLifetimeStatus: 'UNKNOWN_REQUIRES_NATIVE_SUPERVISION';

  childExitStatus: null;
  childSignal: null;
  stdinClosed: null;
  stdoutClosed: null;
  stderrClosed: null;
  processFamilyReleased: null;
};

type FixtureHold = {
  client: FixtureClient;
  inner: PublicStdioTransport;
  transport: Transport;
  unresolved: boolean;
  primaryPresent: boolean;
  primary: unknown;
  secondary: Array<{ stage: string; error: unknown }>;
};

const retainedFixtures = new Set<FixtureHold>();
let latestFailure: FixtureHold | undefined;

function deferredClose() {
  let resolve!: (value: void | PromiseLike<void>) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<void>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

export async function useStdioClient<C extends FixtureClient>(
  client: C,
  inner: PublicStdioTransport,
  use: (client: C) => Promise<void>,
  options: {
    label: string;
    observe?: (observation: StdioFixtureObservation) => void | Promise<void>;
  }
): Promise<void> {
  if (
    latestFailure?.unresolved ||
    retainedFixtures.size >= 3 ||
    [...retainedFixtures].some((hold) => hold.unresolved)
  ) {
    throw new Error('Unresolved MCP fixture lifetime; retain handles for ROOT attention');
  }

  const publicClose = deferredClose();
  const pids = new Set<number>();
  let start: Outcome = 'not-requested';
  let clientClose: Outcome = 'not-requested';
  let sdkTransportClose: Outcome = 'not-requested';
  let publicCloseObserved = false;
  let clientClosePromise: Promise<void> | undefined;
  let transportClosePromise: Promise<void> | undefined;
  let primaryPresent = false;
  let primary: unknown;
  let closeFailurePresent = false;
  let closeFailure: unknown;
  let firstSecondaryPresent = false;
  let firstSecondary: unknown;
  let secondaryCount = 0;
  let observerRetired = false;
  const originalClientClose = client.close;
  const originalTransportCloseCallback = inner.onclose;

  const hold: FixtureHold = {
    client,
    inner,
    transport: inner,
    unresolved: false,
    primaryPresent: false,
    primary: undefined,
    secondary: [],
  };
  retainedFixtures.add(hold);

  const secondary = (stage: string, error: unknown): void => {
    if (!firstSecondaryPresent) {
      firstSecondaryPresent = true;
      firstSecondary = error;
    }
    secondaryCount++;

    if (hold.secondary.length < 8) hold.secondary.push({ stage, error });
  };
  const rememberPid = (): void => {
    try {
      const pid = inner.pid;
      if (typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0) pids.add(pid);
    } catch (error) {
      secondary('public-pid', error);
    }
  };

  let onclose: Transport['onclose'] = originalTransportCloseCallback
    ? () => {
        try {
          originalTransportCloseCallback();
        } catch (error) {
          secondary('prior-onclose', error);
        }
      }
    : undefined;
  inner.onclose = () => {
    if (publicCloseObserved) return;
    rememberPid();
    publicCloseObserved = true;
    publicClose.resolve(undefined);
    try {
      onclose?.();
    } catch (error) {
      secondary('client-onclose', error);
    }
  };

  const transport: PublicStdioTransport = {
    get pid() {
      return inner.pid;
    },
    get sessionId() {
      return inner.sessionId;
    },
    get setProtocolVersion() {
      return inner.setProtocolVersion?.bind(inner);
    },
    get onclose() {
      return onclose;
    },
    set onclose(value) {
      onclose = value;
    },
    get onerror() {
      return inner.onerror;
    },
    set onerror(value) {
      inner.onerror = value;
    },
    get onmessage() {
      return inner.onmessage;
    },
    set onmessage(value) {
      inner.onmessage = value;
    },
    start() {
      if (start !== 'not-requested') {
        return Promise.reject(new Error('An MCP fixture transport cannot be restarted'));
      }
      start = 'pending';
      let pending: Promise<void>;
      try {
        pending = inner.start();
      } catch (error) {
        rememberPid();
        start = 'rejected';
        return Promise.reject(error);
      }
      const settled = pending.then(
        () => {
          rememberPid();
          start = 'returned';
        },
        (error: unknown) => {
          rememberPid();
          start = 'rejected';
          throw error;
        }
      );

      rememberPid();
      return settled;
    },
    send(message, sendOptions) {
      return inner.send(message, sendOptions);
    },
    close() {
      if (transportClosePromise) return transportClosePromise;
      const completion = deferredClose();
      transportClosePromise = completion.promise;

      void completion.promise.catch(() => undefined);
      rememberPid();
      sdkTransportClose = 'pending';
      try {
        const pending = inner.close();
        pending.then(
          () => {
            sdkTransportClose = 'returned';
            completion.resolve(undefined);
          },
          (error: unknown) => {
            sdkTransportClose = 'rejected';
            completion.reject(error);
          }
        );
      } catch (error) {
        sdkTransportClose = 'rejected';
        completion.reject(error);
      }
      return completion.promise;
    },
  };
  hold.transport = transport;

  const closeClientOnce = (): Promise<void> => {
    if (clientClosePromise) return clientClosePromise;
    const completion = deferredClose();
    clientClosePromise = completion.promise;
    void completion.promise.catch(() => undefined);
    rememberPid();
    hold.unresolved = start !== 'not-requested' && (!publicCloseObserved || pids.size === 0);
    clientClose = 'pending';
    try {
      const pending = originalClientClose.call(client);
      pending.then(
        () => {
          clientClose = 'returned';
          completion.resolve(undefined);
        },
        (error: unknown) => {
          clientClose = 'rejected';
          completion.reject(error);
        }
      );
    } catch (error) {
      clientClose = 'rejected';
      completion.reject(error);
    }
    return completion.promise;
  };
  const snapshot = (phase: StdioFixtureObservation['phase']): StdioFixtureObservation => ({
    label: options.label,
    phase,
    start,
    clientClose,
    sdkTransportClose,
    retainedPids: [...pids],
    publicTransportCloseObserved: publicCloseObserved,
    closeEvidence: 'PUBLIC_TRANSPORT_CALLBACK_ONLY',
    primaryPresent,
    secondaryFailureCount: secondaryCount,
    rootAttentionRequired: start !== 'not-requested' && (!publicCloseObserved || pids.size === 0),
    outerLifetimeStatus: 'UNKNOWN_REQUIRES_NATIVE_SUPERVISION',
    childExitStatus: null,
    childSignal: null,
    stdinClosed: null,
    stdoutClosed: null,
    stderrClosed: null,
    processFamilyReleased: null,
  });
  const report = async (phase: StdioFixtureObservation['phase']): Promise<void> => {
    if (observerRetired) return;
    try {
      const observe = options.observe;
      if (observe) await observe(snapshot(phase));
    } catch (error) {
      observerRetired = true;
      secondary('observation', error);
    }
  };

  try {
    client.close = closeClientOnce;
    await client.connect(transport);
    await use(client);
  } catch (error) {
    primaryPresent = true;
    primary = error;
    hold.primaryPresent = true;
    hold.primary = error;
  }

  try {
    await closeClientOnce();
  } catch (error) {
    closeFailurePresent = true;
    closeFailure = error;
    secondary('client-close', error);
  }
  hold.unresolved = start !== 'not-requested' && (!publicCloseObserved || pids.size === 0);
  await report('sdk-close-settled');
  if (start !== 'not-requested') {
    await publicClose.promise;
  }
  hold.unresolved = start !== 'not-requested' && pids.size === 0;
  await report(start === 'not-requested' ? 'not-started' : 'public-close-observed');
  if (!hold.unresolved) retainedFixtures.delete(hold);
  if (primaryPresent || firstSecondaryPresent || hold.unresolved) latestFailure = hold;
  if (primaryPresent) throw primary;
  if (closeFailurePresent) throw closeFailure;
  if (firstSecondaryPresent) throw firstSecondary;
  if (hold.unresolved) {
    throw new Error('MCP public PID was not observed; lifetime UNKNOWN, retain ROOT attention');
  }
}
