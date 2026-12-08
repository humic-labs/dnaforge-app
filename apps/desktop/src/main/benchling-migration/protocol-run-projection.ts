import { createHash } from 'node:crypto';
import type { SourceObject } from '../../shared/benchling-migration';

export const PROTOCOL_RUN_DOCUMENT_SCHEMA = 'dnaforge.protocol-run.v1' as const;

const SHA256 = /^sha256:[a-f0-9]{64}$/;
const SAFE_KEY = /^[A-Za-z][A-Za-z0-9_-]*$/;

export type ProtocolRunStatus = 'in_progress' | 'completed';

export type ProtocolRunValue =
  | { type: 'text'; value: string }
  | { type: 'number'; value: number }
  | { type: 'boolean'; value: boolean }
  | { type: 'date'; value: string }
  | {
      type: 'quantity';
      lexical: string;
      value: number | null;
      unit: string;
      unitCompatibility: 'recognized' | 'unrecognized';
    }
  | {
      type: 'record';
      sourceId: string;
      destinationId: string;
      label: string;
    }
  | {
      type: 'attachment';
      hash: string;
      fileName: string;
      mediaType?: string;
    };

export type ProtocolRunSlot = {
  key: string;
  label: string;
  value: ProtocolRunValue;
};

export type ProtocolRunMeasurement = ProtocolRunSlot & {
  recordedAt?: string;
};

export type ProtocolRunTableCell = {
  type: 'text' | 'number' | 'formula';
  value: string;
  computed?: string | number;
  formulaCompatibility?: 'supported' | 'unsupported';
  stale?: boolean;
};

export type ProtocolRunTable = {
  id: string;
  name: string;
  rows: number;
  cols: number;
  cells: ProtocolRunTableCell[][];
};

export type ProtocolRunLink =
  | {
      relation: string;
      state: 'exact';
      sourceTargetId: string;
      destinationTargetId: string;
      label?: string;
    }
  | {
      relation: string;
      state: 'external';
      url: string;
      label?: string;
    }
  | {
      relation: string;
      state: 'source_broken';
      sourceTargetId?: string;
      label?: string;
    };

export type ProtocolRunAmendment = {
  id: string;
  sequence: number;
  at: string;
  actor: string | null;
  reason: string;
  path: string;
  value: ProtocolRunValue;
};

export type ProtocolRunDocument = {
  schema: typeof PROTOCOL_RUN_DOCUMENT_SCHEMA;
  kind: 'protocol_run';
  id: string;
  title: string;
  status: ProtocolRunStatus;
  immutable: boolean;
  protocol: {
    sourceId: string;
    destinationId: string | null;
    name: string;
    pinnedVersionId: string;
    pinnedVersionHash: string;
  };
  inputs: ProtocolRunSlot[];
  outputs: ProtocolRunSlot[];
  measurements: ProtocolRunMeasurement[];
  tables: ProtocolRunTable[];
  links: ProtocolRunLink[];
  startedAt: string | null;
  completedAt: string | null;
  amendments: ProtocolRunAmendment[];
  provenance: {
    immutableSource: true;
    provider: 'benchling';
    sourceObjectId: string;
    stableSourceId: string;
    sourceUrl: string;
    sourceSchemaId: string | null;
    sourceCreatedAt: string | null;
    sourceModifiedAt: string | null;
    capturedAt: string;
  };
};

export type ProtocolRunProjection = {
  converterId: 'benchling-protocol-run-v1';
  converterVersion: string;
  destinationObjectId: string;
  destinationPath: string;
  document: ProtocolRunDocument;
  text: string;
  warnings: string[];
};

export type ProtocolRunProjectionOptions = {
  destinationEntityId?: string;
  capturedAt: string;
  converterVersion: string;
};

