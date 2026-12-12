import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { useRef, useState } from 'react';
import { PortalMenu } from './PortalMenu';
import { useMenu, type MenuCloseReason } from '@waypoint/ui-components';

let rectSpy: ReturnType<typeof vi.spyOn> | undefined;
beforeEach(() => {
  rectSpy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 400, 100, 20));
});
afterEach(() => rectSpy?.mockRestore());

function Harness({
  horizontalAlign = 'end',
  preferredSide,
  placement = 'dropdown',
  allowFlip,
}: {
  horizontalAlign?: 'start' | 'end';
  preferredSide?: 'top' | 'bottom';
  placement?: 'dropdown' | 'submenu';
  allowFlip?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  return (
    <div data-testid="clip" style={{ overflow: 'hidden', width: 120, height: 40 }}>
      <button ref={btnRef} data-testid="trigger" onClick={() => setOpen((v) => !v)}>
        open
      </button>
      <PortalMenu
        open={open}
        anchorRef={btnRef}
        horizontalAlign={horizontalAlign}
        preferredSide={preferredSide}
        placement={placement}
        allowFlip={allowFlip}
        data-testid="menu"
        onRequestClose={() => setOpen(false)}
      >
        <button role="menuitem" data-testid="opt" onClick={() => setOpen(false)}>
          option
        </button>
        <span data-testid="inside">stays open on click</span>
      </PortalMenu>
    </div>
  );
}

describe('PortalMenu', () => {
  it('closes a point menu before the editor behind it handles Escape', () => {
    const close = vi.fn();
    const editorKeyDown = vi.fn((event) => event.preventDefault());
    render(
      <>
        <textarea aria-label="Notebook" onKeyDown={editorKeyDown} />
        <PortalMenu role="menu" open anchorPoint={{ x: 20, y: 20 }} onRequestClose={close}>
          <button>Center selection</button>
        </PortalMenu>
      </>
    );
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
    expect(close).toHaveBeenCalledWith('escape');
    expect(editorKeyDown).not.toHaveBeenCalled();
  });

  it.each([5, 45])('aligns the first submenu row after a %ipx inset', (inset) => {
    rectSpy?.mockImplementation(function (this: HTMLElement) {
      const surface = this.getAttribute('data-testid') === 'menu';
      const option = this.getAttribute('data-testid') === 'opt';
      const menuTop = Number.parseFloat(screen.queryByTestId('menu')?.style.top ?? '400');
      const top = surface ? menuTop : option ? menuTop + inset : 400;
      const height = surface ? 160 : 28;
      return new DOMRect(100, top, 100, height);
    });
    render(<Harness placement="submenu" />);
    fireEvent.click(screen.getByTestId('trigger'));
    expect(screen.getByTestId('opt').getBoundingClientRect().top).toBe(
      screen.getByTestId('trigger').getBoundingClientRect().top
    );
  });

  it('opens below a part when requested without changing the composer default', () => {
    const view = render(<Harness preferredSide="bottom" />);
    fireEvent.click(screen.getByTestId('trigger'));
    expect(screen.getByTestId('menu').style.top).toBe('424px');
    expect(screen.getByTestId('menu').style.bottom).toBe('');
    view.unmount();
    render(<Harness />);
    fireEvent.click(screen.getByTestId('trigger'));
    expect(screen.getByTestId('menu').style.top).toBe('');
    expect(screen.getByTestId('menu').style.bottom).not.toBe('');
  });
  it('keeps a below-field menu below when space is limited and bounds its height', () => {
    rectSpy?.mockReturnValue(new DOMRect(100, 620, 100, 40));
    render(<Harness preferredSide="bottom" allowFlip={false} />);
    fireEvent.click(screen.getByTestId('trigger'));
    const menu = screen.getByTestId('menu');
    expect(menu).toHaveAttribute('data-placement', 'below');
    expect(menu.style.top).toBe('664px');
    expect(parseFloat(menu.style.maxHeight)).toBeLessThanOrEqual(window.innerHeight - 672);
  });

  it('mounts under <body>, escaping an overflow-hidden ancestor', () => {
    render(<Harness />);
    expect(screen.queryByTestId('menu')).toBeNull();
    fireEvent.click(screen.getByTestId('trigger'));
    const menu = screen.getByTestId('menu');
    expect(screen.getByTestId('clip').contains(menu)).toBe(false);
    expect(document.body.contains(menu)).toBe(true);
  });

  it('clamps a left-overflowing menu back on-screen (re-pins by left)', () => {
    rectSpy?.mockImplementation(function (this: HTMLElement) {
      const wide = this.getAttribute?.('role') === 'listbox';
      return wide
        ? new DOMRect(-210, 200, 320, 240)
        : new DOMRect(10, 500, 100, 20);
    });
    render(<Harness />);
    fireEvent.click(screen.getByTestId('trigger'));
    const menu = screen.getByTestId('menu');
    expect(menu.style.left).toBe('8px');
    expect(menu.style.right).toBe('');
  });

  it('can align a wide menu from the trigger start edge', () => {
    render(<Harness horizontalAlign="start" />);
    fireEvent.click(screen.getByTestId('trigger'));
    const menu = screen.getByTestId('menu');
    expect(menu.style.left).toBe('100px');
    expect(menu.style.right).toBe('');
  });

  it('closes on Escape and on an outside click, but NOT on a click inside the menu', () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId('trigger'));
    fireEvent.mouseDown(screen.getByTestId('inside'));
    expect(screen.getByTestId('menu')).toBeInTheDocument();
    act(() => {
      fireEvent.keyDown(document, { key: 'Escape' });
    });
    expect(screen.queryByTestId('menu')).toBeNull();
    fireEvent.click(screen.getByTestId('trigger'));
    expect(screen.getByTestId('menu')).toBeInTheDocument();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId('menu')).toBeNull();
  });

  it('closes when an open menu anchor becomes hidden after placement', () => {
    render(<Harness />);
    fireEvent.click(screen.getByTestId('trigger'));
    expect(screen.getByTestId('menu')).toBeInTheDocument();

    rectSpy?.mockReturnValue(new DOMRect(0, 0, 0, 0));
    act(() => {
      window.dispatchEvent(new Event('resize'));
      window.dispatchEvent(new Event('scroll'));
    });

    expect(screen.queryByTestId('menu')).toBeNull();
  });

  it('opens a submenu to the left near the right edge and clamps it above the bottom edge', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 });
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 600 });
    rectSpy?.mockImplementation(function (this: HTMLElement) {
      if (this.getAttribute?.('data-testid') === 'menu') {
        return new DOMRect(720, 400, 256, 260);
      }
      return new DOMRect(980, 400, 20, 30);
    });

    render(<Harness placement="submenu" />);
    fireEvent.click(screen.getByTestId('trigger'));
    const menu = screen.getByTestId('menu');
    expect(menu.style.right).toBe('48px');
    expect(menu.style.left).toBe('');
    expect(menu.style.top).toBe('332px');
    expect(menu.style.bottom).toBe('');
  });
});

