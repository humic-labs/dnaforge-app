import type { ComponentProps } from 'react';
import { Select } from '../../ui';

export function MetadataPicker({
  ariaLabel,
  searchLabel = `Search ${ariaLabel.toLowerCase()}`,
  ...props
}: Omit<ComponentProps<typeof Select>, 'searchable'>) {
  return <Select {...props} ariaLabel={ariaLabel} searchLabel={searchLabel} searchable />;
}
