import type { TerminalEvent, TerminalSession } from '../../shared/terminal-ipc';
import type { TerminalGroup } from './terminal-layout';

export interface TerminalRoster {
  sessions: TerminalSession[];
  groups: TerminalGroup[];
  activeId: string | null;
}

export type TerminalRosterEvent = Extract<TerminalEvent, { kind: 'changed' | 'removed' | 'added' }>;

export function isTerminalRosterEvent(event: TerminalEvent): event is TerminalRosterEvent {
  return event.kind === 'changed' || event.kind === 'removed' || event.kind === 'added';
}

export function updateTerminalRoster(
  previous: TerminalRoster,
  event: TerminalRosterEvent,
  floatingGroupId?: string,
  restoring = false
): TerminalRoster {
  if (event.kind === 'changed') {
    return {
      ...previous,
      sessions: previous.sessions.map((session) =>
        session.id === event.session.id ? event.session : session
      ),
    };
  }
  const ids = event.kind === 'removed' ? event.ids : event.sessions.map((session) => session.id);
  const affected = new Set(ids);
  const sessions = previous.sessions.filter((session) => !affected.has(session.id));
  const groups =
    event.kind === 'removed' || restoring
      ? previous.groups
          .map((group) => ({
            ...group,
            sessions: group.sessions.filter((id) => !affected.has(id)),
          }))
          .filter((group) => group.sessions.length)
      : previous.groups;
  if (event.kind === 'removed') {
    const activeId =
      previous.activeId && affected.has(previous.activeId)
        ? restoring
          ? (sessions[0]?.id ?? null)
          : null
        : previous.activeId;
    return { sessions, groups, activeId };
  }
  const groupId = event.groupId ?? ids[0]!;
  return {
    sessions: [...sessions, ...event.sessions],
    groups: [
      ...groups.filter((group) => group.id !== event.groupId),
      { id: groupId, sessions: ids, viewId: floatingGroupId ?? groupId },
    ],
    activeId: ids[0] ?? (restoring ? previous.activeId : null),
  };
}