function FocusHarness({
  onClose,
  role = 'menu',
  searchOnly = false,
}: {
  onClose: (reason: MenuCloseReason) => void;
  role?: 'menu' | 'dialog';
  searchOnly?: boolean;
}) {
  const anchorRef = useRef<HTMLButtonElement>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const menu = useMenu({
    items: [{ id: 'dialog', textValue: 'Open dialog' }],
    onActivate: () => setDialogOpen(true),
    onClose,
  });
  return (
    <>
      <button data-testid="before-menu">Before</button>
      <button ref={anchorRef} data-testid="focus-trigger" onClick={() => menu.openMenu()}>
        Open actions
      </button>
      <button data-testid="after-menu">After</button>
      <PortalMenu
        open={menu.isOpen}
        menu={menu}
        anchorRef={anchorRef}
        onRequestClose={() => {}}
        role={role}
        data-testid="focus-menu"
      >
        <button
          data-testid="focus-option"
          tabIndex={searchOnly ? -1 : undefined}
          onClick={() => menu.activate('dialog')}
        >
          Open dialog
        </button>
        <input aria-label="Search actions" />
        {role === 'dialog' && !searchOnly && <input aria-label="Additional details" />}
      </PortalMenu>
      {dialogOpen && (
        <div role="dialog">
          <input autoFocus aria-label="Dialog name" />
        </div>
      )}
    </>
  );
}

