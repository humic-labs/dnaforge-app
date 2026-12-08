import { fireEvent, screen, within } from '@testing-library/react';
import { expect } from 'vitest';

export function menuItem(name: string, menu?: HTMLElement) {
  return (menu ? within(menu) : screen).getByRole('menuitem', { name, exact: true });
}

export function chooseMenuItem(name: string, menu?: HTMLElement) {
  fireEvent.click(menuItem(name, menu));
}

export function expectMenuAction(
  name: string,
  target: 'row' | 'label',
  ...handlers: (() => void)[]
) {
  const item = menuItem(name);
  fireEvent.click(target === 'row' ? item : within(item).getByText(name, { exact: true }));
  for (const handle of handlers) expect(handle).toHaveBeenCalledOnce();
}

export function expectMenuItems(
  { shown = [], hidden = [] }: { shown?: readonly string[]; hidden?: readonly string[] },
  menu?: HTMLElement
) {
  const scope = menu ? within(menu) : screen;
  for (const name of shown) {
    const item = menuItem(name, menu);
    expect(item).toBeVisible();
    expect(item).toHaveTextContent(name);
  }
  for (const name of hidden) {
    expect(scope.queryByRole('menuitem', { name, exact: true })).toBeNull();
    expect(scope.queryByText(name, { exact: true })).toBeNull();
  }
}
