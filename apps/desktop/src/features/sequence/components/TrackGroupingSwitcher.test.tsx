import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TrackGroupingSwitcher, type GroupingVariant } from './TrackGroupingSwitcher';

function Switcher() {
  const [value, setValue] = useState<GroupingVariant>('counts');
  return <TrackGroupingSwitcher value={value} onChange={setValue} />;
}

describe('track grouping selector', () => {
  it('offers all ten layouts as direct actions and shows the selected name', () => {
    render(<Switcher />);
    const group = within(screen.getByRole('group', { name: 'Track grouping' }));
    const buttons = group.getAllByRole('button');
    const names = [
      'Member count',
      'Indent',
      'Section headings',
      'Owner labels',
      'Side rail',
      'Section rules',
      'Whitespace',
      'Owner column',
      'Hover family',
      'Group tabs',
    ];
    expect(buttons).toHaveLength(names.length);
    names.forEach((name, index) => {
      const letter = String.fromCharCode(65 + index);
      const button = group.getByRole('button', { name: letter + ' · ' + name });
      expect(button.textContent).toBe(letter);
      fireEvent.click(button);
      expect(group.getByText(name)).toBeVisible();
      expect(group.getAllByRole('button', { pressed: true })).toEqual([button]);
      expect(button.tabIndex).toBe(0);
      expect(buttons.filter((other) => other.tabIndex === 0)).toEqual([button]);
    });
  });

  it('moves focus and selection together while leaving unrelated shortcuts and inputs alone', () => {
    const outerKey = vi.fn();
    render(
      <div onKeyDown={outerKey}>
        <Switcher />
        <input aria-label="Other input" />
      </div>
    );
    const button = (name: string) => screen.getByRole('button', { name });
    const first = button('A · Member count');
    const last = button('J · Group tabs');
    first.focus();
    fireEvent.keyDown(first, { key: 'ArrowLeft' });
    expect(last).toHaveFocus();
    expect(last).toHaveAttribute('aria-pressed', 'true');
    fireEvent.keyDown(last, { key: 'ArrowDown' });
    expect(first).toHaveFocus();
    fireEvent.keyDown(first, { key: 'End' });
    expect(last).toHaveFocus();
    fireEvent.keyDown(last, { key: 'Home' });
    expect(first).toHaveFocus();
    expect(outerKey).not.toHaveBeenCalled();
    fireEvent.keyDown(first, { key: 'ArrowRight', altKey: true });
    const input = screen.getByRole('textbox');
    input.focus();
    fireEvent.keyDown(input, { key: 'ArrowRight' });
    expect(input).toHaveFocus();
    expect(outerKey).toHaveBeenCalledTimes(2);
    expect(first).toHaveAttribute('aria-pressed', 'true');
  });
});
