import { terminalChoices, terminalRanges } from './terminal-preference-options';

export type TerminalPreferences = ReturnType<typeof parseTerminalPreferences>;

const DEFAULT_FONT = '"JetBrains Mono", Menlo, Consolas, monospace';

const DEFAULT_WORD_SEPARATORS = ' ()[]{}\',"`';
function selectedOption<T extends string>(
  options: readonly { value: T }[],
  value: unknown,
  fallback: NoInfer<T>
): T {
  return options.find((option) => option.value === value)?.value ?? fallback;
}

export function parseTerminalPreferences(value: unknown) {
  const input =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  const number = (key: keyof typeof terminalRanges, fallback: number) => {
    const value = input[key];
    const { min, max } = terminalRanges[key];
    return typeof value === 'number' && Number.isFinite(value)
      ? Math.max(min, Math.min(max, value))
      : fallback;
  };
  return {
    colorScheme: selectedOption(terminalChoices.colorScheme, input.colorScheme, 'system'),
    fontSize: number('fontSize', 14),
    gpuAcceleration: selectedOption(terminalChoices.gpuAcceleration, input.gpuAcceleration, 'auto'),
    fontLigatures: input.fontLigatures === true,
    fontWeight: Math.round(number('fontWeight', 400)),
    fontWeightBold: Math.round(number('fontWeightBold', 700)),
    minimumContrastRatio: number('minimumContrastRatio', 1),
    fontFamily:
      typeof input.fontFamily === 'string' &&
      input.fontFamily.trim() &&
      input.fontFamily.length <= 256 &&
      !/\p{Cc}/u.test(input.fontFamily)
        ? input.fontFamily
        : DEFAULT_FONT,
    lineHeight: number('lineHeight', 1.15),
    letterSpacing: number('letterSpacing', 0),
    cursorStyle: selectedOption(terminalChoices.cursorStyle, input.cursorStyle, 'block'),
    cursorBlink: input.cursorBlink !== false,
    cursorInactiveStyle: selectedOption(
      terminalChoices.cursorInactiveStyle,
      input.cursorInactiveStyle,
      'outline'
    ),
    cursorWidth: Math.round(number('cursorWidth', 1)),
    scrollback: number('scrollback', 10_000),
    screenReaderMode: input.screenReaderMode === true,
    copyOnSelection: input.copyOnSelection === true,
    multilinePasteWarning: input.multilinePasteWarning !== false,
    rightClickBehavior: selectedOption(
      terminalChoices.rightClickBehavior,
      input.rightClickBehavior,
      'platform'
    ),
    macOptionIsMeta: input.macOptionIsMeta === true,
    macOptionClickForcesSelection: input.macOptionClickForcesSelection === true,
    altClickMovesCursor: input.altClickMovesCursor !== false,
    wordSeparators:
      typeof input.wordSeparators === 'string' &&
      input.wordSeparators.length <= 256 &&
      !/\p{Cc}/u.test(input.wordSeparators)
        ? input.wordSeparators
        : DEFAULT_WORD_SEPARATORS,
    smoothScrolling: input.smoothScrolling === true,
    enableFileLinks: input.enableFileLinks !== false,
    enableVisualBell: input.enableVisualBell === true,
    bellDuration: number('bellDuration', 1000),
    commandDecorations: selectedOption(
      terminalChoices.commandDecorations,
      input.commandDecorations,
      'both'
    ),
    stickyScrollEnabled: input.stickyScrollEnabled !== false,
    stickyScrollMaxLineCount: Math.round(number('stickyScrollMaxLineCount', 5)),
    stickyScrollIgnoredCommands: Array.isArray(input.stickyScrollIgnoredCommands)
      ? input.stickyScrollIgnoredCommands
          .filter((value): value is string => typeof value === 'string' && value.length <= 8192)
          .slice(0, 100)
      : ['clear', 'cls', 'clear-host', 'agent', 'agy', 'copilot', 'claude', 'codex', 'gemini'],
  };
}
