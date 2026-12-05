import { readCompressedGenBank } from './compressed-genbank-reader';
import { sha256Hex } from './sha256-sync';
import {
  decodeSequenceDocument,
  type AnnotatedSequence,
  type SequenceDocument,
  type SequenceFormat,
} from '@waypoint/sequence-utils';
import { isBinarySequenceFilePath } from '@waypoint/sequence-utils/sequence-file-types';
import { isCompressedGenBankPath } from './scientific-file-types';

export function isBinarySequencePath(filePath: string): boolean {
  return isBinarySequenceFilePath(filePath);
}

export function parseSequenceFileAsDocument(
  content: string | ArrayBuffer | Uint8Array,
  filePath: string,
  contentHash?: string
): SequenceDocument {
  return decodeSequenceDocument(content, {
    path: filePath,
    contentHash:
      contentHash ??
      sha256Hex(
        typeof content === 'string' || content instanceof Uint8Array
          ? content
          : new Uint8Array(content)
      ),
    filename: filePath.split(/[\\/]/).pop() || filePath,
    ...(isCompressedGenBankPath(filePath) ? { format: 'genbank' as const } : {}),
  });
}

export function parseBinarySequenceFileAsAnnotated(
  content: ArrayBuffer | Uint8Array,
  filePath: string
): { sequence: AnnotatedSequence; format: SequenceFormat; document: SequenceDocument } {
  const document = parseSequenceFileAsDocument(content, filePath);
  return {
    sequence: document.sequence,
    format: document.format,
    document,
  };
}

export function parseTextSequenceFileAsAnnotated(
  content: string,
  filePath: string,
  contentHash?: string
): { sequence: AnnotatedSequence; format: SequenceFormat; document: SequenceDocument } {
  const document = parseSequenceFileAsDocument(content, filePath, contentHash);
  return {
    sequence: document.sequence,
    format: document.format,
    document,
  };
}

export async function parseVerifiedSequenceBytes(
  bytes: Uint8Array,
  filePath: string,
  expectedHash: string
) {
  const hash = sha256Hex(bytes);
  if (hash !== expectedHash) throw new Error('Reference contents changed before parsing.');
  const rawContent = isBinarySequencePath(filePath)
    ? null
    : isCompressedGenBankPath(filePath)
      ? await readCompressedGenBank(bytes)
      : new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  const document = parseSequenceFileAsDocument(rawContent ?? bytes, filePath, hash);
  return { sequence: document.sequence, format: document.format, rawContent };
}
