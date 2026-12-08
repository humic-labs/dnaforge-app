import { fireEvent } from '@testing-library/react';

export function editFileName(input: HTMLElement, name: string, commit: 'Enter' | 'blur') {
  fireEvent.change(input, { target: { value: name } });
  if (commit === 'blur') fireEvent.blur(input);
  else fireEvent.keyDown(input, { key: 'Enter' });
}
