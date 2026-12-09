import { describe, expect, it } from 'vitest';
import {
  cliAssistantText,
  isCliTerminalFailureDiagnostic,
} from './cli-assistant-text';
const event = (kind: string, text: string, providerItemId = 'item-1') => ({
  transport: 'codex-sdk',
  providerItemId,
  sequence: 1,
  display: { kind, text },
  raw: {},
});
describe('shared CLI text and failure projection', () => {
  it('prefers the complete provider text to the trace display', () => {
    expect(
      cliAssistantText({
        ...event('assistant_text', 'display'),
        raw: { item: { text: 'raw same as renderer' } },
      })
    ).toBe('raw same as renderer');
  });
  it('suppresses only redundant terminal error diagnostics, keeping failed tools and nonterminal errors', () => {
    expect(
      isCliTerminalFailureDiagnostic({ ...event('error', 'provider detail'), terminal: 'failed' })
    ).toBe(true);
    expect(isCliTerminalFailureDiagnostic(event('error', 'recoverable error'))).toBe(false);
    expect(
      isCliTerminalFailureDiagnostic({
        ...event('error', 'tool detail'),
        terminal: 'failed',
        toolCalls: [{ id: 'tool-1' }],
      })
    ).toBe(false);
  });
});
