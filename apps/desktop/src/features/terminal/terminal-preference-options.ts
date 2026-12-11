export const terminalChoices = {
  gpuAcceleration: [
    { value: 'auto', label: 'Automatic' },
    { value: 'off', label: 'Off' },
  ],
  colorScheme: [
    { value: 'system', label: 'Match DNAForge' },
    { value: 'mocha', label: 'Catppuccin Mocha · Dark' },
    { value: 'latte', label: 'Catppuccin Latte · Light' },
  ],
  cursorStyle: [
    { value: 'block', label: 'Block' },
    { value: 'bar', label: 'Bar' },
    { value: 'underline', label: 'Underline' },
  ],
  cursorInactiveStyle: [
    { value: 'outline', label: 'Outline' },
    { value: 'block', label: 'Block' },
    { value: 'bar', label: 'Bar' },
    { value: 'underline', label: 'Underline' },
    { value: 'none', label: 'Hidden' },
  ],
  commandDecorations: [
    { value: 'both', label: 'Gutter and scrollbar' },
    { value: 'gutter', label: 'Gutter' },
    { value: 'overviewRuler', label: 'Scrollbar' },
    { value: 'never', label: 'Hidden' },
  ],
  rightClickBehavior: [
    { value: 'platform', label: 'Platform default' },
    { value: 'default', label: 'Context menu' },
    { value: 'copyPaste', label: 'Copy selection or paste' },
    { value: 'paste', label: 'Paste' },
    { value: 'selectWord', label: 'Select word and menu' },
    { value: 'nothing', label: 'Pass to program' },
  ],
} as const;

const fontWeightRange = { min: 100, max: 900 };
export const terminalRanges = {
  fontSize: { min: 8, max: 48 },
  fontWeight: fontWeightRange,
  fontWeightBold: fontWeightRange,
  minimumContrastRatio: { min: 1, max: 21 },
  lineHeight: { min: 1, max: 3 },
  letterSpacing: { min: -2, max: 10 },
  cursorWidth: { min: 1, max: 10 },
  scrollback: { min: 100, max: 10_000 },
  bellDuration: { min: 100, max: 10_000 },
  stickyScrollMaxLineCount: { min: 1, max: 10 },
} as const;
