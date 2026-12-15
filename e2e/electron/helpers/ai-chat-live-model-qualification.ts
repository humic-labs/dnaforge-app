import { createHash } from 'node:crypto';
import { basename } from 'node:path';

import { expect, type Page } from '@playwright/test';
import { buildInlineTextDocument } from '../../../apps/desktop/src/features/ai/references/inline/document';
import {
  molecularDocumentReferenceSchema,
  molecularDocumentReferenceLocator,
  molecularDocumentCatalogId,
  molecularDocumentReferenceRecord,
  type MolecularDocumentReference,
} from '../../../apps/desktop/src/shared/molecular-document-reference';

import { canonicalToolCalls, type ProviderTraceEvent } from './agent-trace-oracle';
import {
  observeProductionDomActivation,
  type ProductionDomActivationObservation,
  type ProductionDomActivationTarget,
} from './ai-chat-production-dom-activation';

export interface QualificationReferenceRow {
  id: string;
  entity_type: string;
  display_label: string;
  locator: string;
  deep_link_params: string | null;
  data: string | null;
  status: string;

  contract_locator?: string;
  molecularSnapshot?: { scene: string; coordinateSha256: string };
}

export interface QualificationMessageReferenceRow extends QualificationReferenceRow {
  message_id: string;
  message_role: string;
  message_created_at: number;
  position: number;
}

export interface QualificationToolCall {
  name: string;
  status: 'started' | 'completed' | 'failed' | 'denied';
  messageId?: string;
  callId?: string;
  input?: QualificationToolAuditValue;
  output?: QualificationToolAuditValue;
  referenceIds?: string[];
  parseError?: 'invalid-tool-message-json';
}

export interface QualificationToolAuditValue {
  json: string;

  sha256: string;
  truncated: boolean;
}

export interface QualificationDirectToolMessageRow {
  message_id: string;
  tool_name: string;
  tool_call_id: string | null;
  content: string;
  reference_ids: string | null;
}

export interface QualificationProjection {
  databaseReferenceKeys: string[];
  messageReferenceKeys: string[];
  renderedReferenceKeys: string[];
  activatedReferenceKeys: string[];
  toolCalls: QualificationToolCall[];
  visibleErrorCount: number;
  materializedReferences?: Array<{ referenceId: string; referenceKey: string }>;
  discoveryFiles?: {
    before: {
      capturedAt: string;
      files: Array<{ referenceKey: string; byteLength: number; sha256: string }>;
    };
    after?: {
      capturedAt: string;
      files: Array<{ referenceKey: string; byteLength: number; sha256: string }>;
    };
  };
  answerInlineReferences?: Array<{
    start: number;
    end: number;
    label: string;
    sourceSha256: string;
    referenceId: string;
    referenceKey: string;
  }>;
}

export interface QualificationProjectionCollection {
  projection: QualificationProjection;
  errorCodes: string[];
  diagnostics: string[];
}

export interface QualificationRoot {
  id: string;

  name: string;

  path: string;
}

interface ParsedGitLocator {
  rootName: string;
  relativePath: string;
}

interface ParsedEntityLocator {
  entityType: string;
  entityId: string;
}

interface ActivationTab {
  id?: string;
  type: string;
  entityId: string;

  isActive?: boolean;

  surfaceReady?: boolean;
  viewState?: Record<string, unknown>;
  pendingViewState?: Record<string, unknown>;

  sequenceSelection?: Record<string, unknown> | null;
  sequenceSelectedAnnotation?: Record<string, unknown> | null;

  structureHighlightGroups?: unknown;
  molecularDocumentReference?: unknown;
  molecularView?: {
    scene?: string;
    coordinateSha256?: string;
    renderedCoordinateSha256?: string;
  };
}

interface QualificationActivationCollection {
  keys: string[];
  diagnostics: string[];
}

export type QualificationActivationObserver = 'test-bridge' | 'production-dom';

const ENTITY_TAB_TYPES: Readonly<Record<string, string>> = Object.freeze({
  sequence: 'sequence',
  sequence_region: 'sequence',
  annotation: 'sequence',
  primer: 'sequence',
  structure: 'structure',
  'molecular-document': 'structure',
  assembly: 'design',
  protein: 'protein',
});

const TOOL_AUDIT_JSON_LIMIT = 12_000;
const TOOL_AUDIT_JSON_PREFIX_LIMIT = 5_000;
const SENSITIVE_AUDIT_KEY = /(?:api[_-]?key|authorization|password|secret|token)/iu;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function redactQualificationAuditValue(value: unknown, depth = 0): unknown {
  if (depth > 12) return '[DEPTH_LIMIT]';
  if (typeof value === 'string') {
    return value
      .replace(/\b(?:sk|AIza|xai)-[A-Za-z0-9._-]{8,}\b/gu, '[REDACTED]')
      .replace(/\b(Bearer\s+)[A-Za-z0-9._~+/-]+=*\b/giu, '$1[REDACTED]')
      .replace(/([?&](?:api_?key|key|token)=)[^&\s]+/giu, '$1[REDACTED]');
  }
  if (Array.isArray(value)) {
    return value.map((entry) => redactQualificationAuditValue(entry, depth + 1));
  }
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [
      key,
      SENSITIVE_AUDIT_KEY.test(key)
        ? '[REDACTED]'
        : redactQualificationAuditValue(entry, depth + 1),
    ])
  );
}

function qualificationToolAuditValue(value: unknown): QualificationToolAuditValue {
  const rawJson = JSON.stringify(value) ?? 'null';
  const redactedJson = JSON.stringify(redactQualificationAuditValue(value)) ?? 'null';
  const truncated = redactedJson.length > TOOL_AUDIT_JSON_LIMIT;
  const auditJson = truncated
    ? JSON.stringify({
        previewJsonPrefix: redactedJson.slice(0, TOOL_AUDIT_JSON_PREFIX_LIMIT),
        originalCharacterCount: redactedJson.length,
      })
    : redactedJson;
  return {
    json: auditJson,
    sha256: createHash('sha256').update(rawJson).digest('hex'),
    truncated,
  };
}

function failedToolStatus(output: unknown): 'failed' | 'denied' {
  const message = isRecord(output) && typeof output.error === 'string' ? output.error : '';
  return /\bdenied\b|not authorized|permission/iu.test(message) ? 'denied' : 'failed';
}

export function qualificationDirectToolCalls(
  rows: readonly QualificationDirectToolMessageRow[]
): QualificationToolCall[] {
  return rows.map((row) => {
    const base: QualificationToolCall = {
      name: row.tool_name,
      status: 'started',
      messageId: row.message_id,
      ...(row.tool_call_id ? { callId: row.tool_call_id } : {}),
      referenceIds: row.reference_ids ? row.reference_ids.split(',').filter(Boolean) : [],
    };
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.content);
    } catch {
      return { ...base, parseError: 'invalid-tool-message-json' };
    }
    if (!isRecord(parsed)) return { ...base, parseError: 'invalid-tool-message-json' };
    const hasInput = Object.hasOwn(parsed, 'input');
    const hasOutput = Object.hasOwn(parsed, 'output');
    const hasLogicalError =
      isRecord(parsed.output) &&
      typeof parsed.output.error === 'string' &&
      parsed.output.error.trim().length > 0;
    return {
      ...base,
      status:
        parsed.isError === true || hasLogicalError ? failedToolStatus(parsed.output) : 'completed',
      ...(hasInput ? { input: qualificationToolAuditValue(parsed.input) } : {}),
      ...(hasOutput ? { output: qualificationToolAuditValue(parsed.output) } : {}),
    };
  });
}