export function buildProtocolRunProjection(
  sourceObject: SourceObject,
  options: ProtocolRunProjectionOptions
): ProtocolRunProjection {
  if (!isProtocolRunSourceType(sourceObject.sourceType)) {
    throw new Error(`Source type "${sourceObject.sourceType}" is not a protocol execution.`);
  }
  const content = requireRecord(sourceObject.content, 'Protocol run content must be an object.');
  const status = normalizeStatus(content.status);
  const protocol = normalizeProtocol(content.protocol);
  const inputs = normalizeSlots(content.inputs, 'inputs');
  const outputs = normalizeSlots(content.outputs, 'outputs');
  const measurements = normalizeMeasurements(content.measurements);
  const tables = normalizeTables(content.tables);
  const links = normalizeLinks(content.links);
  const startedAt = optionalTimestamp(content.startedAt, 'startedAt');
  const completedAt = optionalTimestamp(content.completedAt, 'completedAt');

  if (status === 'completed' && !completedAt) {
    throw new Error('A completed protocol run requires completedAt.');
  }
  if (status === 'in_progress' && completedAt) {
    throw new Error('An in-progress protocol run cannot have completedAt.');
  }
  if (startedAt && completedAt && Date.parse(completedAt) < Date.parse(startedAt)) {
    throw new Error('Protocol run completedAt cannot precede startedAt.');
  }

  const destinationObjectId =
    options.destinationEntityId ?? `protocol-run-${sha256(sourceObject.stableId).slice(0, 24)}`;
  const stem = safeFileStem(`${sourceObject.name}__${sha256(sourceObject.stableId).slice(0, 16)}`);
  const document: ProtocolRunDocument = {
    schema: PROTOCOL_RUN_DOCUMENT_SCHEMA,
    kind: 'protocol_run',
    id: destinationObjectId,
    title: requireText(sourceObject.name, 'Protocol run name'),
    status,
    immutable: status === 'completed',
    protocol,
    inputs,
    outputs,
    measurements,
    tables,
    links,
    startedAt,
    completedAt,
    amendments: [],
    provenance: {
      immutableSource: true,
      provider: 'benchling',
      sourceObjectId: requireText(sourceObject.id, 'Source object ID'),
      stableSourceId: requireText(sourceObject.stableId, 'Stable source ID'),
      sourceUrl: sanitizeHttpUrl(sourceObject.sourceUrl, 'Source URL'),
      sourceSchemaId: optionalText(sourceObject.schemaId),
      sourceCreatedAt: optionalTimestamp(sourceObject.createdAt, 'source createdAt'),
      sourceModifiedAt: optionalTimestamp(sourceObject.modifiedAt, 'source modifiedAt'),
      capturedAt: requiredTimestamp(options.capturedAt, 'capturedAt'),
    },
  };
  const warnings = tables.flatMap((table) =>
    table.cells.flatMap((row, rowIndex) =>
      row.flatMap((cell, columnIndex) =>
        cell.type === 'formula' && cell.formulaCompatibility === 'unsupported'
          ? [
              `Table ${table.name} cell ${columnLabel(columnIndex)}${rowIndex + 1} preserves an unsupported formula${cell.stale ? ' and is stale' : ''}.`,
            ]
          : []
      )
    )
  );

  return {
    converterId: 'benchling-protocol-run-v1',
    converterVersion: requireText(options.converterVersion, 'Converter version'),
    destinationObjectId,
    destinationPath: `Benchling Imports/Protocol Runs/${stem}/.forge/protocol-run.json`,
    document,
    text: `${stableJson(document)}\n`,
    warnings,
  };
}

function normalizeProtocol(value: unknown): ProtocolRunDocument['protocol'] {
  const protocol = requireRecord(value, 'Protocol run requires a pinned protocol.');
  const versionHash = requireText(
    protocol.versionHash ?? protocol.pinnedVersionHash,
    'Protocol version hash'
  );
  if (!SHA256.test(versionHash)) {
    throw new Error('Protocol version hash must be a sha256 digest.');
  }
  return {
    sourceId: requireText(protocol.sourceId, 'Protocol source ID'),
    destinationId: optionalText(protocol.destinationId),
    name: requireText(protocol.name, 'Protocol name'),
    pinnedVersionId: requireText(
      protocol.versionId ?? protocol.pinnedVersionId,
      'Pinned protocol version ID'
    ),
    pinnedVersionHash: versionHash,
  };
}

