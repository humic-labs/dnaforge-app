import { terminalChoices, terminalRanges } from './terminal-preference-options';
import type { TerminalPreferences } from './terminal-preferences';

const fontWeights = [100, 200, 300, 400, 500, 600, 700, 800, 900].map((value) => ({
  value: String(value),
  label: String(value),
}));

type FieldBase = { key: keyof TerminalPreferences; label: string; description?: string };
type TerminalSettingsField = FieldBase &
  (
    | { kind: 'toggle' }
    | { kind: 'text' | 'lines' }
    | { kind: 'number'; min: number; max: number; step?: number }
    | { kind: 'select'; options: readonly { value: string; label: string }[]; numeric?: boolean }
  );

export const TERMINAL_SETTINGS_GROUPS: readonly {
  title: string;
  fields: readonly TerminalSettingsField[];
}[] = [
  {
    title: 'Appearance',
    fields: [
      {
        key: 'gpuAcceleration',
        kind: 'select',
        label: 'Graphics acceleration',
        description:
          'Use graphics hardware when available. The terminal falls back automatically if graphics become unavailable.',
        options: terminalChoices.gpuAcceleration,
      },
      {
        key: 'fontLigatures',
        kind: 'toggle',
        label: 'Join programming symbols',
        description:
          'Draw sequences such as != and => as joined symbols when the font supports it. Commands and copied text keep their original characters.',
      },
      {
        key: 'colorScheme',
        kind: 'select',
        label: 'Color theme',
        options: terminalChoices.colorScheme,
      },
      { key: 'fontFamily', kind: 'text', label: 'Font family' },
      { key: 'fontSize', kind: 'number', label: 'Font size', ...terminalRanges.fontSize },
      {
        key: 'lineHeight',
        kind: 'number',
        label: 'Line height',
        ...terminalRanges.lineHeight,
        step: 0.05,
      },
      {
        key: 'letterSpacing',
        kind: 'number',
        label: 'Letter spacing',
        ...terminalRanges.letterSpacing,
        step: 0.1,
      },
      {
        key: 'fontWeight',
        kind: 'select',
        label: 'Normal text weight',
        numeric: true,
        options: fontWeights,
      },
      {
        key: 'fontWeightBold',
        kind: 'select',
        label: 'Bold text weight',
        numeric: true,
        options: fontWeights,
      },
      {
        key: 'minimumContrastRatio',
        kind: 'number',
        label: 'Minimum text contrast',
        ...terminalRanges.minimumContrastRatio,
        step: 0.5,
      },
    ],
  },
  {
    title: 'Cursor',
    fields: [
      {
        key: 'cursorStyle',
        kind: 'select',
        label: 'Cursor shape',
        options: terminalChoices.cursorStyle,
      },
      { key: 'cursorBlink', kind: 'toggle', label: 'Blink cursor' },
      {
        key: 'cursorInactiveStyle',
        kind: 'select',
        label: 'Inactive cursor',
        options: terminalChoices.cursorInactiveStyle,
      },
      {
        key: 'cursorWidth',
        kind: 'number',
        label: 'Bar cursor width',
        ...terminalRanges.cursorWidth,
      },
    ],
  },
  {
    title: 'Scrolling and commands',
    fields: [
      {
        key: 'scrollback',
        kind: 'number',
        label: 'Scrollback lines',
        ...terminalRanges.scrollback,
      },
      { key: 'smoothScrolling', kind: 'toggle', label: 'Animate scrolling' },
      { key: 'stickyScrollEnabled', kind: 'toggle', label: 'Keep command visible while scrolling' },
      {
        key: 'stickyScrollMaxLineCount',
        kind: 'number',
        label: 'Pinned command lines',
        ...terminalRanges.stickyScrollMaxLineCount,
      },
      {
        key: 'stickyScrollIgnoredCommands',
        kind: 'lines',
        label: 'Commands without sticky scroll',
        description: 'Enter one command per line.',
      },
      {
        key: 'commandDecorations',
        kind: 'select',
        label: 'Command markers',
        options: terminalChoices.commandDecorations,
      },
    ],
  },
  {
    title: 'Selection and input',
    fields: [
      { key: 'copyOnSelection', kind: 'toggle', label: 'Copy on selection' },
      { key: 'multilinePasteWarning', kind: 'toggle', label: 'Warn before pasting multiple lines' },
      {
        key: 'rightClickBehavior',
        kind: 'select',
        label: 'Right click',
        options: terminalChoices.rightClickBehavior,
      },
      {
        key: 'macOptionIsMeta',
        kind: 'toggle',
        label: 'Use Option as Meta',
        description: 'Send Option shortcuts to terminal programs as Meta shortcuts.',
      },
      {
        key: 'macOptionClickForcesSelection',
        kind: 'toggle',
        label: 'Use Option to force text selection',
      },
      {
        key: 'altClickMovesCursor',
        kind: 'toggle',
        label: 'Move the cursor with Alt/Option-click',
      },
      {
        key: 'wordSeparators',
        kind: 'text',
        label: 'Word separators',
        description: 'Characters that separate words when you double-click to select.',
      },
      { key: 'enableFileLinks', kind: 'toggle', label: 'Detect file and folder links' },
    ],
  },
  {
    title: 'Accessibility and alerts',
    fields: [
      { key: 'screenReaderMode', kind: 'toggle', label: 'Screen reader mode' },
      { key: 'enableVisualBell', kind: 'toggle', label: 'Show visual bell' },
      {
        key: 'bellDuration',
        kind: 'number',
        label: 'Bell duration (ms)',
        ...terminalRanges.bellDuration,
        step: 100,
      },
    ],
  },
];

export type TerminalSettingsTargetId = `terminal-${keyof TerminalPreferences}`;
export const TERMINAL_SETTINGS_TARGETS = Object.fromEntries(
  TERMINAL_SETTINGS_GROUPS.flatMap((group) =>
    group.fields.map((field) => [
      `terminal-${field.key}`,
      {
        section: 'terminal' as const,
        title: field.label,
        description: field.description,
        aliases: `terminal ${group.title} ${field.key}`,
        desktopOnly: true,
      },
    ])
  )
) as Record<
  TerminalSettingsTargetId,
  {
    section: 'terminal';
    title: string;
    description?: string;
    aliases: string;
    desktopOnly: true;
  }
>;
