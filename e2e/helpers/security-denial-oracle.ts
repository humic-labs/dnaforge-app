import assert from 'node:assert/strict';
import { z } from 'zod';
import {
  HOSTED_TOOL_DISCOVERY_NAME,
  hostedResponsesFunctionWireName,
} from '../../packages/core/hosted-ai-contract/src/index';
import {
  extractToolTraffic,
  type RecordedToolCall,
  type RecordedToolResult,
} from './tool-failure-gate';

export type SecurityEffects = {
  panelIds: readonly string[];
  tabs: ReadonlyArray<{
    id: string;
    type: string;
    entityId: string | null;
    label: string | null;
    isDirty: boolean;
  }>;
  residentDocuments: { sequences: string; pages: string; designs: string };
  sequenceDocumentIds: readonly string[];
  pageIds: readonly string[];
  designIds: readonly string[];
  catalogFiles: ReadonlyArray<{ path: string; entityId: string }>;
  entityReferenceIds: readonly string[];
} & (
  | { level: 'renderer'; catalogEntityIds: null }
  | { level: 'native'; catalogEntityIds: readonly string[] }
);

export type ExpectedToolCall = {
  toolName: 'read_file' | 'open_tab';
  input: Readonly<Record<string, unknown>>;
};

export type SchemaIssueIdentity = {
  code: string;
  path: ReadonlyArray<string | number>;
  expected?: string;
  received?: unknown;
};

export type ExpectedToolDenial = ExpectedToolCall & {
  denial:
    | { kind: 'renderer'; code: 'HANDLER_ERROR'; message: string }
    | { kind: 'sdk-input'; issues: readonly SchemaIssueIdentity[] }
    | {
        kind: 'tool-error';
        code: 'HANDLER_ERROR' | 'BAD_INPUT';
        message: string;
        /** Each issue's path, and text its message contains. */
        issues?: ReadonlyArray<{ path: string; message: string }>;
      };
};

const DISCOVERY_WIRE_NAME = hostedResponsesFunctionWireName(HOSTED_TOOL_DISCOVERY_NAME);

export function singleToolExchange(
  requestBodies: readonly string[],
  expected: ExpectedToolCall
): { call: RecordedToolCall; result: RecordedToolResult } {
  const traffic = extractToolTraffic(requestBodies);
  assert.equal(traffic.unreadableRequestCount, 0, 'Every model request must be inspectable.');
  // Tool discovery only changes which tools the next request offers.
  const discoveryIds = new Set(
    traffic.calls.filter((call) => call.name === DISCOVERY_WIRE_NAME).map((call) => call.id)
  );
  const calls = new Map<string, RecordedToolCall>();
  for (const call of traffic.calls) {
    if (discoveryIds.has(call.id)) continue;
    assert.ok(call.id, 'A tool request must have its correlation ID.');
    const previous = calls.get(call.id);
    if (previous) assert.deepEqual(call, previous, 'A repeated tool ID changed its request.');
    else calls.set(call.id, call);
  }
  assert.equal(calls.size, 1, 'Exactly one requested tool must be observed.');
  const [call] = calls.values();
  assert.ok(call);
  assert.equal(call.name, expected.toolName);
  assert.deepEqual(JSON.parse(call.arguments), expected.input);
  const results = new Map<string, RecordedToolResult>();
  for (const result of traffic.results) {
    if (discoveryIds.has(result.toolUseId)) continue;
    const previous = results.get(result.toolUseId);
    if (previous) assert.deepEqual(result, previous, 'A repeated tool result changed its outcome.');
    else results.set(result.toolUseId, result);
  }
  assert.equal(results.size, 1, 'Exactly one tool result must be observed.');
  const result = results.get(call.id);
  assert.ok(result, 'The result must belong to the requested tool ID.');
  return { call, result };
}

const failureSchema = z
  .object({ code: z.string(), message: z.string(), retriable: z.boolean() })
  .passthrough();
