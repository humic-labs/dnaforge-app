import { COMMAND_IDS, type CommandBinding, type CommandId } from '../commands/types';
import {
  matchesShortcut,
  type ShortcutDefinition,
  type ShortcutEventLike,
} from '@waypoint/ui-components/keyboard';

export type ShortcutAvailability = 'active' | 'suggested';

export type ShortcutAreaId =
  | 'application'
  | 'files'
  | 'tabs'
  | 'sequence'
  | 'pdf'
  | 'pages'
  | 'chat'
  | 'genome'
  | 'developer';

export type ShortcutScope =
  | 'global'
  | 'file-tree'
  | 'sequence'
  | 'pdf'
  | 'find-bar'
  | 'page'
  | 'document'
  | 'chat'
  | 'genome'
  | 'development';

export interface ShortcutCommandLink {
  command: CommandId;
  allowInInput?: boolean;

  chordIndex?: number;
}

export type ShortcutKeysLabel = string | { readonly apple: string; readonly standard: string };

export interface AppShortcut {
  id: string;
  area: ShortcutAreaId;
  label: string;
  scope: ShortcutScope;
  availability: ShortcutAvailability;
  chords: readonly ShortcutDefinition[];

  keysLabel?: ShortcutKeysLabel;
  when?: string;
  note?: string;

  inAppMenu?: boolean;
  commandIds?: readonly CommandId[];

  commandBindings?: readonly ShortcutCommandLink[];

  sharesChordWith?: readonly string[];
}

export interface ShortcutArea {
  id: ShortcutAreaId;
  title: string;
  description: string;
}

export const SHORTCUT_AREAS: readonly ShortcutArea[] = [
  {
    id: 'application',
    title: 'Window',
    description: 'Keys that work no matter which part of the app you are in.',
  },
  {
    id: 'files',
    title: 'Explorer',
    description: 'The file list on the left, plus opening and saving a document.',
  },
  {
    id: 'tabs',
    title: 'Tabs',
    description: 'The tabs across the top. Closing a tab does not quit the app.',
  },
  {
    id: 'sequence',
    title: 'Sequence viewer',
    description:
      'A sequence. While you are editing, A, C, G, T, and N insert bases, so commands use a modifier.',
  },
  {
    id: 'pdf',
    title: 'PDF viewer',
    description: 'Zoom the PDF in the focused panel.',
  },
  {
    id: 'pages',
    title: 'Page',
    description: 'Formatting while a page is open.',
  },
  {
    id: 'chat',
    title: 'Ask AI',
    description: 'The chat box. Opening Ask AI and starting a new chat are listed under Window.',
  },
  {
    id: 'genome',
    title: 'Genome view',
    description: 'A genome or an alignment, while that view is open.',
  },
];

const MODIFIERS = ['ctrl', 'alt', 'shift', 'cmd'] as const;

function resolveChord(definition: ShortcutDefinition, apple: boolean): readonly string[] {
  if ('apple' in definition) return apple ? definition.apple : definition.standard;
  return definition;
}

export function chordKey(definition: ShortcutDefinition, apple: boolean): string {
  const tokens = resolveChord(definition, apple);
  const modifiers = MODIFIERS.filter((modifier) => tokens.includes(modifier));
  const keys = tokens
    .filter((token) => !(MODIFIERS as readonly string[]).includes(token))
    .map((token) => token.toLowerCase());
  return [...modifiers, ...keys].join('+');
}

type ActiveShortcut = Omit<AppShortcut, 'area' | 'scope' | 'availability'> & {
  scope?: ShortcutScope;
};

function activeShortcuts(
  area: ShortcutAreaId,
  defaultScope: ShortcutScope,
  shortcuts: readonly ActiveShortcut[]
): AppShortcut[] {
  return shortcuts.map(({ id, label, scope = defaultScope, ...shortcut }) => ({
    id,
    area,
    label,
    scope,
    availability: 'active',
    ...shortcut,
  }));
}