function auditedToolError(call: QualificationToolCall): string {
  if (!call.output || call.output.truncated) return '';
  try {
    const parsed: unknown = JSON.parse(call.output.json);
    return isRecord(parsed) && typeof parsed.error === 'string' ? parsed.error : '';
  } catch {
    return '';
  }
}

function rejectedInputWithoutMutation(call: QualificationToolCall): boolean {
  if (!call.output || call.output.truncated) return false;
  const output = parseJsonObject(call.output.json);
  const candidates = [output, output?.structuredContent];
  if (Array.isArray(output?.content))
    for (const block of output.content)
      if (isRecord(block) && block.type === 'text' && typeof block.text === 'string')
        candidates.push(parseJsonObject(block.text));
  return candidates.some((candidate) => {
    if (!isRecord(candidate) || candidate.ok !== false || !isRecord(candidate.error)) return false;
    return (
      candidate.error.code === 'INVALID_TOOL_INPUT' &&
      isRecord(candidate.error.details) &&
      candidate.error.details.stateChanged === false
    );
  });
}

export function qualificationToolFailureClass(
  calls: readonly QualificationToolCall[]
): 'model' | 'product' | null {
  let modelFailure = false;
  for (const call of calls) {
    if (call.status === 'completed') continue;
    if (
      provenAnalysisCommandFailure(call) ||
      (call.status === 'failed' &&
        (rejectedInputWithoutMutation(call) ||
          /Invalid input for tool [A-Za-z0-9_.-]+: Type validation failed/iu.test(
            auditedToolError(call)
          )))
    ) {
      modelFailure = true;
      continue;
    }
    return 'product';
  }
  return modelFailure ? 'model' : null;
}

export function provenAnalysisCommandFailure(call: QualificationToolCall): boolean {
  if (
    call.status !== 'failed' ||
    !call.name.startsWith('command:') ||
    !call.output ||
    call.output.truncated
  )
    return false;
  try {
    const output = JSON.parse(call.output.json);
    return (
      Number.isInteger(output?.exitCode) &&
      output.exitCode !== 0 &&
      typeof output.stdout === 'string' &&
      /Traceback \(most recent call last\):[\s\S]*\n(?:ValueError|TypeError|NameError|KeyError|SyntaxError):/u.test(
        output.stdout
      )
    );
  } catch {
    return false;
  }
}

function expectedTabType(row: QualificationReferenceRow): string | null {
  if (row.entity_type === 'notebook') {
    return parseQualificationGitLocator(row.locator) ? 'text' : 'page';
  }
  if (row.entity_type === 'alignment') {
    return parseQualificationGitLocator(row.locator) ? 'text' : null;
  }
  return ENTITY_TAB_TYPES[row.entity_type] ?? null;
}

