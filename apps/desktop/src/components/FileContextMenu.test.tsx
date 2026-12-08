import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, within, waitFor } from '@testing-library/react';
import type { ComponentProps } from 'react';
import {
  expectMenuAction,
  chooseMenuItem,
  expectMenuItems,
  menuItem,
} from '../test/menu-interactions';
import { FileContextMenu } from './FileContextMenu';
import { fileMenuPathActions } from './file-menu-path-actions';

const mockWriteText = vi.fn(() => Promise.resolve());
const platformMocks = vi.hoisted(() => ({
  revealItemInDir: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../platform', () => ({
  platform: vi.fn(() => ({
    shell: {
      revealItemInDir: platformMocks.revealItemInDir,
    },
  })),
}));

function mockNavigatorPlatform(platform: string) {
  Object.defineProperty(navigator, 'platform', {
    value: platform,
    configurable: true,
  });
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  platformMocks.revealItemInDir.mockResolvedValue(undefined);
});

beforeEach(() => {
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: mockWriteText },
    writable: true,
    configurable: true,
  });
});

describe('FileContextMenu', () => {
  const defaultProps = {
    position: { x: 100, y: 200 },
    ...fileMenuPathActions('/path/to/file.txt'),
    displayName: 'file.txt',
    isDirectory: false,
    isRootFolder: false,
    onClose: vi.fn(),
    onOpen: vi.fn(),
    onOpenInNewPanel: vi.fn(),
    onRename: vi.fn(),
    onDelete: vi.fn(),
    onRemoveFromWorkspace: vi.fn(),
  };

  function fileMenu(props: Partial<ComponentProps<typeof FileContextMenu>> = {}) {
    return <FileContextMenu {...defaultProps} {...props} />;
  }

  const directory = { isDirectory: true };
  const root = { ...directory, isRootFolder: true };
  const pinned = { ...root, pinnedRoot: true };
  const newFiles = {
    onNewNotebook: vi.fn(),
    onNewAssembly: vi.fn(),
    onNewTextFile: vi.fn(),
    onNewFolder: vi.fn(),
  };

  describe('visibility and positioning', () => {
    it('renders at the specified position', () => {
      const rect = vi
        .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
        .mockImplementation(function (this: HTMLElement) {
          const left = Number.parseFloat(this.style.left) || 0;
          const top = Number.parseFloat(this.style.top) || 0;
          return {
            x: left,
            y: top,
            left,
            top,
            right: left + 200,
            bottom: top + 300,
            width: 200,
            height: 300,
            toJSON: () => ({}),
          };
        });
      try {
        render(fileMenu());
        const menu = screen.getByRole('menu');
        expect(menu).toHaveStyle({ left: '100px', top: '200px' });
      } finally {
        rect.mockRestore();
      }
    });

    it('closes when clicking outside', () => {
      const onClose = vi.fn();
      render(fileMenu({ onClose }));

      fireEvent.mouseDown(document.body);

      expect(onClose).toHaveBeenCalled();
    });

    it('closes on Escape key', () => {
      const onClose = vi.fn();
      render(fileMenu({ onClose }));

      fireEvent.keyDown(document, { key: 'Escape' });

      expect(onClose).toHaveBeenCalled();
    });
  });

  describe('file menu items', () => {
    it('keeps a missing Open capability out of keyboard navigation and separators', () => {
      const onNewFolder = vi.fn();
      const onClose = vi.fn();
      render(
        fileMenu({
          isDirectory: true,
          onOpen: undefined,
          onOpenInNewPanel: undefined,
          onNewFolder,
          onClose,
        })
      );
      const menu = screen.getByRole('menu');
      const actions = screen.getAllByRole('menuitem');
      expect(screen.queryByRole('menuitem', { name: /^Open$/ })).not.toBeInTheDocument();
      expect(actions[0]).toHaveTextContent('New Folder');
      expect(actions[0]).toHaveAttribute('tabindex', '0');
      const children = Array.from(menu.children);
      expect(children[0]).not.toHaveAttribute('role', 'separator');
      expect(children.at(-1)).not.toHaveAttribute('role', 'separator');
      for (let i = 1; i < children.length; i++)
        if (children[i].getAttribute('role') === 'separator')
          expect(children[i - 1]).not.toHaveAttribute('role', 'separator');
      actions[0].focus();
      fireEvent.keyDown(actions[0], { key: 'ArrowDown' });
      expect(actions[1]).toHaveFocus();
      fireEvent.keyDown(actions[1], { key: 'ArrowUp' });
      expect(actions[0]).toHaveFocus();
      fireEvent.keyDown(actions[0], { key: 'Enter' });
      expect(onNewFolder).toHaveBeenCalledOnce();
      expect(onClose).toHaveBeenCalledOnce();
    });
    it('starts with a real common action when Open and creation are unavailable', () => {
      render(fileMenu({ isDirectory: true, onOpen: undefined, onOpenInNewPanel: undefined }));
      expect(screen.getByRole('menu').firstElementChild).not.toHaveAttribute('role', 'separator');
      expect(screen.getAllByRole('menuitem')[0]).toHaveAttribute('tabindex', '0');
    });

    it('shows "Copy Relative Path" only when a workspace relative path is provided', () => {
      const { rerender } = render(fileMenu());

      expect(screen.queryByText('Copy Relative Path')).not.toBeInTheDocument();

      rerender(fileMenu(fileMenuPathActions('/path/to/file.txt', 'nested/file.txt')));

      expect(screen.getByText('Copy Relative Path')).toBeInTheDocument();
    });

    it.each([
      {
        context: 'file',
        props: {},
        shown: ['Open', 'Open in New Panel', 'Copy Path', 'Show in folder'],
      },
      { context: 'directory', props: directory, hidden: ['Open in New Panel'] },
      {
        context: 'managed root',
        props: { ...root, onArchiveProject: vi.fn() },
        shown: ['Archive project…'],
        hidden: ['Hide project from Files', 'Delete'],
      },
      {
        context: 'project management',
        props: {
          ...root,
          onProjectHistory: vi.fn(),
          onArchiveProject: vi.fn(),
          onTrashProject: vi.fn(),
        },
        shown: ['Project history…', 'Archive project…', 'Move to Trash…'],
      },
      {
        context: 'protected root',
        props: { ...pinned, onArchiveProject: vi.fn() },
        shown: ['Hide project from Files'],
        hidden: ['Archive project…'],
      },
      {
        context: 'non-root',
        props: { onArchiveProject: vi.fn() },
        hidden: ['Hide project from Files', 'Archive project…'],
      },
    ])('offers the expected actions for a $context', ({ props, shown, hidden }) => {
      render(fileMenu(props));
      expectMenuItems({ shown, hidden });
    });

    it('uses OS-sensitive Delete shortcut hints', () => {
      mockNavigatorPlatform('MacIntel');
      const { rerender } = render(fileMenu());
      expect(within(menuItem('Delete')).getByTestId('context-menu-shortcut')).toHaveTextContent(
        '⌘⌫'
      );

      mockNavigatorPlatform('Win32');
      rerender(fileMenu());
      expect(within(menuItem('Delete')).getByTestId('context-menu-shortcut')).toHaveTextContent(
        'Del'
      );
    });

    it('shows separator between action groups', () => {
      render(fileMenu());

      const separators = screen.getAllByRole('separator');
      expect(separators.length).toBeGreaterThan(0);
    });
  });

  describe('directory menu items', () => {
    it.each([
      { isDirectory: false, isRootFolder: false },
      { isDirectory: true, isRootFolder: false },
      root,
    ])('keeps Notebook and Assembly inside the shared picker for %j', (context) => {
      const onNewTextFile = vi.fn();
      render(
        fileMenu({
          ...context,
          onNewNotebook: vi.fn(),
          onNewAssembly: vi.fn(),
          onNewTextFile,
          newMenuEntries: [
            { id: 'notebook', label: 'Notebook Entry', onSelect: vi.fn() },
            { id: 'assembly', label: 'Assembly', onSelect: vi.fn() },
          ],
        })
      );

      expect(screen.queryByRole('menuitem', { name: 'Notebook Entry' })).not.toBeInTheDocument();
      expect(screen.queryByRole('menuitem', { name: 'Assembly' })).not.toBeInTheDocument();
      chooseMenuItem('New…');
      expect(screen.getByTestId('explorer-add-picker')).toBeInTheDocument();
      expect(menuItem('Notebook Entry')).toBeInTheDocument();
      expect(menuItem('Assembly')).toBeInTheDocument();
      chooseMenuItem('Text File');
      expect(onNewTextFile).toHaveBeenCalledOnce();
    });

    it.each([false, true])(
      'offers folder and nested file creation for isDirectory=%s',
      (isDirectory) => {
        render(fileMenu({ isDirectory, ...newFiles }));
        expectMenuItems({ shown: ['New Folder'] });
        const submenu = menuItem('New File(s)...');
        expect(submenu).toHaveAttribute('aria-haspopup', 'menu');
        fireEvent.click(submenu);
        expectMenuItems({ shown: ['Notebook Entry', 'Assembly', 'Text File'], hidden: ['Folder'] });
        expect(within(menuItem('Text File')).queryByTestId('context-menu-shortcut')).toBeNull();
      }
    );

    it('shows Find in Folder... only for directories when the callback is provided', () => {
      const { rerender } = render(fileMenu({ onFindInFolder: vi.fn(), isDirectory: false }));

      expect(screen.queryByRole('menuitem', { name: 'Find in Folder...' })).not.toBeInTheDocument();

      rerender(fileMenu({ onFindInFolder: vi.fn(), isDirectory: true }));

      expect(menuItem('Find in Folder...')).toBeInTheDocument();
    });
  });

  describe('rename project item', () => {
    it('hides "Rename project…" without a handler or on a pinned reference root', () => {
      const { rerender } = render(fileMenu(root));
      expect(screen.queryByText('Rename project…')).not.toBeInTheDocument();

      rerender(fileMenu({ ...pinned, onRenameProject: vi.fn() }));
      expect(screen.queryByText('Rename project…')).not.toBeInTheDocument();
    });
  });

  describe('root folder menu items', () => {
    it('"Move to Trash…" is destructive (red); "Archive project…" is not', () => {
      render(fileMenu({ ...root, onArchiveProject: vi.fn(), onTrashProject: vi.fn() }));

      expect(screen.getByText('Archive project…').closest('button')).toHaveAttribute(
        'data-tone',
        'default'
      );
      expect(screen.getByText('Move to Trash…').closest('button')).toHaveAttribute(
        'data-tone',
        'danger'
      );
    });
  });

  describe('menu actions', () => {
    const folderActions = { ...directory, onNewFolder: vi.fn(), onFindInFolder: vi.fn() };
    describe.each(['row', 'label'] as const)('clicking a menu %s', (target) => {
      it.each([
        ['Open', 'onOpen', {}],
        ['Open in New Panel', 'onOpenInNewPanel', {}],
        ['Rename', 'onRename', {}],
        ['Delete', 'onDelete', {}],
        ['Move to…', 'onMoveTo', {}],
        ['Rename project…', 'onRenameProject', root],
        ['Hide project from Files', 'onRemoveFromWorkspace', pinned],
        ['Archive project…', 'onArchiveProject', root],
        ['New Folder', 'onNewFolder', folderActions],
        ['Find in Folder...', 'onFindInFolder', folderActions],
      ] as const)('routes %s to %s and closes the menu', (name, handler, props) => {
        const action = vi.fn();
        const close = vi.fn();
        render(fileMenu({ ...props, [handler]: action, onClose: close }));
        expectMenuAction(name, target, action, close);
      });
    });

    it('routes the nested Text File action', () => {
      const action = vi.fn();
      render(fileMenu({ ...directory, onNewTextFile: action, onNewFolder: vi.fn() }));
      chooseMenuItem('New File(s)...');
      chooseMenuItem('Text File');
      expect(action).toHaveBeenCalledOnce();
    });

    it('copies path to clipboard when "Copy Path" is clicked', () => {
      render(fileMenu());

      fireEvent.click(screen.getByText('Copy Path'));

      expect(mockWriteText).toHaveBeenCalledWith('/path/to/file.txt');
    });

    it('copies the workspace relative path to clipboard', () => {
      render(fileMenu(fileMenuPathActions('/path/to/file.txt', 'nested/file.txt')));

      fireEvent.click(screen.getByText('Copy Relative Path'));

      expect(mockWriteText).toHaveBeenCalledWith('nested/file.txt');
    });

    it('reveals the item in the OS file manager', async () => {
      render(fileMenu());

      fireEvent.click(screen.getByText('Show in folder'));

      await waitFor(() => {
        expect(platformMocks.revealItemInDir).toHaveBeenCalledWith('/path/to/file.txt');
      });
    });

    it('offers Duplicate for a supported non-root item and calls its handler', () => {
      const onDuplicate = vi.fn();
      const { unmount } = render(fileMenu({ onDuplicate }));

      chooseMenuItem('Duplicate');
      expect(onDuplicate).toHaveBeenCalledOnce();

      unmount();
      const { rerender } = render(
        fileMenu({ isDirectory: true, isRootFolder: false, onDuplicate: vi.fn() })
      );
      expect(menuItem('Duplicate')).toBeInTheDocument();
      rerender(fileMenu({ isRootFolder: true, onDuplicate: vi.fn() }));
      expect(screen.queryByRole('menuitem', { name: 'Duplicate' })).not.toBeInTheDocument();
    });

    it('shows "Move to…" only when onMoveTo is provided and the item is not a root folder', () => {
      const { rerender } = render(fileMenu());

      expect(screen.queryByRole('menuitem', { name: 'Move to…' })).not.toBeInTheDocument();

      rerender(fileMenu({ onMoveTo: vi.fn() }));
      expect(menuItem('Move to…')).toBeInTheDocument();

      rerender(fileMenu({ ...root, onMoveTo: vi.fn(), onArchiveProject: vi.fn() }));
      expect(screen.queryByRole('menuitem', { name: 'Move to…' })).not.toBeInTheDocument();
    });
  });

  describe('keyboard navigation', () => {
    it('can navigate with arrow keys', () => {
      render(fileMenu());

      const firstItem = menuItem('Open');
      firstItem.focus();

      fireEvent.keyDown(firstItem, { key: 'ArrowDown' });

      expect(menuItem('Open in New Panel')).toHaveFocus();
    });

    it('keeps arrow-key navigation on top-level items when the New File submenu is open', () => {
      render(fileMenu({ onNewTextFile: vi.fn(), onNewFolder: vi.fn() }));

      const newItem = menuItem('New File(s)...');
      fireEvent.click(newItem);
      newItem.focus();

      fireEvent.keyDown(newItem, { key: 'ArrowDown' });

      expect(menuItem('Copy Path')).toHaveFocus();
    });

    it('can select with Enter key', () => {
      const onOpen = vi.fn();
      render(fileMenu({ onOpen }));

      const openItem = screen.getByText('Open');
      openItem.focus();
      fireEvent.keyDown(openItem, { key: 'Enter' });

      expect(onOpen).toHaveBeenCalled();
    });
  });

  describe('accessibility', () => {
    it('has role="menu"', () => {
      render(fileMenu());

      expect(screen.getByRole('menu')).toBeInTheDocument();
    });

    it('menu items have role="menuitem"', () => {
      render(fileMenu());

      const menuItems = screen.getAllByRole('menuitem');
      expect(menuItems.length).toBeGreaterThan(0);
    });

    it('normalizes top-level and submenu row rhythm for compact context menus', () => {
      render(fileMenu({ onNewTextFile: vi.fn(), onNewFolder: vi.fn() }));

      fireEvent.click(menuItem('New File(s)...'));

      for (const item of screen.getAllByRole('menuitem')) {
        expect(item).toHaveClass('wp-menu-row');
        expect(item.closest('[data-menu-density]')).toHaveAttribute('data-menu-density', 'compact');
        expect(item.querySelector('.wp-menu-row-label')).not.toBeNull();
      }

      for (const separator of screen.getAllByRole('separator')) {
        expect(separator).toHaveClass('wp-menu-separator');
      }
    });

    it('renders OS-native shortcut hints in faint right-aligned text without changing accessible names', () => {
      mockNavigatorPlatform('MacIntel');

      render(
        fileMenu({
          ...fileMenuPathActions('/path/to/file.txt', 'nested/file.txt'),
          isDirectory: true,
          onNewTextFile: vi.fn(),
          onNewFolder: vi.fn(),
          onFindInFolder: vi.fn(),
        })
      );

      expect(menuItem('New Folder')).toBeInTheDocument();
      expect(menuItem('Find in Folder...')).toBeInTheDocument();
      expect(screen.getByText('⌘⇧N').closest('.wp-menu-row-shortcut')).toHaveAttribute(
        'aria-hidden',
        'true'
      );
      expect(screen.getByText('⌘⌥⇧C').closest('.wp-menu-row-shortcut')).toHaveAttribute(
        'aria-hidden',
        'true'
      );
      expect(screen.queryByText('Shift+Cmd+N')).not.toBeInTheDocument();
    });

    it('does not advertise Cmd+Shift+F for Find in Folder because global search owns it', () => {
      mockNavigatorPlatform('MacIntel');

      render(fileMenu({ isDirectory: true, onFindInFolder: vi.fn() }));

      const findInFolderItem = menuItem('Find in Folder...');
      expect(
        within(findInFolderItem).queryByTestId('context-menu-shortcut')
      ).not.toBeInTheDocument();
    });

    it('does not show a generic shortcut on New File because the child file type owns it', () => {
      mockNavigatorPlatform('MacIntel');

      render(fileMenu(newFiles));

      const newFileItem = menuItem('New File(s)...');
      expect(within(newFileItem).queryByTestId('context-menu-shortcut')).not.toBeInTheDocument();

      fireEvent.click(newFileItem);

      for (const name of ['Notebook Entry', 'Assembly', 'Text File']) {
        expect(within(menuItem(name)).queryByTestId('context-menu-shortcut')).toBeNull();
      }
    });

    it('has aria-label describing the context', () => {
      render(fileMenu());

      const menu = screen.getByRole('menu');
      expect(menu).toHaveAttribute('aria-label', 'File actions for file.txt');
    });
  });
});
