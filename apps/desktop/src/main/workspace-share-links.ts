import { parseDesktopLink } from './desktop-link';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SHORT_ID_PATTERN = /^[A-Za-z0-9_-]{8,32}$/;
const CAPABILITY_TOKEN_PATTERN = /^[A-Za-z0-9_-]{20,200}$/;

export interface ParsedImportShareUrl {
  shortId: string;
  token: string;
}

export function isImportShareUrl(url: string): boolean {
  return parseImportShareUrl(url) !== null;
}

export function parseImportShareUrl(url: string): ParsedImportShareUrl | null {
  const parsed = parseDesktopLink(url, 'import-share');
  if (!parsed) return null;
  const shortId = parsed.searchParams.get('shortId')?.trim() ?? '';
  const token = parsed.searchParams.get('token')?.trim() ?? '';
  if (!SHORT_ID_PATTERN.test(shortId) || !CAPABILITY_TOKEN_PATTERN.test(token)) return null;
  return { shortId, token };
}

export interface ParsedOpenSharedProjectUrl {
  remoteWorkspaceId: string;
}

export function isOpenSharedProjectUrl(url: string): boolean {
  return parseOpenSharedProjectUrl(url) !== null;
}

export function parseOpenSharedProjectUrl(url: string): ParsedOpenSharedProjectUrl | null {
  const parsed = parseDesktopLink(url, 'open-shared-project');
  if (!parsed) return null;
  const remoteWorkspaceId = parsed.searchParams.get('workspaceId')?.trim().toLowerCase() ?? '';
  if (!UUID_PATTERN.test(remoteWorkspaceId)) return null;
  return { remoteWorkspaceId };
}

export function isOpenOrganizationsUrl(url: string): boolean {
  return parseDesktopLink(url, 'open-organizations') !== null;
}
