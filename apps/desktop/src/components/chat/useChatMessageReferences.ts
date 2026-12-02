import { useEffect, useMemo, useRef, useState } from 'react';
import { getMessageReferencesForMessages } from '../../db';
import { getEntityReferencesByIds, type DBEntityReference } from '../../db/entity-references';
import type { ChatMessage } from '../../features/ai/hooks/useChat';
import { REF_TOKEN_PATTERN } from '../../features/ai/references/constants';

export const MAX_REFERENCE_LOAD_ATTEMPTS = 3;

export type ReferenceResolutionState = 'loading' | 'resolved' | 'absent' | 'unavailable';

interface ConversationReferenceState {
  conversationId: string | null;
  epoch: number;
  referenceMap: Map<string, DBEntityReference>;
  messageReferenceIds: Map<string, string[]>;
  referenceResolution: Map<string, ReferenceResolutionState>;
  entityReferenceLoadFailures: Map<string, number>;
  referenceLoadFailures: Map<string, number>;
}

const EMPTY_REFERENCE_MAP = new Map<string, DBEntityReference>();
const EMPTY_MESSAGE_REF_IDS = new Map<string, string[]>();
const EMPTY_REF_RESOLUTION = new Map<string, ReferenceResolutionState>();
const EMPTY_LOAD_FAILURES = new Map<string, number>();

function createEmptyConversationReferenceState(
  conversationId: string | null,
  epoch: number
): ConversationReferenceState {
  return {
    conversationId,
    epoch,
    referenceMap: new Map(),
    messageReferenceIds: new Map(),
    referenceResolution: new Map(),
    entityReferenceLoadFailures: new Map(),
    referenceLoadFailures: new Map(),
  };
}

