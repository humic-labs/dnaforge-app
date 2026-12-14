export type RecordedToolCall = {
  id: string;
  name: string;
  arguments: string;
};

export type RecordedToolResult = {
  toolUseId: string;
  content: string;
  isError: boolean;
};

export type ToolFailure = {
  toolName: string;
  toolUseId: string;
  content: string;
  wrongLevel: boolean;
  wrongLevelReason: string | null;
};

export type ToolTraffic = {
  calls: RecordedToolCall[];
  results: RecordedToolResult[];
  unreadableRequestCount: number;
};

const WRONG_LEVEL_SIGNATURES: Array<{ match: RegExp; reason: string }> = [
  {
    match: /MCP session token is missing or invalid/i,
    reason:
      'the Python sidecar refused the call for lack of a session token, which browser mode never mints',
  },
  {
    match: /Renderer tool session token is missing or invalid|BAD_SESSION/i,
    reason: 'the renderer agent bridge refused the call for lack of a session token',
  },
  {
    match: /ECONNREFUSED|Failed to fetch|NetworkError|fetch failed/i,
    reason: 'the sidecar was unreachable, so the tool never executed',
  },
];

function classifyWrongLevel(content: string): string | null {
  for (const signature of WRONG_LEVEL_SIGNATURES) {
    if (signature.match.test(content)) return signature.reason;
  }
  return null;
}

export function extractToolTraffic(requestBodies: readonly string[]): ToolTraffic {
  const calls: RecordedToolCall[] = [];
  const results: RecordedToolResult[] = [];
  let unreadableRequestCount = 0;

  for (const raw of requestBodies) {
    if (!raw) {
      unreadableRequestCount += 1;
      continue;
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw) as unknown;
    } catch {
      unreadableRequestCount += 1;
      continue;
    }
    if (parsed === null || typeof parsed !== 'object') {
      unreadableRequestCount += 1;
      continue;
    }
    const messages = (parsed as { messages?: unknown }).messages;
    if (!Array.isArray(messages)) {
      unreadableRequestCount += 1;
      continue;
    }
    for (const message of messages as Array<{ content?: unknown }>) {
      if (!Array.isArray(message.content)) continue;
      for (const block of message.content as Array<Record<string, unknown>>) {
        if (block?.type === 'tool_use') {
          calls.push({
            id: String(block.id ?? ''),
            name: String(block.name ?? ''),
            arguments: JSON.stringify(block.input ?? {}),
          });
        }
        if (block?.type === 'tool_result') {
          results.push({
            toolUseId: String(block.tool_use_id ?? ''),
            content:
              typeof block.content === 'string'
                ? block.content
                : JSON.stringify(block.content ?? ''),
            isError: block.is_error === true,
          });
        }
      }
    }
  }

  return { calls, results, unreadableRequestCount };
}

export function collectToolFailures(traffic: ToolTraffic): ToolFailure[] {
  const nameByToolUseId = new Map<string, string>();
  for (const call of traffic.calls) {
    if (call.id) nameByToolUseId.set(call.id, call.name);
  }

  const seen = new Set<string>();
  const failures: ToolFailure[] = [];
  for (const result of traffic.results) {
    if (!result.isError) continue;
    const key = `${result.toolUseId}::${result.content}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const reason = classifyWrongLevel(result.content);
    failures.push({
      toolName: nameByToolUseId.get(result.toolUseId) ?? '(unknown tool)',
      toolUseId: result.toolUseId,
      content: result.content,
      wrongLevel: reason !== null,
      wrongLevelReason: reason,
    });
  }
  return failures;
}

export function isFailureAllowed(failure: ToolFailure, allowed: ReadonlySet<string>): boolean {
  return allowed.has('*') || allowed.has(failure.toolName);
}

export function describeToolFailures(failures: readonly ToolFailure[], level: 'L2' | 'L3'): string {
  const lines: string[] = [
    `${failures.length} tool call(s) FAILED, but the test asserted nothing about it.`,
    '',
    'An AI test scripts the model, so the assistant will happily claim success over a',
    'refused tool. That is a false green, which is why this fails the test.',
    '',
  ];

  for (const failure of failures) {
    lines.push(`  ✗ ${failure.toolName}`);
    lines.push(`      ${failure.content.slice(0, 400)}`);
    if (failure.wrongLevel) {
      lines.push('');
      lines.push(`      WRONG LEVEL — ${failure.wrongLevelReason}.`);
      if (level === 'L2') {
        lines.push(
          '      A browser tab cannot cross this boundary no matter what the test does.',
          '      Move this test to e2e/electron/ (L3), where the real app mints a session',
          '      token the app and its sidecar agree on. See CLAUDE.md § Test Pyramid.',
          '',
          '      FIRST, though, check WHICH SERVER you are running against. The L2 suite',
          '      expects the renderer started in TEST mode:',
          '        pnpm --dir apps/desktop run dev:renderer   (this is what CI starts)',
          '      Against the ordinary Electron dev server the agent-grant store tries a',
          '      live sidecar fetch that browser mode can never authenticate, so EVERY',
          '      hosted tool fails before it runs and this message is about your server,',
          '      not your test.'
        );
      } else {
        lines.push(
          '      This is L3 and the session should exist, so treat it as a real defect:',
          '      the sidecar failed to start, or the launch env lost its session token.'
        );
      }
    }
    lines.push('');
  }

  lines.push('If the failure IS the behaviour under test, declare it:');
  lines.push(
    level === 'L2'
      ? "  mockLLM.allowToolFailures('tool_name')   // or '*' for any"
      : "  allowToolFailures('tool_name')   // or '*' for any"
  );

  return lines.join('\n');
}

export function checkToolFailures(options: {
  requestBodies: readonly string[];
  allowed: ReadonlySet<string>;
  level: 'L2' | 'L3';
}): string | null {
  const traffic = extractToolTraffic(options.requestBodies);
  const failures = collectToolFailures(traffic).filter(
    (failure) => !isFailureAllowed(failure, options.allowed)
  );
  const unreadableMessage =
    traffic.unreadableRequestCount > 0
      ? [
          `The tool-failure gate could not parse ${traffic.unreadableRequestCount} captured /v1/messages ${traffic.unreadableRequestCount === 1 ? 'request' : 'requests'}.`,
          'It cannot inspect tool_result.is_error, so treating this run as green would',
          'silently disable the false-green guard. Fix the recorder or request shape.',
        ].join('\n')
      : null;

  if (failures.length === 0) return unreadableMessage;
  const failureMessage = describeToolFailures(failures, options.level);
  return unreadableMessage ? `${unreadableMessage}\n\n${failureMessage}` : failureMessage;
}