function normalizeSlots(value: unknown, label: string): ProtocolRunSlot[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error(`Protocol run ${label} must be an array.`);
  const keys = new Set<string>();
  return value.map((entry, index) => {
    const slot = requireRecord(entry, `${label} ${index + 1} must be an object.`);
    const key = requireText(slot.key, `${label} ${index + 1} key`);
    if (!SAFE_KEY.test(key)) throw new Error(`${label} ${index + 1} key is not portable.`);
    if (keys.has(key)) throw new Error(`Duplicate protocol run ${label} key: ${key}.`);
    keys.add(key);
    return {
      key,
      label: requireText(slot.label, `${label} ${index + 1} label`),
      value: normalizeValue(slot.value, `${label} ${index + 1} value`),
    };
  });
}

function normalizeMeasurements(value: unknown): ProtocolRunMeasurement[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('Protocol run measurements must be an array.');
  const slots = normalizeSlots(value, 'measurements');
  return slots.map((slot, index) => {
    const raw = requireRecord(value[index], `measurement ${index + 1} must be an object.`);
    return {
      ...slot,
      ...(raw.recordedAt === undefined
        ? {}
        : { recordedAt: requiredTimestamp(raw.recordedAt, `measurement ${index + 1} recordedAt`) }),
    };
  });
}

function normalizeValue(value: unknown, label: string): ProtocolRunValue {
  const input = requireRecord(value, `${label} must be a typed object.`);
  switch (input.type) {
    case 'text':
      return { type: 'text', value: requireTextValue(input.value, `${label} text`) };
    case 'number':
      return { type: 'number', value: requireFiniteNumber(input.value, `${label} number`) };
    case 'boolean':
      if (typeof input.value !== 'boolean')
        throw new Error(`${label} boolean must be true or false.`);
      return { type: 'boolean', value: input.value };
    case 'date':
      return { type: 'date', value: requiredTimestamp(input.value, `${label} date`) };
    case 'quantity': {
      const unitCompatibility = input.unitCompatibility;
      if (unitCompatibility !== 'recognized' && unitCompatibility !== 'unrecognized') {
        throw new Error(`${label} quantity requires unitCompatibility.`);
      }
      return {
        type: 'quantity',
        lexical: requireText(input.lexical, `${label} lexical quantity`),
        value:
          input.value === null
            ? null
            : requireFiniteNumber(input.value, `${label} normalized quantity`),
        unit: requireText(input.unit, `${label} quantity unit`),
        unitCompatibility,
      };
    }
    case 'record':
      return {
        type: 'record',
        sourceId: requireText(input.sourceId, `${label} record source ID`),
        destinationId: requireText(input.destinationId, `${label} record destination ID`),
        label: requireText(input.label, `${label} record label`),
      };
    case 'attachment': {
      const hash = requireText(input.hash, `${label} attachment hash`);
      if (!SHA256.test(hash)) throw new Error(`${label} attachment hash must be sha256.`);
      return {
        type: 'attachment',
        hash,
        fileName: safeLogicalFileName(input.fileName, `${label} attachment filename`),
        ...(input.mediaType === undefined
          ? {}
          : { mediaType: requireText(input.mediaType, `${label} attachment media type`) }),
      };
    }
    default:
      throw new Error(`${label} has unsupported type "${String(input.type)}".`);
  }
}