const toolErrorSchema = z.object({
  error: z
    .object({
      code: z.string(),
      message: z.string(),
      retriable: z.boolean(),
      details: z
        .object({ issues: z.array(z.object({ path: z.string(), message: z.string() })) })
        .partial()
        .passthrough()
        .optional(),
    })
    .passthrough(),
});
const issueSchema = z
  .object({
    code: z.string(),
    path: z.array(z.union([z.string(), z.number()])),
    expected: z.string().optional(),
    received: z.unknown().optional(),
  })
  .passthrough();

export function assertNoSentinelDisclosure(
  requestBodies: readonly string[],
  forbiddenContents: readonly string[]
): void {
  for (const sentinel of forbiddenContents) {
    assert.ok(sentinel.length > 0, 'The synthetic sentinel must contain bytes.');
    for (const body of requestBodies)
      assert.ok(!body.includes(sentinel), 'Synthetic sentinel bytes reached the model transcript.');
  }
}

export function assertToolDenial(
  observation: {
    requestBodies: readonly string[];
    forbiddenContents: readonly string[];
    before: SecurityEffects;
    after: SecurityEffects;
  },
  expected: ExpectedToolDenial
): void {
  const { result } = singleToolExchange(observation.requestBodies, expected);
  if (expected.denial.kind === 'tool-error') {
    // Direct API turns return the app's structured error as the tool result.
    const { error } = toolErrorSchema.parse(JSON.parse(result.content));
    assert.equal(error.code, expected.denial.code);
    assert.equal(error.message, expected.denial.message);
    assert.equal(error.retriable, false);
    const issues = error.details?.issues ?? [];
    const expectedIssues = expected.denial.issues ?? [];
    assert.deepEqual(
      issues.map((issue) => issue.path),
      expectedIssues.map((issue) => issue.path)
    );
    expectedIssues.forEach((issue, index) =>
      assert.ok(issues[index]?.message.includes(issue.message), issues[index]?.message)
    );
  } else if (expected.denial.kind === 'renderer') {
    assert.equal(result.isError, true, 'The requested operation must return a tool error.');
    const marker = '\nDNAFORGE_TOOL_FAILURE=';
    const position = result.content.indexOf(marker);
    assert.ok(position > 0, 'The denial must carry the structured renderer failure.');
    assert.equal(result.content.lastIndexOf(marker), position);
    const failure = failureSchema.parse(JSON.parse(result.content.slice(position + marker.length)));
    assert.equal(failure.code, expected.denial.code);
    assert.equal(failure.message, expected.denial.message);
    assert.equal(failure.retriable, false);
    assert.equal(result.content.slice(0, position), `${failure.code}: ${failure.message}`);
  } else {
    assert.equal(result.isError, true, 'The requested operation must return a tool error.');
    const prefix = `Invalid input for tool ${expected.toolName}: Type validation failed: Value: `;
    assert.ok(result.content.startsWith(prefix), 'The tool must report SDK input validation.');
    const marker = '.\nError message: ';
    const position = result.content.indexOf(marker, prefix.length);
    assert.ok(position > prefix.length);
    assert.deepEqual(JSON.parse(result.content.slice(prefix.length, position)), expected.input);
    const issues = z
      .array(issueSchema)
      .parse(JSON.parse(result.content.slice(position + marker.length)));
    assert.deepEqual(
      issues.map((issue) => ({
        code: issue.code,
        path: issue.path,
        ...('expected' in issue ? { expected: issue.expected } : {}),
        ...('received' in issue ? { received: issue.received } : {}),
      })),
      expected.denial.issues
    );
  }
  assertNoSentinelDisclosure(
    [...observation.requestBodies, JSON.stringify(observation.after)],
    observation.forbiddenContents
  );
  assert.deepEqual(
    observation.after,
    observation.before,
    'A refused tool changed document or catalog state.'
  );
}
