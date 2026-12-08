import type { ReactNode } from 'react';
import {
  MetadataFieldRow,
  MetadataValue as MetadataLayoutValue,
} from './entity-metadata/MetadataLayout';

export { MetadataFieldList as MetadataList } from './entity-metadata/MetadataLayout';

export function MetadataRow({
  label,
  description,
  required,
  children,
}: {
  label: string;
  description?: string;
  required?: boolean;
  children: ReactNode;
}) {
  return (
    <MetadataFieldRow label={label} description={description} required={required}>
      <MetadataLayoutValue>{children}</MetadataLayoutValue>
    </MetadataFieldRow>
  );
}