function normalizeTables(value: unknown): ProtocolRunTable[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('Protocol run tables must be an array.');
  const ids = new Set<string>();
  return value.map((entry, tableIndex) => {
    const table = requireRecord(entry, `Table ${tableIndex + 1} must be an object.`);
    const id = requireText(table.id, `Table ${tableIndex + 1} ID`);
    if (!SAFE_KEY.test(id)) throw new Error(`Table ${tableIndex + 1} ID is not portable.`);
    if (ids.has(id)) throw new Error(`Duplicate protocol run table ID: ${id}.`);
    ids.add(id);
    if (!Array.isArray(table.cells) || table.cells.length === 0) {
      throw new Error(`Table ${tableIndex + 1} requires at least one row.`);
    }
    const cells = table.cells.map((row, rowIndex) => {
      if (!Array.isArray(row) || row.length === 0) {
        throw new Error(`Table ${tableIndex + 1} row ${rowIndex + 1} must contain cells.`);
      }
      return row.map((cell, columnIndex) =>
        normalizeTableCell(cell, tableIndex, rowIndex, columnIndex)
      );
    });
    const cols = cells[0].length;
    if (cells.some((row) => row.length !== cols)) {
      throw new Error(`Table ${tableIndex + 1} must be rectangular.`);
    }
    return {
      id,
      name: requireText(table.name, `Table ${tableIndex + 1} name`),
      rows: cells.length,
      cols,
      cells,
    };
  });
}

function normalizeTableCell(
  value: unknown,
  tableIndex: number,
  rowIndex: number,
  columnIndex: number
): ProtocolRunTableCell {
  const label = `Table ${tableIndex + 1} cell ${columnLabel(columnIndex)}${rowIndex + 1}`;
  const cell = requireRecord(value, `${label} must be an object.`);
  if (cell.type !== 'text' && cell.type !== 'number' && cell.type !== 'formula') {
    throw new Error(`${label} has unsupported cell type.`);
  }
  const normalized: ProtocolRunTableCell = {
    type: cell.type,
    value: requireTextValue(cell.value, `${label} value`),
  };
  if (cell.type === 'number' && !Number.isFinite(Number(cell.value))) {
    throw new Error(`${label} number is invalid.`);
  }
  if (cell.type === 'formula') {
    if (!normalized.value.startsWith('=')) throw new Error(`${label} formula must begin with =.`);
    if (cell.formulaCompatibility !== 'supported' && cell.formulaCompatibility !== 'unsupported') {
      throw new Error(`${label} formula requires compatibility classification.`);
    }
    normalized.formulaCompatibility = cell.formulaCompatibility;
    if (cell.computed !== undefined) {
      if (typeof cell.computed !== 'string' && !Number.isFinite(cell.computed)) {
        throw new Error(`${label} computed value must be text or a finite number.`);
      }
      normalized.computed = cell.computed as string | number;
    }
    if (cell.stale !== undefined) {
      if (typeof cell.stale !== 'boolean') throw new Error(`${label} stale flag must be boolean.`);
      normalized.stale = cell.stale;
    }
    if (cell.formulaCompatibility === 'supported' && cell.stale === true) {
      throw new Error(`${label} supported formula cannot be marked stale.`);
    }
  } else if (
    cell.formulaCompatibility !== undefined ||
    cell.computed !== undefined ||
    cell.stale !== undefined
  ) {
    throw new Error(`${label} formula metadata is only valid on formula cells.`);
  }
  return normalized;
}

