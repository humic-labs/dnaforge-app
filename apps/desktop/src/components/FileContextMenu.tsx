import type { ReactNode } from 'react';
import type { FolderGitState } from '../hooks/useFolderGitState';
import { ActionMenu, type ActionMenuEntry } from './ActionMenu';
import { formatShortcutHint, type ShortcutDefinition } from './menuShortcuts';
import { shortcutChord } from '../keyboard/shortcutRegistry';

interface FileContextMenuProps {
  position: { x: number; y: number };
  displayName: string;
  onCopyPath: () => void;
  onCopyRelativePath?: () => void;
  onRevealInFinder: () => void;
  onOpenInTerminal?: () => void;
  isDirectory: boolean;
  isRootFolder: boolean;

  gitState?: FolderGitState;

  onInitGit?: () => void;

  gitInitInProgress?: boolean;
  onClose: () => void;
  onOpen?: () => void;
  onOpenInNewPanel?: () => void;
  onRename?: () => void;

  onDuplicate?: () => void;

  onMoveTo?: () => void;

  pinnedRoot?: boolean;
  onRemoveFromWorkspace?: () => void;

  onRenameProject?: () => void;

  onArchiveProject?: () => void;

  onTrashProject?: () => void;

  onProjectHistory?: () => void;
  onDelete?: () => void;
  onNewNotebook?: () => void;
  onNewAssembly?: () => void;
  onNewTextFile?: () => void;
  onNewFolder?: () => void;

  newMenuEntries?: readonly ActionMenuEntry[];
  newMenuHeader?: ReactNode;
  newMenuLabel?: string;
  newMenuDataAttributes?: Record<`data-${string}`, string | undefined>;
  onFindInFolder?: () => void;
  onCollapseOthers?: () => void;
}

function addAction(
  entries: ActionMenuEntry[],
  id: string,
  label: string,
  onSelect: (() => void) | undefined,
  options: { shortcut?: ShortcutDefinition; danger?: boolean; disabled?: boolean } = {}
) {
  if (!onSelect) return;
  const shortcut = formatShortcutHint(options.shortcut);
  entries.push({
    id,
    label,
    onSelect,
    disabled: options.disabled,
    tone: options.danger ? 'danger' : 'default',
    shortcut: shortcut ? <span data-testid="context-menu-shortcut">{shortcut}</span> : undefined,
    closeReason: id === 'copy-path' || id === 'copy-relative-path' ? 'selection' : 'handoff',
  });
}

export function FileContextMenu(props: FileContextMenuProps) {
  const { isDirectory, isRootFolder, gitState, newMenuEntries } = props;
  const entries: ActionMenuEntry[] = [];
  const separator = () => entries.push({ id: `separator-${entries.length}`, separator: true });

  addAction(entries, 'open', 'Open', props.onOpen, { shortcut: shortcutChord('files.open') });
  if (!isDirectory) {
    addAction(entries, 'open-panel', 'Open in New Panel', props.onOpenInNewPanel, {
      shortcut: shortcutChord('files.open-in-new-panel'),
    });
  }
  if (entries.length) separator();

  const creationStart = entries.length;
  addAction(entries, 'new-folder', 'New Folder', props.onNewFolder, {
    shortcut: shortcutChord('files.new-folder'),
  });
  const newFiles: ActionMenuEntry[] = [];
  if (!newMenuEntries) {
    addAction(newFiles, 'new-notebook', 'Notebook Entry', props.onNewNotebook);
    addAction(newFiles, 'new-assembly', 'Assembly', props.onNewAssembly);
  }
  addAction(newFiles, 'new-text', 'Text File', props.onNewTextFile);
  if (newMenuEntries) {
    entries.push(
      {
        id: 'new-entity',
        label: 'New…',
        children: newMenuEntries,
        submenuHeader: props.newMenuHeader,
        submenuLabel: props.newMenuLabel ?? 'Add to project',
        submenuTestId: 'explorer-add-picker',
        submenuDataAttributes: props.newMenuDataAttributes,
      },
      ...newFiles
    );
  } else if (newFiles.length) {
    entries.push({
      id: 'new-files',
      label: 'New File(s)...',
      children: newFiles,
      submenuLabel: 'New File(s)... options',
    });
  }
  if (isDirectory) {
    addAction(entries, 'find-folder', 'Find in Folder...', props.onFindInFolder);
    addAction(
      entries,
      'collapse-others',
      isRootFolder ? 'Collapse Other Projects' : 'Collapse Other Folders',
      props.onCollapseOthers
    );
  }
  if (entries.length > creationStart) separator();

  addAction(entries, 'open-terminal', 'Open in Integrated Terminal', props.onOpenInTerminal);
  addAction(entries, 'copy-path', 'Copy Path', props.onCopyPath, {
    shortcut: shortcutChord('files.copy-path'),
  });
  addAction(entries, 'copy-relative-path', 'Copy Relative Path', props.onCopyRelativePath, {
    shortcut: shortcutChord('files.copy-relative-path'),
  });
  addAction(entries, 'reveal', 'Show in folder', props.onRevealInFinder, {
    shortcut: shortcutChord('files.reveal'),
  });

  if (props.onDuplicate || props.onRename || props.onMoveTo || props.onDelete) {
    separator();
    if (!isRootFolder) addAction(entries, 'duplicate', 'Duplicate', props.onDuplicate);
    addAction(entries, 'rename', 'Rename', props.onRename, {
      shortcut: shortcutChord('files.rename'),
    });
    if (!isRootFolder) {
      addAction(entries, 'move', 'Move to…', props.onMoveTo);
      addAction(entries, 'delete', 'Delete', props.onDelete, {
        shortcut: shortcutChord('files.move-to-trash'),
        danger: true,
      });
    }
  }

  if (isRootFolder && gitState && gitState !== 'loading' && gitState !== 'tracked') {
    separator();
    if (gitState === 'not-initialized') {
      addAction(
        entries,
        'git-init',
        props.gitInitInProgress ? 'Initializing git repo…' : 'Initialize git repo',
        props.onInitGit,
        { disabled: props.gitInitInProgress }
      );
    } else if (gitState === 'no-git') {
      addAction(
        entries,
        'git-missing',
        'Git not installed (install to enable tracking)',
        () => {},
        { disabled: true }
      );
    } else if (gitState === 'no-commits') {
      addAction(
        entries,
        'git-no-commits',
        'No commits yet — open Source Control to commit',
        () => {},
        { disabled: true }
      );
    }
  }

  if (isRootFolder && props.pinnedRoot && props.onRemoveFromWorkspace) {
    separator();
    addAction(entries, 'hide-project', 'Hide project from Files', props.onRemoveFromWorkspace, {
      shortcut: ['delete'],
      danger: true,
    });
  } else if (
    isRootFolder &&
    !props.pinnedRoot &&
    (props.onProjectHistory ||
      props.onRenameProject ||
      props.onArchiveProject ||
      props.onTrashProject)
  ) {
    separator();
    addAction(entries, 'rename-project', 'Rename project…', props.onRenameProject);
    addAction(entries, 'project-history', 'Project history…', props.onProjectHistory);
    addAction(entries, 'archive-project', 'Archive project…', props.onArchiveProject);
    addAction(entries, 'trash-project', 'Move to Trash…', props.onTrashProject, { danger: true });
  }

  return (
    <ActionMenu
      open
      label={`File actions for ${props.displayName}`}
      entries={entries}
      anchorPoint={props.position}
      onClose={props.onClose}
    />
  );
}