function openFocusMenu() {
  const trigger = screen.getByTestId('focus-trigger');
  act(() => trigger.focus());
  fireEvent.click(trigger);
  const option = screen.getByTestId('focus-option');
  act(() => option.focus());
  return { trigger, option };
}

describe('PortalMenu close focus', () => {
  it('keeps dialog Tab native inside the form and closes without restoring after focus leaves', async () => {
    const onClose = vi.fn();
    render(<FocusHarness onClose={onClose} role="dialog" />);
    const { trigger } = openFocusMenu();
    const restore = vi.spyOn(trigger, 'focus');
    const search = screen.getByRole('textbox', { name: 'Search actions' });
    const details = screen.getByRole('textbox', { name: 'Additional details' });
    act(() => search.focus());
    const internalTab = new KeyboardEvent('keydown', {
      key: 'Tab',
      bubbles: true,
      cancelable: true,
    });
    fireEvent(search, internalTab);
    expect(internalTab.defaultPrevented).toBe(false);
    act(() => details.focus());
    expect(details).toHaveFocus();
    expect(screen.getByTestId('focus-menu')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(details, { key: 'Tab' });
    const destination = screen.getByTestId('after-menu');
    act(() => destination.focus());
    await act(async () => {});
    expect(destination).toHaveFocus();
    expect(screen.queryByTestId('focus-menu')).not.toBeInTheDocument();
    expect(onClose).toHaveBeenCalledExactlyOnceWith('tab');
    expect(restore).not.toHaveBeenCalled();
  });

  it('keeps dialog Shift+Tab native between fields', () => {
    const onClose = vi.fn();
    render(<FocusHarness onClose={onClose} role="dialog" />);
    openFocusMenu();
    const details = screen.getByRole('textbox', { name: 'Additional details' });
    act(() => details.focus());
    const tab = new KeyboardEvent('keydown', {
      key: 'Tab',
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    fireEvent(details, tab);
    expect(tab.defaultPrevented).toBe(false);
    expect(screen.getByTestId('focus-menu')).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it.each([
    { field: 'Additional details', searchOnly: false, shiftKey: false, destination: 'after-menu' },
    { field: 'Open dialog', searchOnly: false, shiftKey: true, destination: 'before-menu' },
    { field: 'Search actions', searchOnly: true, shiftKey: false, destination: 'after-menu' },
    { field: 'Search actions', searchOnly: true, shiftKey: true, destination: 'before-menu' },
  ])(
    'moves Tab out of a dialog from $field (shift=$shiftKey) to $destination',
    async ({ field, searchOnly, shiftKey, destination }) => {
      const onClose = vi.fn();
      render(<FocusHarness onClose={onClose} role="dialog" searchOnly={searchOnly} />);
      const { trigger } = openFocusMenu();
      const restore = vi.spyOn(trigger, 'focus');
      const source = screen.getByRole(field === 'Open dialog' ? 'button' : 'textbox', {
        name: field,
      });
      act(() => source.focus());
      const tab = new KeyboardEvent('keydown', {
        key: 'Tab',
        shiftKey,
        bubbles: true,
        cancelable: true,
      });
      fireEvent(source, tab);
      expect(tab.defaultPrevented).toBe(true);
      await act(async () => {});
      expect(screen.getByTestId(destination)).toHaveFocus();
      expect(screen.queryByTestId('focus-menu')).not.toBeInTheDocument();
      expect(restore).not.toHaveBeenCalled();
      expect(onClose).toHaveBeenCalledExactlyOnceWith('tab');
    }
  );

  it.each([' ', 'ArrowLeft', 'ArrowRight', 'Home', 'End'])(
    'preserves native text editing for %j bubbling from a search input',
    (key) => {
      const onClose = vi.fn();
      render(<FocusHarness onClose={onClose} />);
      openFocusMenu();
      const search = screen.getByRole('textbox', { name: 'Search actions' });
      act(() => search.focus());
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      fireEvent(search, event);
      expect(event.defaultPrevented).toBe(false);
      expect(search).toHaveFocus();
      expect(screen.getByTestId('focus-menu')).toBeInTheDocument();
      expect(onClose).not.toHaveBeenCalled();
    }
  );

  it('returns Escape to its trigger and reports the reason once', async () => {
    const onClose = vi.fn();
    render(<FocusHarness onClose={onClose} />);
    const { trigger, option } = openFocusMenu();
    fireEvent.keyDown(option, { key: 'Escape' });
    await act(async () => {});
    expect(screen.queryByTestId('focus-menu')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    expect(onClose).toHaveBeenCalledExactlyOnceWith('escape');
  });

  it('allows an outside pointer destination to take focus without touching the trigger', async () => {
    const onClose = vi.fn();
    render(<FocusHarness onClose={onClose} />);
    const { trigger } = openFocusMenu();
    const restore = vi.spyOn(trigger, 'focus');
    const destination = screen.getByTestId('after-menu');
    fireEvent.mouseDown(destination);
    act(() => destination.focus());
    await act(async () => {});
    expect(destination).toHaveFocus();
    expect(restore).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledExactlyOnceWith('outside-pointer');
  });

  it.each([
    { shiftKey: false, destination: 'after-menu' },
    { shiftKey: true, destination: 'before-menu' },
  ])(
    'continues Tab navigation from a portaled input with shift=$shiftKey',
    async ({ shiftKey, destination }) => {
      const onClose = vi.fn();
      render(<FocusHarness onClose={onClose} />);
      const { trigger } = openFocusMenu();
      const restore = vi.spyOn(trigger, 'focus');
      const search = screen.getByRole('textbox', { name: 'Search actions' });
      act(() => search.focus());
      fireEvent.keyDown(search, { key: 'Tab', shiftKey });
      await act(async () => {});
      expect(screen.queryByTestId('focus-menu')).not.toBeInTheDocument();
      expect(screen.getByTestId(destination)).toHaveFocus();
      expect(restore).not.toHaveBeenCalled();
      expect(onClose).toHaveBeenCalledExactlyOnceWith('tab');
    }
  );

  it('does not restore browser focus when its window loses focus', async () => {
    const onClose = vi.fn();
    render(<FocusHarness onClose={onClose} />);
    const { trigger } = openFocusMenu();
    const restore = vi.spyOn(trigger, 'focus');
    fireEvent(window, new Event('blur'));
    await act(async () => {});
    expect(screen.queryByTestId('focus-menu')).not.toBeInTheDocument();
    expect(restore).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledExactlyOnceWith('window-blur');
  });

  it('keeps focus in a dialog opened by a menu command after queued cleanup', async () => {
    const onClose = vi.fn();
    render(<FocusHarness onClose={onClose} />);
    const { option } = openFocusMenu();
    fireEvent.click(option);
    await act(async () => {});
    expect(screen.getByRole('textbox', { name: 'Dialog name' })).toHaveFocus();
    expect(screen.queryByTestId('focus-menu')).not.toBeInTheDocument();
    expect(onClose).toHaveBeenCalledExactlyOnceWith('selection');
  });
});