export function useChatMessageReferences(
  viewConversationId: string | null,
  messages: readonly ChatMessage[],
  queuedMessages: ReadonlyArray<{ referenceIds: readonly string[] }>
): {
  referenceMap: Map<string, DBEntityReference>;
  messageReferenceIds: Map<string, string[]>;
  referenceResolution: Map<string, ReferenceResolutionState>;
  referenceLoadFailures: Map<string, number>;
} {
  const [state, setState] = useState<ConversationReferenceState>(() =>
    createEmptyConversationReferenceState(viewConversationId, 0)
  );
  const conversationIdRef = useRef(viewConversationId);
  const epochRef = useRef(0);
  const messageReferenceIdsRef = useRef<Map<string, string[]>>(state.messageReferenceIds);
  const referenceMapRef = useRef<Map<string, DBEntityReference>>(state.referenceMap);
  const referenceResolutionRef = useRef<Map<string, ReferenceResolutionState>>(
    state.referenceResolution
  );

  useEffect(() => {
    if (conversationIdRef.current === viewConversationId) return;
    conversationIdRef.current = viewConversationId;
    const nextEpoch = epochRef.current + 1;
    epochRef.current = nextEpoch;
    const empty = createEmptyConversationReferenceState(viewConversationId, nextEpoch);
    messageReferenceIdsRef.current = empty.messageReferenceIds;
    referenceMapRef.current = empty.referenceMap;
    referenceResolutionRef.current = empty.referenceResolution;
    setState(empty);
  }, [viewConversationId]);

  const activeReferenceMap =
    state.conversationId === viewConversationId ? state.referenceMap : EMPTY_REFERENCE_MAP;
  const activeMessageReferenceIds =
    state.conversationId === viewConversationId ? state.messageReferenceIds : EMPTY_MESSAGE_REF_IDS;
  const activeReferenceResolution =
    state.conversationId === viewConversationId ? state.referenceResolution : EMPTY_REF_RESOLUTION;
  const activeReferenceLoadFailures =
    state.conversationId === viewConversationId ? state.referenceLoadFailures : EMPTY_LOAD_FAILURES;

  useEffect(() => {
    if (state.conversationId !== viewConversationId) return;
    const epoch = state.epoch;
    const unseen = messages.filter(
      (msg) =>
        msg.role !== 'tool' &&
        msg.role !== 'activity' &&
        !messageReferenceIdsRef.current.has(msg.id) &&
        (state.referenceLoadFailures.get(msg.id) ?? 0) < MAX_REFERENCE_LOAD_ATTEMPTS
    );
    if (unseen.length === 0) return;

    let cancelled = false;
    (async () => {
      let batch: Map<string, string[]>;
      try {
        batch = await getMessageReferencesForMessages(unseen.map((msg) => msg.id));
      } catch (err) {
        if (cancelled || epochRef.current !== epoch) return;
        console.error('[FullChatView] getMessageReferencesForMessages failed:', err);
        setState((prev) => {
          if (prev.epoch !== epoch) return prev;
          const nextFailures = new Map(prev.referenceLoadFailures);
          for (const msg of unseen) {
            nextFailures.set(msg.id, (nextFailures.get(msg.id) ?? 0) + 1);
          }
          return { ...prev, referenceLoadFailures: nextFailures };
        });
        return;
      }
      if (cancelled || epochRef.current !== epoch) return;

      const additions = new Map<string, string[]>();
      for (const msg of unseen) {
        let ids = batch.get(msg.id) ?? [];
        if (ids.length === 0 && msg.content.includes('[[ref:')) {
          const parsed: string[] = [];
          const pattern = new RegExp(REF_TOKEN_PATTERN, 'g');
          for (const match of msg.content.matchAll(pattern)) {
            if (!parsed.includes(match[1])) parsed.push(match[1]);
          }
          ids = parsed;
        }
        additions.set(msg.id, ids);
      }
      if (additions.size === 0) return;
      setState((prev) => {
        if (prev.epoch !== epoch) return prev;
        const nextMessageRefIds = new Map([...prev.messageReferenceIds, ...additions]);
        messageReferenceIdsRef.current = nextMessageRefIds;
        return { ...prev, messageReferenceIds: nextMessageRefIds };
      });
    })();

    return () => {
      cancelled = true;
    };
  }, [messages, state.conversationId, state.epoch, state.referenceLoadFailures, viewConversationId]);

  const allRefIdsKey = useMemo(() => {
    const ids = new Set<string>();
    for (const list of activeMessageReferenceIds.values()) {
      for (const id of list) ids.add(id);
    }
    for (const message of messages) {
      for (const id of message.referenceIds ?? []) ids.add(id);
    }
    for (const queuedMessage of queuedMessages) {
      for (const id of queuedMessage.referenceIds) ids.add(id);
    }
    return [...ids].join('\0');
  }, [activeMessageReferenceIds, messages, queuedMessages]);

  const allRefIds = useMemo(() => (allRefIdsKey ? allRefIdsKey.split('\0') : []), [allRefIdsKey]);

  useEffect(() => {
    if (state.conversationId !== viewConversationId) return;
    const epoch = state.epoch;
    if (allRefIds.length === 0) {
      if (referenceMapRef.current.size > 0) {
        const emptyMap = new Map<string, DBEntityReference>();
        referenceMapRef.current = emptyMap;
        setState((prev) => (prev.epoch === epoch ? { ...prev, referenceMap: emptyMap } : prev));
      }
      return;
    }

    const idsToLoad = allRefIds.filter((id) => {
      if (referenceMapRef.current.has(id)) return false;
      const status = referenceResolutionRef.current.get(id);
      if (status === 'absent' || status === 'unavailable') return false;
      return (state.entityReferenceLoadFailures.get(id) ?? 0) < MAX_REFERENCE_LOAD_ATTEMPTS;
    });
    if (idsToLoad.length === 0) return;

    let cancelled = false;
    getEntityReferencesByIds(idsToLoad)
      .then((refs) => {
        if (cancelled || epochRef.current !== epoch) return;
        const resolvedIds = new Set(refs.map((ref) => ref.id));
        setState((prev) => {
          if (prev.epoch !== epoch) return prev;
          const nextReferenceMap = new Map(prev.referenceMap);
          for (const ref of refs) {
            nextReferenceMap.set(ref.id, ref);
          }
          const nextResolution = new Map(prev.referenceResolution);
          for (const id of idsToLoad) {
            nextResolution.set(id, resolvedIds.has(id) ? 'resolved' : 'absent');
          }
          referenceMapRef.current = nextReferenceMap;
          referenceResolutionRef.current = nextResolution;
          return {
            ...prev,
            referenceMap: nextReferenceMap,
            referenceResolution: nextResolution,
          };
        });
      })
      .catch((err) => {
        if (cancelled || epochRef.current !== epoch) return;
        console.error('[FullChatView] Failed to load references:', err);
        setState((prev) => {
          if (prev.epoch !== epoch) return prev;
          const nextFailures = new Map(prev.entityReferenceLoadFailures);
          const nextResolution = new Map(prev.referenceResolution);
          for (const id of idsToLoad) {
            const nextAttempt = (nextFailures.get(id) ?? 0) + 1;
            nextFailures.set(id, nextAttempt);
            nextResolution.set(
              id,
              nextAttempt >= MAX_REFERENCE_LOAD_ATTEMPTS ? 'unavailable' : 'loading'
            );
          }
          referenceResolutionRef.current = nextResolution;
          return {
            ...prev,
            entityReferenceLoadFailures: nextFailures,
            referenceResolution: nextResolution,
          };
        });
      });

    return () => {
      cancelled = true;
    };
  }, [
    allRefIds,
    state.conversationId,
    state.entityReferenceLoadFailures,
    state.epoch,
    viewConversationId,
  ]);

  return {
    referenceMap: activeReferenceMap,
    messageReferenceIds: activeMessageReferenceIds,
    referenceResolution: activeReferenceResolution,
    referenceLoadFailures: activeReferenceLoadFailures,
  };
}
