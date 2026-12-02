// @vitest-environment jsdom
import React from 'react';
import { render } from '@testing-library/react';
import { expect, it } from 'vitest';
import { LinearMSAView } from './LinearMSAView';

it('preserves the insertion label as a single tooltip value', () => {
  const label = 'sample "A" & B';
  const { container } = render(
    <LinearMSAView
      referenceSequence="A"
      tracks={[
        {
          id: 'sample',
          label: 'Sample',
          status: 'variants',
          identity: 1,
          alignment: {
            bases: [{ base: 'A', refBase: 'A', mutation: null }],
            insertions: [{ afterRefPos: 0, bases: label }],
          },
        },
      ]}
    />
  );
  expect(container.querySelector('[title^="Insertion:"]')?.getAttribute('title')).toBe(
    `Insertion: ${label}`
  );
});
