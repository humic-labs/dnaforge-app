/* @vitest-environment jsdom */

import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MolecularViewWorkspace } from './MolecularViewWorkspace';

describe('MolecularViewWorkspace legend surface', () => {
  it('keeps an empty legend surface from being a vertical scrollport', () => {
    render(
      <MolecularViewWorkspace>
        <div />
      </MolecularViewWorkspace>
    );
    const surface = screen.getByTestId('molecular-view-legend-surface');
    expect(surface).toHaveAttribute('data-overflow-y', 'none');
    expect(surface).toHaveClass('overflow-y-clip');
    expect(surface).not.toHaveClass('overflow-y-auto');
  });

  it('scrolls the legend surface when its content is taller than the pane', () => {
    const scrollHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollHeight');
    const clientHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
    Object.defineProperty(HTMLElement.prototype, 'scrollHeight', {
      configurable: true,
      get: () => 400,
    });
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get: () => 40,
    });
    try {
      render(
        <MolecularViewWorkspace>
          <div />
        </MolecularViewWorkspace>
      );
      const surface = screen.getByTestId('molecular-view-legend-surface');
      expect(surface).toHaveAttribute('data-overflow-y', 'auto');
      expect(surface).toHaveClass('overflow-y-auto');
    } finally {
      if (scrollHeight) Object.defineProperty(HTMLElement.prototype, 'scrollHeight', scrollHeight);
      if (clientHeight) Object.defineProperty(HTMLElement.prototype, 'clientHeight', clientHeight);
    }
  });
});
