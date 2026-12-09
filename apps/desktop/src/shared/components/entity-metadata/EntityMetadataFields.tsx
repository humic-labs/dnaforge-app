import { temporalFieldDisplay } from '../../registry-temporal-input';
import { MetadataValue } from '../MetadataValue';

export function RegistryRecordValue({ type, value }: { type: string; value: unknown }) {
  if (type === 'datetime' && value !== null && value !== undefined && value !== '') {
    return <>{temporalFieldDisplay('datetime', value)}</>;
  }
  if (
    type === 'protein_sequence' &&
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value)
  ) {
    if (
      'mode' in value &&
      value.mode === 'inline' &&
      'aminoAcids' in value &&
      typeof value.aminoAcids === 'string'
    ) {
      const sequence = value.aminoAcids;
      return (
        <span className="font-mono">
          {sequence.length > 80
            ? `${sequence.slice(0, 80)}… (${sequence.length.toLocaleString()} aa)`
            : sequence}
        </span>
      );
    }
    if ('mode' in value && value.mode === 'file') {
      const length =
        'length' in value &&
        typeof value.length === 'number' &&
        Number.isFinite(value.length) &&
        value.length >= 0
          ? `${value.length.toLocaleString()} aa`
          : 'Protein sequence';
      return <span>{length} · Stored in file</span>;
    }
    return <span className="text-warning">Sequence not available</span>;
  }
  return <MetadataValue type={type} value={value} />;
}