export const APP_SHORTCUTS: readonly AppShortcut[] = [
  ...activeShortcuts('application', 'global', [
    {
      id: 'terminal.toggle',
      label: 'Focus Terminal Tab',
      chords: [['ctrl', '`']],
      commandIds: [COMMAND_IDS.terminalToggle],
      commandBindings: [{ command: COMMAND_IDS.terminalToggle, allowInInput: true }],
    },
    {
      id: 'terminal.new',
      label: 'New Terminal Tab',
      chords: [['ctrl', 'shift', '`']],
      commandIds: [COMMAND_IDS.terminalNew],
      commandBindings: [{ command: COMMAND_IDS.terminalNew, allowInInput: true }],
    },
    {
      id: 'app.new-chat',
      label: 'New Chat',
      chords: [['cmd', 'n']],
      inAppMenu: true,
      commandIds: [COMMAND_IDS.appNewChat],
      commandBindings: [{ command: COMMAND_IDS.appNewChat, allowInInput: true }],
    },
    {
      id: 'app.ai-chat',
      label: 'AI Chat',
      chords: [['cmd', '/']],
      commandIds: [COMMAND_IDS.appFocusCommandInput],
      commandBindings: [{ command: COMMAND_IDS.appFocusCommandInput, allowInInput: true }],
    },
    {
      id: 'app.settings',
      label: 'Settings',
      chords: [['cmd', ',']],
      inAppMenu: true,
      commandIds: [COMMAND_IDS.appOpenSettings],
      commandBindings: [{ command: COMMAND_IDS.appOpenSettings }],
    },
    {
      id: 'app.toggle-sidebar',
      label: 'Toggle Sidebar',
      chords: [['cmd', 'shift', 'b']],
      commandIds: [COMMAND_IDS.appToggleSidebar],
      commandBindings: [{ command: COMMAND_IDS.appToggleSidebar }],
    },
    {
      id: 'app.explorer',
      label: 'Explorer',
      chords: [['cmd', 'shift', 'e']],
      inAppMenu: true,
      commandIds: [COMMAND_IDS.appShowExplorer],
      commandBindings: [{ command: COMMAND_IDS.appShowExplorer }],
    },
    {
      id: 'app.search',
      label: 'Search',
      chords: [['cmd', 'shift', 'f']],
      when: 'The whole project',
      inAppMenu: true,
      commandIds: [COMMAND_IDS.workspaceSearch],
      commandBindings: [{ command: COMMAND_IDS.workspaceSearch }],
    },
    {
      id: 'app.dark-mode',
      label: 'Dark Mode',
      chords: [['cmd', 'shift', 'd']],
    },
    {
      id: 'app.undo',
      label: 'Undo',
      chords: [['cmd', 'z']],
      inAppMenu: true,
      commandIds: [COMMAND_IDS.editUndo],
      commandBindings: [{ command: COMMAND_IDS.editUndo }],
    },
    {
      id: 'app.redo',
      label: 'Redo',
      chords: [
        ['cmd', 'shift', 'z'],
        ['ctrl', 'y'],
      ],
      inAppMenu: true,
      commandIds: [COMMAND_IDS.editRedo],
      commandBindings: [
        { command: COMMAND_IDS.editRedo, chordIndex: 0 },
        { command: COMMAND_IDS.editRedo, chordIndex: 1 },
      ],
    },
    {
      id: 'app.cut',
      label: 'Cut',
      chords: [['cmd', 'x']],
      when: 'Text, and a sequence while editing',
    },
    {
      id: 'app.copy',
      label: 'Copy',
      chords: [['cmd', 'c']],
      when: 'Text, and a sequence selection',
    },
    {
      id: 'app.paste',
      label: 'Paste',
      chords: [['cmd', 'v']],
      when: 'Text, and a sequence while editing',
    },
    {
      id: 'app.select-all',
      label: 'Select All',
      chords: [['cmd', 'a']],
      when: 'Text, the file list, and a sequence',
    },
    {
      id: 'app.go-to-file',
      label: 'Go to file',
      chords: [['cmd', 'p']],
      commandIds: [COMMAND_IDS.appGoToFile],
      commandBindings: [{ command: COMMAND_IDS.appGoToFile, allowInInput: true }],
    },
  ]),
  ...activeShortcuts('files', 'file-tree', [
    {
      id: 'files.new-folder',
      label: 'New Folder',
      chords: [['cmd', 'shift', 'n']],
      when: 'Files',
      commandIds: [COMMAND_IDS.fileNewFolder],
      commandBindings: [{ command: COMMAND_IDS.fileNewFolder }],
    },
    {
      id: 'files.open-files',
      label: 'Open Files',
      scope: 'global',
      chords: [['cmd', 'o']],
      inAppMenu: true,
    },
    {
      id: 'files.import-folder',
      label: 'Import Folder',
      scope: 'global',
      chords: [['cmd', 'shift', 'o']],
      inAppMenu: true,
    },
    {
      id: 'files.save',
      label: 'Save',
      scope: 'document',
      chords: [['cmd', 's']],
      when: 'The editable document in the focused panel',
      commandIds: [COMMAND_IDS.fileSave],
      commandBindings: [{ command: COMMAND_IDS.fileSave, allowInInput: true }],
    },
    {
      id: 'files.move',
      label: 'Move in the list',
      chords: [['arrowup'], ['arrowdown'], ['arrowleft'], ['arrowright']],
      keysLabel: '← → ↑ ↓',
      when: 'File list',
    },
    {
      id: 'files.jump-ends',
      label: 'Start or end of the list',
      chords: [['home'], ['end']],
      when: 'File list',
    },
    {
      id: 'files.open',
      label: 'Open',
      chords: [['enter']],
      when: 'File list. On a folder, expands or collapses it',
    },
    {
      id: 'files.toggle-selection',
      label: 'Add or remove from the selection',
      chords: [['space']],
      when: 'File list',
    },
    {
      id: 'files.move-to-trash',
      label: 'Move to Trash',
      chords: [{ apple: ['cmd', 'backspace'], standard: ['delete'] }],
      when: 'File list',
      note: 'On Windows and Linux this is the Delete key, which also deletes a base in a sequence.',
    },
    {
      id: 'files.rename',
      label: 'Rename',
      chords: [['F2']],
      when: 'File list',
      commandIds: [COMMAND_IDS.fileRename],
    },
    {
      id: 'files.find-in-folder',
      label: 'Find in folder',
      scope: 'global',
      chords: [['alt', 'cmd', 'f']],
      when: 'File list',
      commandIds: [COMMAND_IDS.workspaceFindInFolder],
    },
    {
      id: 'files.show-in-project',
      label: 'Show in project',
      scope: 'global',
      chords: [['alt', 'cmd', 'e']],
      note: 'Shows the open tab in Explorer.',
      commandIds: [COMMAND_IDS.workspaceRevealActiveFile],
      commandBindings: [{ command: COMMAND_IDS.workspaceRevealActiveFile, allowInInput: true }],
    },
    {
      id: 'files.copy-path',
      label: 'Copy path',
      chords: [['alt', 'cmd', 'c']],
      when: 'File list',
      note: 'A page uses this same key for a code block.',
    },
    {
      id: 'files.copy-relative-path',
      label: 'Copy relative path',
      chords: [['shift', 'alt', 'cmd', 'c']],
      when: 'File list',
    },
    {
      id: 'files.reveal',
      label: 'Reveal in file manager',
      chords: [['alt', 'cmd', 'r']],
      when: 'File list',
    },
    {
      id: 'files.open-in-new-panel',
      label: 'Open in new panel',
      chords: [['cmd', 'enter']],
      when: 'File list',
    },
  ]),
  ...activeShortcuts('tabs', 'global', [
    {
      id: 'tabs.next',
      label: 'Next tab in the focused pane',
      scope: 'document',
      chords: [['ctrl', 'tab']],
      commandIds: [COMMAND_IDS.canvasNextTab],
      when: 'Focused pane, including editors, outside blocking dialogs or menus',
    },
    {
      id: 'tabs.previous',
      label: 'Previous tab in the focused pane',
      scope: 'document',
      chords: [['ctrl', 'shift', 'tab']],
      commandIds: [COMMAND_IDS.canvasPreviousTab],
      when: 'Focused pane, including editors, outside blocking dialogs or menus',
    },
    {
      id: 'tabs.close',
      label: 'Close Tab',
      chords: [['cmd', 'w']],
      note: 'Does not close the window. Close Window has no key.',
      inAppMenu: true,
    },
    {
      id: 'tabs.reopen',
      label: 'Reopen Closed Tab',
      chords: [['cmd', 'shift', 't']],
      inAppMenu: true,
    },
    {
      id: 'tabs.reload',
      label: 'Reload',
      chords: [['cmd', 'r']],
      note: 'Asks first when work is unsaved.',
      inAppMenu: true,
    },
    {
      id: 'tabs.force-reload',
      label: 'Force Reload',
      chords: [['cmd', 'shift', 'r']],
      note: 'Asks first, then reloads past the cache.',
      inAppMenu: true,
    },
  ]),
  {
    id: 'tabs.go-to',
    commandIds: [COMMAND_IDS.canvasSelectTab],
    area: 'tabs',
    label: 'Go to tab',
    scope: 'global',
    availability: 'active',
    chords: [
      ['cmd', '1'],
      ['cmd', '2'],
      ['cmd', '3'],
      ['cmd', '4'],
      ['cmd', '5'],
      ['cmd', '6'],
      ['cmd', '7'],
      ['cmd', '8'],
      ['cmd', '9'],
      ['cmd', '0'],
    ],
    keysLabel: { apple: '⌘1–⌘9  ⌘0', standard: 'Ctrl+1–Ctrl+9  Ctrl+0' },
    note: '1 through 9 open that tab. 0 opens the last tab.',
    sharesChordWith: ['pdf.reset-zoom'],
  },
  {
    id: 'tabs.close-others',
    area: 'tabs',
    label: 'Close other tabs',
    scope: 'global',
    availability: 'active',
    chords: [['alt', 'cmd', 'w']],
    commandIds: [COMMAND_IDS.canvasCloseOtherTabs],
    commandBindings: [{ command: COMMAND_IDS.canvasCloseOtherTabs, allowInInput: true }],
  },
  ...activeShortcuts('pdf', 'pdf', [
    {
      id: 'pdf.zoom-in',
      label: 'Zoom in',
      chords: [
        ['cmd', '='],
        ['cmd', 'shift', '+'],
        ['cmd', '+'],
        ['cmd', 'shift', '='],
      ],
      keysLabel: { apple: '⌘+ or ⌘=', standard: 'Ctrl++ or Ctrl+=' },
      when: 'Focused PDF',
      commandIds: [COMMAND_IDS.pdfZoomIn],
      commandBindings: [
        { command: COMMAND_IDS.pdfZoomIn },
        { command: COMMAND_IDS.pdfZoomIn, chordIndex: 1 },
        { command: COMMAND_IDS.pdfZoomIn, chordIndex: 2 },
        { command: COMMAND_IDS.pdfZoomIn, chordIndex: 3 },
      ],
    },
    {
      id: 'pdf.zoom-out',
      label: 'Zoom out',
      chords: [['cmd', '-']],
      when: 'Focused PDF',
      commandIds: [COMMAND_IDS.pdfZoomOut],
      commandBindings: [{ command: COMMAND_IDS.pdfZoomOut }],
    },
    {
      id: 'pdf.reset-zoom',
      label: 'Actual size (100%)',
      chords: [['cmd', '0']],
      when: 'Focused PDF',
      commandIds: [COMMAND_IDS.pdfResetZoom],
      commandBindings: [{ command: COMMAND_IDS.pdfResetZoom }],
      sharesChordWith: ['tabs.go-to'],
    },
  ]),
  ...activeShortcuts('sequence', 'sequence', [
    {
      id: 'sequence.find',
      label: 'Find',
      chords: [['cmd', 'f']],
      when: 'Sequence',
      note: 'Press again while the find bar is open to switch between DNA and amino acids.',
      commandIds: [COMMAND_IDS.sequenceFind, COMMAND_IDS.sequenceFindAminoAcid],
      commandBindings: [{ command: COMMAND_IDS.sequenceFind, allowInInput: true }],
    },
    {
      id: 'sequence.find-next',
      label: 'Next match',
      scope: 'find-bar',
      chords: [['enter']],
      when: 'Find bar',
    },
    {
      id: 'sequence.find-previous',
      label: 'Previous match',
      scope: 'find-bar',
      chords: [['shift', 'enter']],
      when: 'Find bar',
    },
    {
      id: 'sequence.find-move',
      label: 'Move through matches',
      scope: 'find-bar',
      chords: [['arrowup'], ['arrowdown']],
      keysLabel: '↑ ↓',
      when: 'Find bar',
    },
    {
      id: 'sequence.find-close',
      label: 'Close find',
      scope: 'find-bar',
      chords: [['escape']],
      when: 'Find bar',
    },
    {
      id: 'sequence.move',
      label: 'Move by base or line',
      chords: [['arrowleft'], ['arrowright'], ['arrowup'], ['arrowdown']],
      keysLabel: '← → ↑ ↓',
      when: 'Sequence',
    },
    {
      id: 'sequence.extend-selection',
      label: 'Extend the selection',
      chords: [
        ['shift', 'arrowleft'],
        ['shift', 'arrowright'],
        ['shift', 'arrowup'],
        ['shift', 'arrowdown'],
      ],
      when: 'Sequence',
    },
    {
      id: 'sequence.line-ends-modified',
      label: 'Jump to the line ends',
      chords: [
        ['cmd', 'arrowleft'],
        ['cmd', 'arrowright'],
      ],
      when: 'Linear sequence',
    },
    {
      id: 'sequence.line-ends',
      label: 'Start or end of the line',
      chords: [['home'], ['end']],
      when: 'Sequence',
    },
    {
      id: 'sequence.insert-base',
      label: 'Insert a base',
      chords: [['a'], ['c'], ['g'], ['t'], ['n']],
      keysLabel: 'A C G T N',
      when: 'Editing a sequence',
    },
    {
      id: 'sequence.delete-bases',
      label: 'Delete bases',
      chords: [['backspace'], ['delete']],
      when: 'Editing a sequence',
    },
    {
      id: 'sequence.commit',
      label: 'Commit edit',
      chords: [['enter']],
      when: 'Editing a sequence',
    },
    {
      id: 'sequence.invert',
      label: 'Invert selection',
      chords: [['cmd', 'shift', 'i']],
      when: 'Sequence',
      note: 'Circular sequences only.',
    },
    {
      id: 'sequence.clear',
      label: 'Clear selection',
      chords: [['escape']],
      when: 'Sequence',
    },
    {
      id: 'sequence.linear-circular',
      label: 'Switch linear and circular',
      chords: [['cmd', 'shift', 'l']],
      when: 'Sequence',
    },
    {
      id: 'sequence.add-annotation',
      label: 'Add annotation',
      chords: [['cmd', 'shift', 'a']],
      when: 'A range is selected',
    },
    {
      id: 'sequence.copy-translation',
      label: 'Copy translation',
      chords: [['cmd', 'shift', 'c']],
      when: 'A range is selected',
    },
    {
      id: 'sequence.reverse-complement',
      label: 'Copy reverse complement',
      chords: [['shift', 'alt', 'cmd', 'r']],
      when: 'A range is selected',
    },
    {
      id: 'sequence.next-feature',
      label: 'Next annotation',
      chords: [['alt', 'arrowdown']],
    },
    {
      id: 'sequence.previous-feature',
      label: 'Previous annotation',
      chords: [['alt', 'arrowup']],
    },
  ]),
  ...activeShortcuts('pages', 'page', [
    {
      id: 'pages.bold',
      label: 'Bold',
      chords: [['cmd', 'b']],
      when: 'Page',
    },
    {
      id: 'pages.italic',
      label: 'Italic',
      chords: [['cmd', 'i']],
      when: 'Page',
    },
    {
      id: 'pages.underline',
      label: 'Underline',
      chords: [['cmd', 'u']],
      when: 'Page',
    },
    {
      id: 'pages.strike',
      label: 'Strikethrough',
      chords: [['cmd', 'shift', 'x']],
      when: 'Page',
    },
    {
      id: 'pages.code',
      label: 'Inline code',
      chords: [['cmd', 'e']],
      when: 'Page',
    },
    {
      id: 'pages.highlight',
      label: 'Highlight',
      chords: [['cmd', 'shift', 'h']],
      when: 'Page',
    },
    {
      id: 'pages.heading-1',
      label: 'Heading 1',
      chords: [['alt', 'cmd', '1']],
      when: 'Page',
    },
    {
      id: 'pages.heading-2',
      label: 'Heading 2',
      chords: [['alt', 'cmd', '2']],
      when: 'Page',
    },
    {
      id: 'pages.heading-3',
      label: 'Heading 3',
      chords: [['alt', 'cmd', '3']],
      when: 'Page',
    },
    {
      id: 'pages.numbered-list',
      label: 'Numbered list',
      chords: [['cmd', 'shift', '7']],
      when: 'Page',
    },
    {
      id: 'pages.bullet-list',
      label: 'Bullet list',
      chords: [['cmd', 'shift', '8']],
      when: 'Page',
    },
    {
      id: 'pages.task-list',
      label: 'Task list',
      chords: [['cmd', 'shift', '9']],
      when: 'Page',
    },
    {
      id: 'pages.quote',
      label: 'Quote',
      chords: [['cmd', 'shift', '.']],
      when: 'Page',
    },
    {
      id: 'pages.code-block',
      label: 'Code block',
      chords: [['alt', 'cmd', 'c']],
      when: 'Page',
    },
    {
      id: 'pages.clear-formatting',
      label: 'Clear formatting',
      chords: [['cmd', '\\']],
      when: 'Page',
    },
    {
      id: 'pages.subscript',
      label: 'Subscript',
      chords: [['cmd', 'shift', ',']],
      when: 'Page',
    },
    {
      id: 'pages.superscript',
      label: 'Superscript',
      chords: [['cmd', '.']],
      when: 'Page',
    },
    {
      id: 'pages.move-up',
      label: 'Move block up',
      chords: [['cmd', 'shift', 'arrowup']],
      when: 'Page',
    },
    {
      id: 'pages.move-down',
      label: 'Move block down',
      chords: [['cmd', 'shift', 'arrowdown']],
      when: 'Page',
    },
    {
      id: 'pages.duplicate-block',
      label: 'Duplicate block',
      chords: [['cmd', 'd']],
      when: 'Page',
    },
    {
      id: 'pages.delete-block',
      label: 'Delete block',
      chords: [['cmd', 'shift', 'backspace']],
      when: 'Page',
    },
    {
      id: 'pages.link',
      label: 'Insert link',
      chords: [['cmd', 'shift', 'k']],
      note: 'AI Chat already uses the chord without Shift, including while you are typing.',
    },
  ]),
  ...activeShortcuts('chat', 'chat', [
    {
      id: 'chat.newline',
      label: 'New line',
      chords: [['shift', 'enter']],
      when: 'Composer',
    },
    {
      id: 'chat.stop',
      label: 'Stop the reply',
      chords: [['escape']],
      when: 'Composer, while a reply is running',
    },
    {
      id: 'chat.approval-focus',
      label: 'Answer a waiting agent request',
      chords: [['alt', 'cmd', 'a']],
      when: 'An agent is waiting for your answer',
    },
    {
      id: 'chat.previous',
      label: 'Previous conversation',
      chords: [['alt', 'cmd', '[']],
      commandIds: [COMMAND_IDS.chatPrevious],
      commandBindings: [{ command: COMMAND_IDS.chatPrevious, allowInInput: true }],
    },
    {
      id: 'chat.next',
      label: 'Next conversation',
      chords: [['alt', 'cmd', ']']],
      commandIds: [COMMAND_IDS.chatNext],
      commandBindings: [{ command: COMMAND_IDS.chatNext, allowInInput: true }],
    },
  ]),
  {
    id: 'genome.dismiss-read',
    area: 'genome',
    label: 'Dismiss a pinned read',
    scope: 'genome',
    availability: 'active',
    chords: [['escape']],
    when: 'A read is pinned',
  },
];

