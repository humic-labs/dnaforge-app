# Compute-service lifecycle

## Sub-features

- Failed startup retries stop at the existing limit; no phantom restart remains.
- Health-check timeouts keep the authority in `restarting` while automatic retries remain and mark `timeout` only after the auto-retry budget is exhausted.
- Pending and new requests receive a typed unavailable result when retries end.
- Manual retry starts a new generation and restores authenticated health.
- A ready child crash automatically recovers without accepting old-generation readiness.
- Post-ready liveness verification (`verifySidecarLiveness`, triggered on system resume) leaves healthy children untouched and replaces an unresponsive ready child with a new healthy generation.
- Application shutdown rejects readiness requests, reports stopped and closes its owned port.

```mermaid
stateDiagram-v2
    [*] --> starting
    starting --> ready: accepted current health
    starting --> restarting: retry scheduled or health deadline with retries left
    restarting --> ready: accepted current health
    ready --> restarting: child exit, failed liveness check or manual restart
    starting --> error: launch or ownership failure
    restarting --> error: retry budget exhausted
    restarting --> timeout: health deadline after retry budget exhausted
    timeout --> error: retry budget exhausted
    error --> restarting: manual restart
    error --> ready: accepted current refresh
    timeout --> ready: accepted current refresh
    starting --> stopped: application shutdown
    restarting --> stopped: application shutdown
    ready --> stopped: application shutdown
    error --> stopped: application shutdown
    timeout --> stopped: application shutdown
```

`SidecarSessionAuthority` owns these states. A spawn advances the generation; late results from older generations cannot update it. Process handles, timers and outstanding promises remain resources held by the supervisor.

## How to get to it (user POV)

Opening the desktop starts local compute. Compute-service restart invokes `restartSidecar`; system resume invokes `verifySidecarLiveness`; exiting invokes `killSidecar`. Requests obtain credentials through the session authority. The status IPC and status refresh expose that same service lifecycle.

## Driving it with Vitest

Run the skill's drive command. It calls production `startSidecar`, `restartSidecar`, `verifySidecarLiveness` and `killSidecar`, using actual spawned Node HTTP children at the executable boundary. Six failed children exhaust the initial attempt plus five retries. Assert matching error status/authority, immediate typed waiter rejection, no new generation after the retry window, successful manual HTTP recovery, a replacement PID after a crash, untouched healthy PID/generation on liveness check, replacement PID/generation when a ready child stops answering `/health`, stale-generation rejection and an unavailable port after shutdown. Credential and header tests cover the request-facing boundary.

## Gotchas

Fake timers accelerate backoff; OS process and HTTP events remain asynchronous. The fixture authenticates the health request using the actual inherited session credential. Never log that credential. Failure before cleanup still runs `afterEach`. The Electron host and Python executable are substituted, so this map does not claim visual or packaged-runtime qualification.