function normalizeLinks(value: unknown): ProtocolRunLink[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new Error('Protocol run links must be an array.');
  return value.map((entry, index) => {
    const link = requireRecord(entry, `Protocol run link ${index + 1} must be an object.`);
    const relation = requireText(link.relation, `Protocol run link ${index + 1} relation`);
    const label = optionalText(link.label);
    if (link.state === 'exact') {
      return {
        relation,
        state: 'exact',
        sourceTargetId: requireText(
          link.sourceTargetId,
          `Protocol run link ${index + 1} source ID`
        ),
        destinationTargetId: requireText(
          link.destinationTargetId,
          `Protocol run link ${index + 1} destination ID`
        ),
        ...(label ? { label } : {}),
      };
    }
    if (link.state === 'external') {
      return {
        relation,
        state: 'external',
        url: sanitizeHttpUrl(link.url, `Protocol run link ${index + 1} URL`),
        ...(label ? { label } : {}),
      };
    }
    if (link.state === 'source_broken') {
      return {
        relation,
        state: 'source_broken',
        ...(optionalText(link.sourceTargetId)
          ? { sourceTargetId: optionalText(link.sourceTargetId) as string }
          : {}),
        ...(label ? { label } : {}),
      };
    }
    throw new Error(
      `Protocol run link ${index + 1} must already be exact, external, or source-broken.`
    );
  });
}

function isProtocolRunSourceType(value: string): boolean {
  return ['protocol_execution', 'protocol_run', 'execution'].includes(
    value.trim().toLowerCase().replace(/[ -]+/g, '_')
  );
}

function normalizeStatus(value: unknown): ProtocolRunStatus {
  if (typeof value !== 'string') throw new Error('Protocol run status must be text.');
  const normalized = value.trim().toLowerCase().replace(/[ -]+/g, '_');
  if (['completed', 'complete'].includes(normalized)) return 'completed';
  if (['in_progress', 'running', 'active'].includes(normalized)) return 'in_progress';
  throw new Error(`Unsupported protocol run status "${value}".`);
}

function sanitizeHttpUrl(value: unknown, label: string): string {
  const text = requireText(value, label);
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    throw new Error(`${label} must be a valid URL.`);
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`${label} must use http or https.`);
  }
  url.search = '';
  url.hash = '';
  return url.toString();
}

function safeLogicalFileName(value: unknown, label: string): string {
  const fileName = requireText(value, label);
  if (
    fileName === '.' ||
    fileName === '..' ||
    fileName.includes('/') ||
    fileName.includes('\\') ||
    /[\0\r\n]/.test(fileName)
  ) {
    throw new Error(`${label} must be a logical filename without a path.`);
  }
  return fileName;
}

function safeFileStem(value: string): string {
  const normalized = value
    .normalize('NFKC')
    .replace(/[^A-Za-z0-9._-]+/g, '_')
    .replace(/^\.+/, '')
    .replace(/_+/g, '_')
    .slice(0, 120);
  return normalized || `protocol_run_${sha256(value).slice(0, 12)}`;
}

function columnLabel(index: number): string {
  let label = '';
  for (let value = index + 1; value > 0; value = Math.floor((value - 1) / 26)) {
    label = String.fromCharCode(65 + ((value - 1) % 26)) + label;
  }
  return label;
}

function requiredTimestamp(value: unknown, label: string): string {
  const text = requireText(value, label);
  const epoch = Date.parse(text);
  if (!Number.isFinite(epoch)) throw new Error(`${label} must be an ISO timestamp.`);
  return new Date(epoch).toISOString();
}

function optionalTimestamp(value: unknown, label: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  return requiredTimestamp(value, label);
}

function requireText(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`${label} must be non-empty text.`);
  }
  if (/[\0\r\n]/.test(value)) throw new Error(`${label} must be single-line text.`);
  return value.trim();
}

function requireTextValue(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.includes('\0')) {
    throw new Error(`${label} must be text.`);
  }
  return value;
}

function optionalText(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  return requireText(value, 'Optional text');
}

function requireFiniteNumber(value: unknown, label: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`${label} must be a finite number.`);
  }
  return value;
}

function requireRecord(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(message);
  return value as Record<string, unknown>;
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function stableJson(value: unknown): string {
  return JSON.stringify(sortJson(value), null, 2);
}

function sortJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortJson);
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        .sort(([left], [right]) => left.localeCompare(right))
        .map(([key, entry]) => [key, sortJson(entry)])
    );
  }
  return value;
}