const SHORTCUTS_BY_ID = new Map(APP_SHORTCUTS.map((shortcut) => [shortcut.id, shortcut]));

export function appShortcut(id: string): AppShortcut {
  const shortcut = SHORTCUTS_BY_ID.get(id);
  if (!shortcut) throw new Error(`Unknown shortcut: ${id}`);
  return shortcut;
}

export function shortcutChord(id: string, chordIndex = 0): ShortcutDefinition {
  const chord = appShortcut(id).chords[chordIndex];
  if (!chord) throw new Error(`Shortcut ${id} has no chord ${chordIndex}`);
  return chord;
}

export function matchesAppShortcut(event: ShortcutEventLike, id: string): boolean {
  return appShortcut(id).chords.some((chord) => matchesShortcut(event, chord));
}

const ELECTRON_KEY_NAMES: Record<string, string> = {
  arrowleft: 'Left',
  arrowright: 'Right',
  arrowup: 'Up',
  arrowdown: 'Down',
  backspace: 'Backspace',
  delete: 'Delete',
  enter: 'Enter',
  escape: 'Escape',
  tab: 'Tab',
  ' ': 'Space',
};

export function electronAccelerator(id: string): string {
  const tokens = resolveChord(shortcutChord(id), false);
  const key = tokens.find((token) => !(MODIFIERS as readonly string[]).includes(token));
  if (!key) throw new Error(`Shortcut ${id} has no key`);
  const parts: string[] = [];
  if (tokens.includes('cmd')) parts.push('CmdOrCtrl');
  else if (tokens.includes('ctrl')) parts.push('Ctrl');
  if (tokens.includes('alt')) parts.push('Alt');
  if (tokens.includes('shift')) parts.push('Shift');
  const named = ELECTRON_KEY_NAMES[key.toLowerCase()];
  parts.push(named ?? (key.length === 1 ? key.toUpperCase() : key));
  return parts.join('+');
}

function bindingFromChord(link: ShortcutCommandLink, chord: ShortcutDefinition): CommandBinding {
  const tokens = resolveChord(chord, false);
  const key = tokens.find((token) => !(MODIFIERS as readonly string[]).includes(token));
  if (!key) throw new Error(`Command ${link.command} has no key`);
  return {
    command: link.command,
    key,
    cmd: tokens.includes('cmd') || undefined,
    ctrl: tokens.includes('ctrl') || undefined,
    shift: tokens.includes('shift') || undefined,
    alt: tokens.includes('alt') || undefined,
    allowInInput: link.allowInInput,
  };
}

export function commandBindingsFromRegistry(): readonly CommandBinding[] {
  return APP_SHORTCUTS.flatMap((shortcut) =>
    (shortcut.commandBindings ?? []).map((link) =>
      bindingFromChord(link, shortcutChord(shortcut.id, link.chordIndex ?? 0))
    )
  );
}