function parseJsonObject(value: string | null): Record<string, unknown> | null {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function stripOptionalGitRevision(value: string): string {
  return value.replace(/@[a-f0-9]{7,64}$/iu, '');
}

export function parseQualificationGitLocator(locator: string): ParsedGitLocator | null {
  const match = /^git:\/\/([^/]+)\/(.+)$/u.exec(locator);
  if (!match) return null;
  return {
    rootName: match[1],
    relativePath: stripOptionalGitRevision(match[2]),
  };
}

export function parseQualificationEntityLocator(locator: string): ParsedEntityLocator | null {
  const match = /^entity:\/\/([^/]+)\/(.+)$/u.exec(locator);
  if (!match) return null;
  return { entityType: match[1], entityId: match[2] };
}

function contractPath(locator: string, roots: readonly QualificationRoot[]): string {
  const parsed = parseQualificationGitLocator(locator);
  if (!parsed) throw new Error(`reference locator is not a git locator: ${locator}`);
  const root = roots.find((candidate) => candidate.name === parsed.rootName);
  if (!root) throw new Error(`reference locator names an unknown root: ${parsed.rootName}`);
  return `${root.id}/${parsed.relativePath}`;
}

function entityLocatorId(row: QualificationReferenceRow): string {
  const parsed = parseQualificationEntityLocator(row.locator);
  if (parsed) {
    if (parsed.entityType !== row.entity_type) {
      throw new Error(
        `entity locator type ${parsed.entityType} disagrees with row type ${row.entity_type}`
      );
    }
    return parsed.entityId;
  }
  if (!row.locator.trim()) throw new Error(`reference ${row.id} has an empty locator`);
  return row.locator;
}

function requiredInteger(value: unknown, field: string, row: QualificationReferenceRow): number {
  if (!Number.isInteger(value)) {
    throw new Error(`reference ${row.id} has no integer ${field}`);
  }
  return value as number;
}

function requiredString(value: unknown, field: string, row: QualificationReferenceRow): string {
  if (typeof value !== 'string' || value.length === 0) {
    throw new Error(`reference ${row.id} has no ${field}`);
  }
  return value;
}

function structureResidueKey(row: QualificationReferenceRow): string {
  const data = parseJsonObject(row.data);
  const measured =
    data?.measured !== null && typeof data?.measured === 'object' && !Array.isArray(data.measured)
      ? (data.measured as Record<string, unknown>)
      : null;
  const residues = measured?.residues;
  if (!Array.isArray(residues) || residues.length === 0) {
    throw new Error(`structure reference ${row.id} has no identity-complete residues`);
  }
  return residues
    .map((residue, index) => {
      if (residue === null || typeof residue !== 'object' || Array.isArray(residue)) {
        throw new Error(`structure reference ${row.id} residue ${index} is invalid`);
      }
      const item = residue as Record<string, unknown>;
      const chain = requiredString(item.chain, `residues[${index}].chain`, row);
      const authSeqId = requiredInteger(item.authSeqId, `residues[${index}].authSeqId`, row);
      const labelCompId = requiredString(item.labelCompId, `residues[${index}].labelCompId`, row);
      return `${chain}:${authSeqId}:${labelCompId}`;
    })
    .join(',');
}

function molecularViewKey(row: QualificationReferenceRow): string | null {
  const data = parseJsonObject(row.data);
  if (data?.kind !== 'molecular-view') return null;
  const coordinates = data.coordinates as { text?: unknown; sha256?: unknown } | undefined;
  if (
    data.version !== 1 ||
    typeof data.scene !== 'string' ||
    !data.scene ||
    typeof coordinates?.text !== 'string' ||
    createHash('sha256').update(coordinates.text).digest('hex') !== coordinates.sha256
  )
    throw new Error(`molecular view ${row.id} has invalid pinned scene or coordinates`);
  return `structure|molecular-view:${createHash('sha256').update(data.scene).digest('hex')}:${coordinates.sha256}`;
}

function isCoordinateFileReference(row: QualificationReferenceRow): boolean {
  const data = parseJsonObject(row.data);
  const deepLink = parseJsonObject(row.deep_link_params);
  return (
    row.entity_type === 'structure' &&
    parseQualificationGitLocator(row.locator) !== null &&
    (!row.data || data !== null) &&
    (!data || !Object.hasOwn(data, 'measured')) &&
    (!row.deep_link_params || (deepLink !== null && Object.keys(deepLink).length === 0))
  );
}

export function qualificationReferenceKey(
  row: QualificationReferenceRow,
  roots: readonly QualificationRoot[]
): string {
  if (row.status !== 'created') {
    throw new Error(`reference ${row.id} is not created (status=${row.status})`);
  }
  switch (row.entity_type) {
    case 'molecular-document': {
      const reference = molecularDocumentReferenceSchema.parse(parseJsonObject(row.data));
      if (molecularDocumentReferenceLocator(reference) !== row.locator)
        throw new Error('The saved molecular document reference disagrees with its locator.');
      return `molecular-document|${reference.projectId}|${reference.documentId}|${reference.revisionId}|${reference.revisionSha256}`;
    }
    case 'file':
    case 'folder':
      return `${row.entity_type}|${contractPath(row.locator, roots)}`;
    case 'sequence':
    case 'notebook':
    case 'alignment':
      return `${row.entity_type}|${contractPath(row.contract_locator ?? row.locator, roots)}`;
    case 'sequence_region': {
      const deepLink = parseJsonObject(row.deep_link_params);
      const start = requiredInteger(deepLink?.start, 'deep_link_params.start', row);
      const end = requiredInteger(deepLink?.end, 'deep_link_params.end', row);
      return `sequence_region|${contractPath(row.contract_locator ?? row.locator, roots)}|${start}..${end}`;
    }
    case 'annotation': {
      const deepLink = parseJsonObject(row.deep_link_params);
      const name = requiredString(deepLink?.featureName, 'deep_link_params.featureName', row);
      return `annotation|${contractPath(row.contract_locator ?? row.locator, roots)}|${name}`;
    }
    case 'primer':
      return `primer|${row.display_label}`;
    case 'structure':
      return (
        molecularViewKey(row) ??
        (isCoordinateFileReference(row)
          ? `structure|${contractPath(row.locator, roots)}`
          : `structure|${entityLocatorId(row)}|${structureResidueKey(row)}`)
      );
    case 'assembly':
    case 'protein':
      return `${row.entity_type}|${entityLocatorId(row)}`;
    default:
      throw new Error(`reference ${row.id} has unsupported entity type ${row.entity_type}`);
  }
}

export function qualificationReferenceKeys(
  rows: readonly QualificationReferenceRow[],
  roots: readonly QualificationRoot[]
): string[] {
  return rows.map((row) => qualificationReferenceKey(row, roots));
}

export function qualificationMaterializedReferenceProjection(
  rows: readonly QualificationReferenceRow[],
  roots: readonly QualificationRoot[]
) {
  const references: Array<{ referenceId: string; referenceKey: string }> = [];
  const diagnostics: string[] = [];
  for (const row of rows) {
    try {
      references.push({ referenceId: row.id, referenceKey: qualificationReferenceKey(row, roots) });
    } catch (error) {
      diagnostics.push(`materialized-reference-identity-failed: ${diagnosticMessage(error)}`);
    }
  }
  return { references, diagnostics };
}

function molecularDocumentBackingMatches(
  row: QualificationReferenceRow,
  target: MolecularDocumentReference
): boolean {
  if (row.entity_type !== 'molecular-document' || row.status !== 'created') return false;
  const parsed = molecularDocumentReferenceSchema.safeParse(parseJsonObject(row.data));
  if (!parsed.success) return false;
  const stored = parsed.data;
  if (molecularDocumentReferenceLocator(stored) !== row.locator) return false;
  return (
    row.locator === molecularDocumentReferenceLocator(target) ||
    (!stored.viewId &&
      !stored.groupId &&
      stored.projectId === target.projectId &&
      stored.documentId === target.documentId &&
      stored.revisionId === target.revisionId &&
      stored.revisionSha256 === target.revisionSha256)
  );
}

export function qualificationAnswerInlineReferences(
  answer: string,
  rows: readonly QualificationReferenceRow[],
  rendered: readonly QualificationReferenceRow[],
  roots: readonly QualificationRoot[]
): NonNullable<QualificationProjection['answerInlineReferences']> {
  return buildInlineTextDocument(answer, { streaming: false }).parts.flatMap((part) => {
    const declaration = part.declaration;
    const row = rows.find((candidate) => {
      if (declaration.kind === 'molecular-document') {
        return (
          molecularDocumentBackingMatches(candidate, declaration.document) &&
          rendered.some(
            (item) =>
              item.entity_type === 'molecular-document' &&
              item.locator === molecularDocumentReferenceLocator(declaration.document) &&
              molecularDocumentBackingMatches(item, declaration.document)
          )
        );
      }
      if (!rendered.some((item) => item.id === candidate.id)) return false;
      if (declaration.kind === 'existing-reference')
        return candidate.id === declaration.referenceId;
      const path = parseQualificationGitLocator(candidate.contract_locator ?? candidate.locator);
      return (
        path !== null &&
        path.rootName === declaration.root &&
        path.relativePath === declaration.segments.join('/') &&
        candidate.entity_type ===
          (declaration.kind === 'workspace-path' ? 'file' : declaration.entityType)
      );
    });
    if (!row) return [];
    const { start, end } = part.sourceRange;
    return [
      {
        start,
        end,
        label: part.label,
        sourceSha256: createHash('sha256').update(answer.slice(start, end)).digest('hex'),
        referenceId: row.id,
        referenceKey: qualificationReferenceKey(row, roots),
      },
    ];
  });
}

function expectedAbsoluteEntityId(
  row: QualificationReferenceRow,
  roots: readonly QualificationRoot[]
): string {
  const git = parseQualificationGitLocator(row.locator);
  if (!git) return entityLocatorId(row);
  const root = roots.find((candidate) => candidate.name === git.rootName);
  if (!root) throw new Error(`reference locator names an unknown root: ${git.rootName}`);
  const separator = root.path.endsWith('/') ? '' : '/';
  return `${root.path}${separator}${git.relativePath}`;
}

function expectedAbsoluteFilePath(
  row: QualificationReferenceRow,
  roots: readonly QualificationRoot[]
): string {
  const git = parseQualificationGitLocator(row.contract_locator ?? row.locator);
  if (!git) return entityLocatorId(row);
  const root = roots.find((candidate) => candidate.name === git.rootName);
  if (!root) throw new Error(`reference locator names an unknown root: ${git.rootName}`);
  const separator = root.path.endsWith('/') ? '' : '/';
  return `${root.path}${separator}${git.relativePath}`;
}

function exactHighlightRange(
  selection: Record<string, unknown> | null | undefined,
  start: number,
  end: number
): boolean {
  return selection?.kind === 'range' && selection.start === start - 1 && selection.end === end - 1;
}

function structureHighlightResidues(viewState: Record<string, unknown>): string[] | null {
  const groups = viewState.highlightGroups;
  if (!Array.isArray(groups) || groups.length === 0) return null;
  const residues: string[] = [];
  for (const group of groups) {
    if (group === null || typeof group !== 'object' || Array.isArray(group)) return null;
    const selections = (group as Record<string, unknown>).selections;
    if (!Array.isArray(selections)) return null;
    for (const selection of selections) {
      if (selection === null || typeof selection !== 'object' || Array.isArray(selection)) {
        return null;
      }
      const item = selection as Record<string, unknown>;
      const chain =
        typeof item.authAsymId === 'string'
          ? item.authAsymId
          : typeof item.chain === 'string'
            ? item.chain
            : null;
      if (!chain || !Array.isArray(item.ranges)) return null;
      for (const range of item.ranges) {
        if (
          !Array.isArray(range) ||
          range.length !== 2 ||
          !Number.isInteger(range[0]) ||
          !Number.isInteger(range[1]) ||
          range[0] !== range[1]
        ) {
          return null;
        }
        residues.push(`${chain}:${String(range[0])}`);
      }
    }
  }
  return residues;
}

function expectedStructureHighlightResidues(row: QualificationReferenceRow): string[] {
  const data = parseJsonObject(row.data);
  const measured =
    data?.measured !== null && typeof data?.measured === 'object' && !Array.isArray(data.measured)
      ? (data.measured as Record<string, unknown>)
      : null;
  if (!Array.isArray(measured?.residues)) return [];
  return measured.residues.map((residue, index) => {
    if (residue === null || typeof residue !== 'object' || Array.isArray(residue)) {
      throw new Error(`structure reference ${row.id} residue ${index} is invalid`);
    }
    const item = residue as Record<string, unknown>;
    const chain = requiredString(item.chain, `residues[${index}].chain`, row);
    const authSeqId = requiredInteger(item.authSeqId, `residues[${index}].authSeqId`, row);
    return `${chain}:${authSeqId}`;
  });
}

function exactStringArrayEqual(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length && left.every((value, index) => value === right[index]);
}

export function qualificationActivationMatchesReference(
  row: QualificationReferenceRow,
  tab: ActivationTab,
  roots: readonly QualificationRoot[]
): boolean {
  const tabType = expectedTabType(row);
  if (!tabType) return false;

  if (tab.isActive !== true) return false;
  if (tab.surfaceReady !== true) return false;
  if (tab.type !== tabType) return false;
  if (row.entity_type === 'molecular-document') {
    const reference = molecularDocumentReferenceSchema.parse(parseJsonObject(row.data));
    const actual = molecularDocumentReferenceSchema.safeParse(tab.molecularDocumentReference);
    const entityId = `molecular-document:${molecularDocumentCatalogId(reference)}`;
    return Boolean(
      actual.success &&
      [entityId, `${entityId}@${reference.revisionId}`].includes(tab.entityId) &&
      molecularDocumentReferenceLocator(actual.data) === row.locator &&
      row.molecularSnapshot &&
      tab.molecularView?.scene === row.molecularSnapshot.scene &&
      tab.molecularView.renderedCoordinateSha256 === row.molecularSnapshot.coordinateSha256
    );
  }
  if (tab.entityId !== expectedAbsoluteEntityId(row, roots)) return false;
  const deepLink = parseJsonObject(row.deep_link_params);
  if (row.entity_type === 'sequence_region') {
    return exactHighlightRange(
      tab.sequenceSelection,
      requiredInteger(deepLink?.start, 'deep_link_params.start', row),
      requiredInteger(deepLink?.end, 'deep_link_params.end', row)
    );
  }
  if (row.entity_type === 'annotation') {
    const feature = tab.sequenceSelectedAnnotation;
    const expectedStart = Number.isInteger(deepLink?.start)
      ? deepLink?.start
      : deepLink?.featureStart;
    const expectedEnd = Number.isInteger(deepLink?.end) ? deepLink?.end : deepLink?.featureEnd;
    return (
      feature !== null &&
      typeof feature === 'object' &&
      !Array.isArray(feature) &&
      feature.name === deepLink?.featureName &&
      (!Number.isInteger(expectedStart) || feature.start === expectedStart) &&
      (!Number.isInteger(expectedEnd) || feature.end === expectedEnd)
    );
  }
  if (row.entity_type === 'primer') {
    return exactHighlightRange(
      tab.sequenceSelection,
      requiredInteger(deepLink?.bindingStart, 'deep_link_params.bindingStart', row),
      requiredInteger(deepLink?.bindingEnd, 'deep_link_params.bindingEnd', row)
    );
  }
  if (row.entity_type === 'structure') {
    if (molecularViewKey(row)) {
      const data = parseJsonObject(row.data)!;
      const coordinates = data.coordinates as { sha256: string };
      return (
        tab.molecularView?.scene === data.scene &&
        tab.molecularView.coordinateSha256 === coordinates.sha256
      );
    }

    if (isCoordinateFileReference(row)) return true;
    const actual = structureHighlightResidues({ highlightGroups: tab.structureHighlightGroups });
    const expected = expectedStructureHighlightResidues(row);
    return actual !== null && exactStringArrayEqual(actual, expected);
  }
  return true;
}

async function rowsForReferenceIds(
  page: Page,
  referenceIds: readonly string[]
): Promise<QualificationReferenceRow[]> {
  if (referenceIds.length === 0) return [];
  const rows = await page.evaluate(
    async (ids) => {
      const sqlite = (
        window as unknown as {
          electronAPI: {
            db: {
              select: (sql: string, params: unknown[]) => Promise<QualificationReferenceRow[]>;
            };
          };
        }
      ).electronAPI.db;
      const placeholders = ids.map(() => '?').join(',');
      return sqlite.select(
        `SELECT id, entity_type, display_label, locator, deep_link_params, data, status
         FROM entity_references
        WHERE id IN (${placeholders})`,
        [...ids]
      );
    },
    [...referenceIds]
  );
  const byId = new Map(rows.map((row) => [row.id, row]));
  return referenceIds.map((id) => {
    const row = byId.get(id);
    if (!row) throw new Error(`rendered reference ${id} has no durable entity row`);
    return row;
  });
}

export async function collectDatabaseReferenceRows(
  page: Page,
  referenceIds: readonly string[]
): Promise<QualificationReferenceRow[]> {
  return rowsForReferenceIds(page, referenceIds);
}

export async function collectMessageReferenceRows(
  page: Page,
  conversationId: string
): Promise<QualificationMessageReferenceRow[]> {
  return page.evaluate(async (id) => {
    const sqlite = (
      window as unknown as {
        electronAPI: {
          db: {
            select: (sql: string, params: unknown[]) => Promise<QualificationMessageReferenceRow[]>;
          };
        };
      }
    ).electronAPI.db;
    return sqlite.select(
      `SELECT er.id,
              er.entity_type,
              er.display_label,
              er.locator,
              er.deep_link_params,
              er.data,
              er.status,
              m.id AS message_id,
              m.role AS message_role,
              m.created_at AS message_created_at,
              mr.position
         FROM messages m
         JOIN message_references mr ON mr.message_id = m.id
         JOIN entity_references er ON er.id = mr.reference_id
        WHERE m.conversation_id = ?
          AND m.role IN ('assistant', 'tool')
        ORDER BY m.created_at ASC, mr.position ASC`,
      [id]
    );
  }, conversationId);
}

async function collectDatabaseReferenceRowsForConversation(
  page: Page,
  conversationId: string
): Promise<QualificationReferenceRow[]> {
  return page.evaluate(async (id) => {
    const sqlite = (
      window as unknown as {
        electronAPI: {
          db: {
            select: (sql: string, params: unknown[]) => Promise<QualificationReferenceRow[]>;
          };
        };
      }
    ).electronAPI.db;
    return sqlite.select(
      `SELECT er.id,
              er.entity_type,
              er.display_label,
              er.locator,
              er.deep_link_params,
              er.data,
              er.status
         FROM messages m
         JOIN message_references mr ON mr.message_id = m.id
         JOIN entity_references er ON er.id = mr.reference_id
        WHERE m.conversation_id = ?
          AND m.role IN ('assistant', 'tool')
        ORDER BY m.created_at ASC, mr.position ASC`,
      [id]
    );
  }, conversationId);
}

export async function activateQualificationConversation(page: Page, conversationId: string) {
  const tabId = await page.evaluate((id) => {
    const canvas = (
      window as unknown as {
        __test: {
          getCanvasStore(): {
            panels: Record<string, { tabs: Array<{ id: string; type: string; entityId: string }> }>;
          };
        };
      }
    ).__test.getCanvasStore();
    return Object.values(canvas.panels)
      .flatMap((panel) => panel.tabs)
      .find((tab) => tab.type === 'chat' && tab.entityId === id)?.id;
  }, conversationId);
  if (!tabId) throw new Error('The original qualification conversation tab is missing.');

  await page.getByTestId(`tab-${tabId}`).click();
}

function qualificationReferenceScope(conversationId?: string, answerOnly = false): string {
  const conversation = conversationId
    ? `[data-testid="full-chat-view"][data-conversation-id=${JSON.stringify(conversationId)}] `
    : '';
  return conversation + (answerOnly ? '[data-testid="assistant-message"] ' : '');
}

export async function collectRenderedReferenceRows(
  page: Page,
  answerOnly = false,
  conversationId?: string
): Promise<QualificationReferenceRow[]> {
  const scope = qualificationReferenceScope(conversationId, answerOnly);
  const objects = await page
    .locator(
      `${scope}[data-testid^="ref-chip-"], ${scope}[data-testid^="ref-object-"] > [data-testid^="molecular-view-"]`
    )
    .evaluateAll((elements) =>
      elements.flatMap((element) => {
        if (element.closest('[data-testid="user-message"]')) return [];
        const testId = element.getAttribute('data-testid') ?? '';
        if (testId.startsWith('ref-chip-loading-') || testId.startsWith('ref-chip-unavailable-')) {
          return [];
        }
        const owner = element.closest('[data-molecular-document-reference]');
        return [
          {
            id: testId.replace(/^(?:ref-chip-|molecular-view-)/u, ''),
            document: owner?.getAttribute('data-molecular-document-reference') ?? null,
            locator: owner?.getAttribute('data-molecular-document-locator') ?? null,
            label:
              element.querySelector('[data-testid^="ref-label-"]')?.textContent ??
              element.textContent ??
              '',
          },
        ];
      })
    );
  const legacy = await rowsForReferenceIds(
    page,
    objects.filter((object) => object.document === null).map((object) => object.id)
  );
  let legacyIndex = 0;
  return objects.map((object) => {
    if (object.document === null) return legacy[legacyIndex++];
    const target = molecularDocumentReferenceSchema.parse(JSON.parse(object.document));
    if (molecularDocumentReferenceLocator(target) !== object.locator)
      throw new Error('The rendered native document reference disagrees with its locator.');
    return molecularDocumentReferenceRecord(target, object.label, object.id);
  });
}

async function collectDirectToolCalls(
  page: Page,
  conversationId: string
): Promise<QualificationToolCall[]> {
  const rows = await page.evaluate(async (id) => {
    const sqlite = (
      window as unknown as {
        electronAPI: {
          db: {
            select: (
              sql: string,
              params: unknown[]
            ) => Promise<QualificationDirectToolMessageRow[]>;
          };
        };
      }
    ).electronAPI.db;
    return sqlite.select(
      `SELECT m.id AS message_id,
              m.tool_name,
              m.tool_call_id,
              m.content,
              GROUP_CONCAT(mr.reference_id, ',') AS reference_ids
         FROM messages m
         LEFT JOIN message_references mr ON mr.message_id = m.id
        WHERE m.conversation_id = ? AND m.role = 'tool' AND m.tool_name IS NOT NULL
        GROUP BY m.id, m.tool_name, m.tool_call_id, m.content, m.created_at
        ORDER BY m.created_at ASC`,
      [id]
    );
  }, conversationId);
  return qualificationDirectToolCalls(rows);
}

async function collectCliToolCalls(
  page: Page,
  conversationId: string
): Promise<QualificationToolCall[]> {
  const contents = await page.evaluate(async (id) => {
    const sqlite = (
      window as unknown as {
        electronAPI: {
          db: {
            select: (sql: string, params: unknown[]) => Promise<Array<{ content: string }>>;
          };
        };
      }
    ).electronAPI.db;
    return sqlite.select(
      `SELECT content
         FROM messages
        WHERE conversation_id = ? AND role = 'activity'
        ORDER BY created_at ASC`,
      [id]
    );
  }, conversationId);
  const events = contents.flatMap(({ content }): ProviderTraceEvent[] => {
    try {
      const parsed = JSON.parse(content) as { type?: string; version?: number; event?: unknown };
      return parsed.type === 'agent.activity' && parsed.version === 1 && parsed.event
        ? [parsed.event as ProviderTraceEvent]
        : [];
    } catch {
      return [];
    }
  });
  return qualificationCliToolCalls(events);
}

export function qualificationCliToolCalls(
  events: readonly ProviderTraceEvent[]
): QualificationToolCall[] {
  const outputs = new Map<string, unknown>();
  for (const event of events) {
    if (event.transport === 'grok-acp') {
      for (const call of event.toolCalls ?? []) {
        if (call.output !== undefined) outputs.set(call.id, call.output);
      }
    }
    if (!isRecord(event.raw)) continue;
    const item = event.raw.item;
    if (isRecord(item) && typeof item.id === 'string') {
      if (item.result !== undefined && item.result !== null) outputs.set(item.id, item.result);
      else if (item.error !== undefined && item.error !== null)
        outputs.set(item.id, { error: item.error });
      else if (
        item.type === 'command_execution' &&
        Number.isInteger(item.exitCode) &&
        typeof item.aggregatedOutput === 'string'
      )
        outputs.set(item.id, { exitCode: item.exitCode, stdout: item.aggregatedOutput });
    }
    const message = event.raw.message;
    if (!isRecord(message) || !Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (isRecord(block) && block.type === 'tool_result' && typeof block.tool_use_id === 'string')
        outputs.set(block.tool_use_id, block.content);
    }
  }
  return canonicalToolCalls([...events]).map((call) => ({
    name: call.kind === 'command' ? `command:${call.name}` : call.name,
    status:
      call.status === 'completed' || call.status === 'failed'
        ? call.status
        : call.status === 'started'
          ? 'started'
          : 'started',
    ...(Object.keys(call.args).length > 0 ? { input: qualificationToolAuditValue(call.args) } : {}),
    ...(call.providerItemId ? { callId: call.providerItemId } : {}),
    ...(call.providerItemId && outputs.has(call.providerItemId)
      ? { output: qualificationToolAuditValue(outputs.get(call.providerItemId)) }
      : {}),
  }));
}

async function collectRevealedFileReference(
  page: Page,
  row: QualificationReferenceRow,
  roots: readonly QualificationRoot[]
): Promise<QualificationActivationCollection> {
  const expectedPath = expectedAbsoluteFilePath(row, roots);
  let observation: Array<{ path: string | null; visible: boolean }> = [];
  let evaluationFailure: unknown;
  try {
    await expect
      .poll(
        async () => {
          try {
            observation = await page.evaluate(() =>
              Array.from(
                document.querySelectorAll<HTMLElement>(
                  '[role="treeitem"][aria-selected="true"][data-entry-path]'
                )
              ).map((element) => {
                const style = getComputedStyle(element);
                const rect = element.getBoundingClientRect();
                return {
                  path: element.getAttribute('data-entry-path'),
                  visible:
                    style.display !== 'none' &&
                    style.visibility !== 'hidden' &&
                    Number(style.opacity || '1') > 0 &&
                    rect.width > 0 &&
                    rect.height > 0,
                };
              })
            );
            return observation.some((item) => item.path === expectedPath && item.visible);
          } catch (error) {
            evaluationFailure = error;
            return true;
          }
        },
        { intervals: [100], timeout: 30_000 }
      )
      .toBe(true);
  } catch {}
  if (evaluationFailure) throw evaluationFailure;
  const referenceKey = qualificationReferenceKey(row, roots);
  return observation.some((item) => item.path === expectedPath && item.visible)
    ? { keys: [referenceKey], diagnostics: [] }
    : {
        keys: [],
        diagnostics: [
          `file-reference-reveal-mismatch: ${JSON.stringify({ referenceKey, expectedPath, observation })}`,
        ],
      };
}

export async function collectNativeQualificationSnapshot(
  page: Page,
  row: QualificationReferenceRow
) {
  const target = molecularDocumentReferenceSchema.parse(parseJsonObject(row.data));
  if (
    row.entity_type !== 'molecular-document' ||
    molecularDocumentReferenceLocator(target) !== row.locator
  )
    throw new Error('The native molecular reference type or locator disagrees with its target.');
  return page.evaluate(async (reference) => {
    const resolved = await window.__test!.resolveMolecularDocumentResultForTest(reference);
    return {
      reference: resolved.documentReference,
      scene: resolved.snapshot.scene,
      coordinates: resolved.snapshot.coordinates,
    };
  }, target);
}

export async function collectActivatedReferenceKeys(
  page: Page,
  rows: readonly QualificationReferenceRow[],
  roots: readonly QualificationRoot[],
  conversationId?: string,
  answerOnly = false
): Promise<QualificationActivationCollection> {
  const activated: string[] = [];
  const diagnostics: string[] = [];
  const scope = qualificationReferenceScope(conversationId, answerOnly).trim();
  const response = scope ? page.locator(scope) : page;
  for (const source of rows) {
    let row = source;
    if (row.entity_type === 'molecular-document') {
      const pinned = await collectNativeQualificationSnapshot(page, row);
      if (
        molecularDocumentReferenceLocator(pinned.reference) !== row.locator ||
        createHash('sha256').update(pinned.coordinates.text).digest('hex') !==
          pinned.coordinates.sha256
      )
        throw Error('The native document owner differs from the exact pinned reference.');
      row = {
        ...row,
        molecularSnapshot: { scene: pinned.scene, coordinateSha256: pinned.coordinates.sha256 },
      };
    }
    const chips = response
      .getByTestId(`ref-chip-${row.id}`)
      .or(
        response
          .getByTestId(`molecular-view-${row.id}`)
          .getByRole('button', { name: /^Open saved view:/ })
      );
    const userOwned = await chips.evaluateAll((elements) =>
      elements.map((element) => Boolean(element.closest('[data-testid="user-message"]')))
    );
    const responseChipIndex = userOwned.findIndex((ownedByUser) => !ownedByUser);
    if (responseChipIndex < 0) {
      throw new Error(`response reference chip ${row.id} is missing`);
    }

    await chips.nth(responseChipIndex).click();
    if (row.entity_type === 'file' || row.entity_type === 'folder') {
      const result = await collectRevealedFileReference(page, row, roots);
      activated.push(...result.keys);
      diagnostics.push(...result.diagnostics);
      continue;
    }
    let tabs: ActivationTab[] = [];
    let evaluationFailure: unknown;
    try {
      await expect
        .poll(
          async () => {
            try {
              tabs = await page.evaluate(async () => {
                type TestBridge = {
                  getCanvasStore: () => {
                    panels: Record<
                      string,
                      {
                        activeTabId: string | null;
                        tabs: Array<{
                          id: string;
                          type: string;
                          entityId: string;
                          viewState?: Record<string, unknown>;
                          pendingViewState?: Record<string, unknown>;
                        }>;
                      }
                    >;
                  };
                  getDesignStore?: () => { designs: Record<string, unknown> };
                  sequenceSelection?: Record<
                    string,
                    {
                      getSelection: () => Record<string, unknown>;
                      getSelectedAnnotation: () => Record<string, unknown> | null;
                    }
                  >;
                  getStructureAttrsForTest?: (structureId: string) => Promise<{
                    highlightGroups?: unknown;
                    molViewSpec?: string;
                    coordinateSha256?: string;
                    molecularDocumentReference?: unknown;
                  } | null>;
                  getActiveStructureCoordinateDigestForTest(key: string): Promise<string>;
                };
                const testBridge = (window as unknown as { __test: TestBridge }).__test;
                const canvas = testBridge.getCanvasStore();
                const observed: ActivationTab[] = [];
                const visible = (element: Element | null): boolean => {
                  if (!(element instanceof HTMLElement)) return false;
                  const style = getComputedStyle(element);
                  const rect = element.getBoundingClientRect();
                  return (
                    style.display !== 'none' &&
                    style.visibility !== 'hidden' &&
                    rect.width > 0 &&
                    rect.height > 0
                  );
                };
                const visibleTextViewerFor = (entityId: string): boolean => {
                  const filename = entityId.split(/[\\/]/u).at(-1) ?? entityId;
                  return Array.from(
                    document.querySelectorAll('[data-testid="text-viewer-tab"]')
                  ).some(
                    (element) =>
                      visible(element) &&
                      element
                        .querySelector('[data-testid="text-editor-filename"]')
                        ?.textContent?.trim() === filename
                  );
                };
                const visibleLoadedStructureFor = (entityId: string): boolean => {
                  const panel = document.querySelector(
                    `[data-testid="structure-3d-panel"][data-structure-id="${CSS.escape(entityId)}"]` +
                      '[data-render-state="loaded"]'
                  );
                  return (
                    visible(panel) &&
                    visible(panel?.querySelector('.molstar-viewer-container') ?? null)
                  );
                };
                for (const panel of Object.values(canvas.panels)) {
                  for (const tab of panel.tabs) {
                    const sequence = testBridge.sequenceSelection?.[tab.entityId];
                    const structureAttrs =
                      tab.type === 'structure' && testBridge.getStructureAttrsForTest
                        ? await testBridge.getStructureAttrsForTest(tab.entityId)
                        : null;
                    const surfaceReady =
                      tab.type === 'sequence'
                        ? Boolean(sequence)
                        : tab.type === 'text'
                          ? visibleTextViewerFor(tab.entityId)
                          : tab.type === 'design'
                            ? Boolean(testBridge.getDesignStore?.().designs[tab.entityId]) &&
                              Array.from(
                                document.querySelectorAll('[data-testid="assembly-drawer-toggle"]')
                              ).some(visible)
                            : tab.type === 'protein'
                              ? Array.from(
                                  document.querySelectorAll('[data-testid="protein-sequence-tab"]')
                                ).some(visible)
                              : tab.type === 'structure'
                                ? visibleLoadedStructureFor(tab.entityId)
                                : true;
                    const structureHost =
                      structureAttrs?.molecularDocumentReference && surfaceReady
                        ? document.querySelector(
                            `[data-testid="structure-3d-panel"][data-structure-id="${CSS.escape(tab.entityId)}"]`
                          )
                        : null;
                    const nativeKey =
                      structureHost?.getAttribute('data-structure-key') ??
                      structureHost
                        ?.querySelector<HTMLElement>('[data-structure-key]')
                        ?.getAttribute('data-structure-key');
                    const renderedCoordinateSha256 = nativeKey
                      ? await testBridge.getActiveStructureCoordinateDigestForTest(nativeKey)
                      : undefined;
                    observed.push({
                      id: tab.id,
                      type: tab.type,
                      entityId: tab.entityId,
                      isActive: panel.activeTabId === tab.id,
                      surfaceReady,
                      viewState: tab.viewState,
                      pendingViewState: tab.pendingViewState,
                      sequenceSelection: sequence?.getSelection() ?? null,
                      sequenceSelectedAnnotation: sequence?.getSelectedAnnotation() ?? null,
                      structureHighlightGroups: structureAttrs?.highlightGroups,
                      molecularDocumentReference: structureAttrs?.molecularDocumentReference,
                      molecularView: {
                        scene: structureAttrs?.molViewSpec,
                        coordinateSha256: structureAttrs?.coordinateSha256,
                        renderedCoordinateSha256,
                      },
                    });
                  }
                }
                return observed;
              });
              return tabs.some((tab) => qualificationActivationMatchesReference(row, tab, roots));
            } catch (error) {
              evaluationFailure = error;
              return true;
            }
          },
          { intervals: [100], timeout: 30_000 }
        )
        .toBe(true);
    } catch {}
    if (evaluationFailure) throw evaluationFailure;

    if (tabs.some((tab) => qualificationActivationMatchesReference(row, tab, roots))) {
      activated.push(qualificationReferenceKey(row, roots));
    } else {
      diagnostics.push(
        `reference-activation-mismatch: ${JSON.stringify({
          referenceKey: qualificationReferenceKey(row, roots),
          activeTabs: tabs.filter((tab) => tab.isActive),
        })}`
      );
    }
  }
  return { keys: activated, diagnostics };
}

function productionDomActivationTarget(
  row: QualificationReferenceRow,
  roots: readonly QualificationRoot[]
): ProductionDomActivationTarget {
  if (row.entity_type !== 'sequence') {
    throw new Error(
      `production DOM activation does not support reference type ${row.entity_type}; refusing to infer visible state`
    );
  }
  return {
    tabType: 'sequence',
    entityId: expectedAbsoluteEntityId(row, roots),
    visibleTabLabel: basename(expectedAbsoluteFilePath(row, roots)),
    surfaceTestId: 'sequence-loaded',
  };
}

async function collectProductionDomActivatedReferenceKeys(
  page: Page,
  rows: readonly QualificationReferenceRow[],
  roots: readonly QualificationRoot[]
): Promise<QualificationActivationCollection> {
  const activated: string[] = [];
  const diagnostics: string[] = [];
  for (const row of rows) {
    const chips = page.getByTestId(`ref-chip-${row.id}`);
    const userOwned = await chips.evaluateAll((elements) =>
      elements.map((element) => Boolean(element.closest('[data-testid="user-message"]')))
    );
    const responseChipIndex = userOwned.findIndex((ownedByUser) => !ownedByUser);
    if (responseChipIndex < 0) {
      throw new Error(`response reference chip ${row.id} is missing`);
    }
    await chips.nth(responseChipIndex).click();

    if (row.entity_type === 'file') {
      const result = await collectRevealedFileReference(page, row, roots);
      activated.push(...result.keys);
      diagnostics.push(...result.diagnostics);
      continue;
    }

    const target = productionDomActivationTarget(row, roots);
    let observation: ProductionDomActivationObservation = { matched: false, activeTabs: [] };
    let evaluationFailure: unknown;
    try {
      await expect
        .poll(
          async () => {
            try {
              observation = await observeProductionDomActivation(page, target);
              return observation.matched;
            } catch (error) {
              evaluationFailure = error;
              return true;
            }
          },
          { intervals: [100], timeout: 30_000 }
        )
        .toBe(true);
    } catch {}
    if (evaluationFailure) throw evaluationFailure;

    if (observation.matched) {
      activated.push(qualificationReferenceKey(row, roots));
    } else {
      diagnostics.push(
        `production-dom-reference-activation-mismatch: ${JSON.stringify({
          referenceKey: qualificationReferenceKey(row, roots),
          target,
          activeTabs: observation.activeTabs,
        })}`
      );
    }
  }
  return { keys: activated, diagnostics };
}

function diagnosticMessage(error: unknown): string {
  return error instanceof Error ? `${error.name}: ${error.message}` : String(error);
}

async function captureProjectionStage<T>(
  errorCode: string,
  fallback: T,
  errorCodes: string[],
  diagnostics: string[],
  action: () => Promise<T>
): Promise<T> {
  try {
    return await action();
  } catch (error) {
    errorCodes.push(errorCode);
    diagnostics.push(`${errorCode}: ${diagnosticMessage(error)}`);
    return fallback;
  }
}

async function hydrateSequenceContractLocators<T extends QualificationReferenceRow>(
  page: Page,
  rows: readonly T[],
  roots: readonly QualificationRoot[]
): Promise<T[]> {
  return Promise.all(
    rows.map(async (row) => {
      if (
        parseQualificationGitLocator(row.locator) ||
        !['sequence', 'sequence_region', 'annotation'].includes(row.entity_type)
      ) {
        return row;
      }
      const paths = await page.evaluate(async (entityId) => {
        return window.electronAPI.db.select<Array<{ path: string }>>(
          `SELECT path
             FROM catalog_entity_files
            WHERE entity_id = ? AND status = 'current'
            ORDER BY updated_at DESC
            LIMIT 1`,
          [entityId]
        );
      }, row.locator);
      const sourcePath = paths[0]?.path;
      if (!sourcePath) return row;
      const root = roots.find(
        (candidate) => sourcePath === candidate.path || sourcePath.startsWith(`${candidate.path}/`)
      );
      if (!root || sourcePath === root.path) return row;
      return {
        ...row,
        contract_locator: `git://${root.name}/${sourcePath.slice(root.path.length + 1)}`,
      };
    })
  );
}

export async function collectQualificationProjectionWithDiagnostics(
  page: Page,
  conversationId: string,
  roots: readonly QualificationRoot[],
  activationObserver: QualificationActivationObserver = 'test-bridge',
  answerText?: string
): Promise<QualificationProjectionCollection> {
  const errorCodes: string[] = [];
  const diagnostics: string[] = [];
  const rawMessageRows = await captureProjectionStage(
    'message-reference-query-failed',
    [] as QualificationMessageReferenceRow[],
    errorCodes,
    diagnostics,
    () => collectMessageReferenceRows(page, conversationId)
  );
  const rawDatabaseRows = await captureProjectionStage(
    'database-reference-query-failed',
    [] as QualificationReferenceRow[],
    errorCodes,
    diagnostics,
    () => collectDatabaseReferenceRowsForConversation(page, conversationId)
  );
  const rawRenderedRows = await captureProjectionStage(
    'rendered-reference-query-failed',
    [] as QualificationReferenceRow[],
    errorCodes,
    diagnostics,
    async () => {
      if (answerText !== undefined) {
        const response = page.locator(qualificationReferenceScope(conversationId, true).trim());
        const targets = buildInlineTextDocument(answerText, { streaming: false }).parts.flatMap(
          (part) =>
            part.declaration.kind === 'molecular-document' ? [part.declaration.document] : []
        );
        for (const target of targets) {
          await response
            .locator(
              `[data-molecular-document-locator=${JSON.stringify(molecularDocumentReferenceLocator(target))}]`
            )
            .first()
            .waitFor({ state: 'visible', timeout: 15_000 });
        }
        for (const row of rawDatabaseRows) {
          if (
            row.entity_type === 'molecular-document' &&
            !targets.some((target) => molecularDocumentBackingMatches(row, target))
          )
            await response.getByTestId(`ref-chip-${row.id}`).waitFor({
              state: 'visible',
              timeout: 15_000,
            });
        }
      }
      return collectRenderedReferenceRows(page, answerText !== undefined, conversationId);
    }
  );
  const [messageRows, databaseRows, renderedRows] = await Promise.all([
    hydrateSequenceContractLocators(page, rawMessageRows, roots),
    hydrateSequenceContractLocators(page, rawDatabaseRows, roots),
    hydrateSequenceContractLocators(page, rawRenderedRows, roots),
  ]);
  const databaseReferenceKeys = await captureProjectionStage(
    'database-reference-identity-failed',
    [] as string[],
    errorCodes,
    diagnostics,
    async () => qualificationReferenceKeys(databaseRows, roots)
  );
  const messageReferenceKeys = await captureProjectionStage(
    'message-reference-identity-failed',
    [] as string[],
    errorCodes,
    diagnostics,
    async () => qualificationReferenceKeys(messageRows, roots)
  );
  const renderedReferenceKeys = await captureProjectionStage(
    'rendered-reference-identity-failed',
    [] as string[],
    errorCodes,
    diagnostics,
    async () => qualificationReferenceKeys(renderedRows, roots)
  );
  const activation = await captureProjectionStage(
    'reference-activation-failed',
    { keys: [], diagnostics: [] } as QualificationActivationCollection,
    errorCodes,
    diagnostics,
    () =>
      activationObserver === 'production-dom'
        ? collectProductionDomActivatedReferenceKeys(page, renderedRows, roots)
        : collectActivatedReferenceKeys(
            page,
            renderedRows,
            roots,
            conversationId,
            answerText !== undefined
          )
  );
  diagnostics.push(...activation.diagnostics);
  const cliToolCalls = await captureProjectionStage(
    'cli-tool-trace-query-failed',
    [] as QualificationToolCall[],
    errorCodes,
    diagnostics,
    () => collectCliToolCalls(page, conversationId)
  );
  const toolCalls =
    cliToolCalls.length > 0
      ? cliToolCalls
      : await captureProjectionStage(
          'direct-tool-trace-query-failed',
          [] as QualificationToolCall[],
          errorCodes,
          diagnostics,
          () => collectDirectToolCalls(page, conversationId)
        );
  const visibleErrorCount = await captureProjectionStage(
    'visible-error-query-failed',
    0,
    errorCodes,
    diagnostics,
    () => page.getByTestId('ai-error').count()
  );
  const materialized = qualificationMaterializedReferenceProjection(databaseRows, roots);
  if (materialized.diagnostics.length) errorCodes.push('materialized-reference-identity-failed');
  diagnostics.push(...materialized.diagnostics);
  const answerInlineReferences =
    answerText === undefined
      ? undefined
      : await captureProjectionStage(
          'answer-inline-reference-projection-failed',
          [] as NonNullable<QualificationProjection['answerInlineReferences']>,
          errorCodes,
          diagnostics,
          async () =>
            qualificationAnswerInlineReferences(answerText, messageRows, renderedRows, roots)
        );

  return {
    projection: {
      databaseReferenceKeys,
      messageReferenceKeys,
      renderedReferenceKeys,
      activatedReferenceKeys: activation.keys,
      toolCalls,
      visibleErrorCount,
      materializedReferences: materialized.references,
      ...(answerInlineReferences !== undefined ? { answerInlineReferences } : {}),
    },
    errorCodes,
    diagnostics,
  };
}

export async function collectQualificationProjection(
  page: Page,
  conversationId: string,
  roots: readonly QualificationRoot[]
): Promise<QualificationProjection> {
  const collected = await collectQualificationProjectionWithDiagnostics(
    page,
    conversationId,
    roots
  );
  if (collected.errorCodes.length > 0) {
    throw new Error(collected.diagnostics.join('\n'));
  }
  return collected.projection;
}
