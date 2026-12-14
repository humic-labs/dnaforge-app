import { userMessage } from '@waypoint/user-messages';
import { isApiError, multipleAlignment, multipleProteinAlignment } from '@waypoint/api-client';
import { parseFasta, type ParsedFastaSequence } from '@waypoint/plasmid-viewer/parsers';
import { classifyMoleculeType, PARSER_DISPATCH_LIMITS } from '@waypoint/sequence-utils';

const MAX_RECORDS = 128;
const MAX_SYMBOLS = 1_000_000;
const MAX_CELLS = 8_000_000;

export async function alignFasta(
  records: readonly ParsedFastaSequence[],
  files: readonly File[],
  signal: AbortSignal
) {
  const sizeError = userMessage('alignment.fastaCount');
  if (records.length + files.length > MAX_RECORDS) throw new Error(sizeError);
  const inputs = [...records];
  let bytes = 0;
  for (const file of files) {
    bytes += file.size;
    if (bytes > PARSER_DISPATCH_LIMITS.fastaIndexedBytes)
      throw new Error(userMessage('alignment.fastaSize'));
    const contents = await file.arrayBuffer();
    signal.throwIfAborted();
    const source = new TextDecoder('utf-8', { fatal: true }).decode(contents);
    const parsed = parseFasta(source, { complete: true });
    if (inputs.length + parsed.length > MAX_RECORDS) throw new Error(sizeError);
    inputs.push(...parsed);
  }
  if (inputs.length < 2) throw new Error(sizeError);
  const total = inputs.reduce((sum, input) => sum + input.length, 0);
  if (
    total > MAX_SYMBOLS ||
    inputs.length * total > MAX_CELLS ||
    inputs.some((r) => r.length > 100_000)
  )
    throw new Error(userMessage('alignment.fastaSize'));

  const kinds = inputs.map((input) => classifyMoleculeType(input.sequence).kind);
  const protein = kinds.includes('protein');
  if (protein && kinds.some((kind) => kind === 'dna' || kind === 'rna'))
    throw new Error(userMessage('alignment.fastaMixed'));
  const alphabet = protein ? /^[ACDEFGHIKLMNPQRSTVWYX*-]+$/i : /^[ACGTUNRYKMSWBDHV-]+$/i;
  const sequences = inputs.map(({ sequence }, index) => {
    if (!alphabet.test(sequence) || !/[a-z]/i.test(sequence))
      throw new Error(userMessage('alignment.fastaInvalid'));
    return { id: String(index), sequence: sequence.toUpperCase() };
  });
  const align = protein ? multipleProteinAlignment : multipleAlignment;
  const response = await align({ sequences }, { signal }).catch((error) => {
    if (isApiError(error) && error.status === 504)
      throw new Error(userMessage('alignment.fastaTimeout'));
    throw new Error(userMessage('alignment.fastaService'));
  });
  if (response.status !== 200) throw new Error(userMessage('alignment.fastaInvalid'));
  const { num_sequences, alignment_length, aligned_sequences } = response.data;
  if (num_sequences !== inputs.length || aligned_sequences.length !== inputs.length)
    throw new Error(userMessage('alignment.fastaResult'));
  const rows = new Map(aligned_sequences.map((row) => [row.id, row.sequence]));
  return inputs.map((input, index) => {
    const { id, sequence } = sequences[index];
    const row = rows.get(id);
    if (
      typeof row !== 'string' ||
      row.length !== alignment_length ||
      row.toUpperCase().replaceAll('-', '') !== sequence.replaceAll('-', '')
    )
      throw new Error(userMessage('alignment.fastaResult'));
    return { name: input.name, description: input.description, sequence: row.toUpperCase() };
  });
}
