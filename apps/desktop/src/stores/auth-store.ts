import {
  toUserMessage,
  userMessage,
  userMessageWithValues,
  userMessageValue,
} from '@waypoint/user-messages';
import { create } from 'zustand';
import { publishDesktopAuthSnapshot } from '../features/auth/public/auth-state';
import type { DesktopAuthState, DesktopPublicSession } from '../shared/auth-types';
import { useToastStore } from './toast-store';
import { useHostedContributionStore } from './hosted-contribution-store';

interface AuthBridge {
  startSignIn(): Promise<{ ok: boolean; reason?: string }>;
  cancelSignIn(): Promise<void>;
  reopenSignIn(): Promise<void>;
  chooseOAuth(provider: string): Promise<void>;
  chooseSso(email: string): Promise<void>;
  startEmailSignIn(email: string): Promise<void>;
  submitEmailCode(code: string): Promise<void>;
  signOut(accountId?: string): Promise<void>;
  getActiveSession(): Promise<DesktopPublicSession | null>;
  getState?(): Promise<DesktopAuthState>;
  updateProfile?(input: {
    displayName?: string | null;
    avatarBase64?: string;
    avatarContentType?: string;
    clearAvatar?: boolean;
  }): Promise<{ ok: boolean; message?: string }>;
  onAuthStateChanged(cb: (state: DesktopAuthState) => void): () => void;
}

function authBridge(): AuthBridge | undefined {
  return (window as Window & { electronAPI?: { auth?: AuthBridge } }).electronAPI?.auth;
}

export function hasDesktopAuthBridge(): boolean {
  return Boolean(authBridge());
}

interface AuthStore {
  state: DesktopAuthState;
  initialized: boolean;
  hydrated: boolean;
  hydrationError: string | null;
  init: () => void;
  dispose: () => void;
  startSignIn: () => Promise<void>;
  cancelSignIn: () => Promise<void>;
  reopenSignIn: () => Promise<void>;
  chooseOAuth: (provider: string) => Promise<void>;
  chooseSso: (email: string) => Promise<void>;
  startEmailSignIn: (email: string) => Promise<void>;
  submitEmailCode: (code: string) => Promise<void>;
  signOut: () => Promise<void>;
  updateProfile: (input: {
    displayName?: string | null;
    avatarBase64?: string;
    avatarContentType?: string;
    clearAvatar?: boolean;
  }) => Promise<{ ok: boolean; message?: string }>;
}

let stateEventVersion = 0;
let initVersion = 0;
let unsubscribeAuthState: (() => void) | null = null;

function disposeAuthListener(): void {
  const unsubscribe = unsubscribeAuthState;
  unsubscribeAuthState = null;
  unsubscribe?.();
}

export const useAuthStore = create<AuthStore>((set, get) => ({
  state: { status: 'signed-out' },
  initialized: false,
  hydrated: false,
  hydrationError: null,

  init: () => {
    if (get().initialized) return;
    const auth = authBridge();
    if (!auth) return;

    disposeAuthListener();
    const currentInit = ++initVersion;
    const startEventVersion = stateEventVersion;
    set({ initialized: true, hydrationError: null });

    unsubscribeAuthState = auth.onAuthStateChanged((state) => {
      if (currentInit !== initVersion) return;
      stateEventVersion += 1;
      set({
        state,
        hydrated: isHydrationTerminalState(state) ? true : get().hydrated,
        hydrationError: null,
      });
      if (state.status === 'error') {
        useToastStore
          .getState()
          .addToast(toUserMessage(state, 'operation.failed'), { definition: 'sign-in-error' });
      } else if (state.status === 'unavailable') {
        useToastStore
          .getState()
          .addToast(
            userMessage(
              'notice.encrypted-storage-is-unavailable-on-this-system-sign-in-is-not-support'
            ),
            { definition: 'sign-in-encryption-unavailable' }
          );
      } else if (state.status === 'signed-in' && state.justSignedIn) {
        const who = state.session.email ?? state.session.displayName ?? 'your account';
        useToastStore
          .getState()
          .addToast(
            userMessageWithValues('notice.signed-in-as-value', { value0: userMessageValue(who) }),
            { definition: 'auth-store-signed-in-as-example' }
          );
      }
    });

    const isStaleHydration = () =>
      currentInit !== initVersion || stateEventVersion !== startEventVersion;

    const hydrate = async () => {
      if (typeof auth.getState === 'function') {
        try {
          const nextState = await auth.getState();
          if (isStaleHydration()) return;
          set({ state: nextState, hydrated: true, hydrationError: null });
          return;
        } catch {}
      }
      try {
        const session = await auth.getActiveSession();
        if (isStaleHydration()) return;
        set({
          state: session ? { status: 'signed-in', session } : { status: 'signed-out' },
          hydrated: true,
          hydrationError: null,
        });
      } catch (error) {
        if (isStaleHydration()) return;
        set({
          hydrated: false,
          hydrationError:
            error instanceof Error ? error.message : 'Failed to verify authentication state.',
        });
      }
    };
    void hydrate();
  },

  dispose: () => {
    initVersion += 1;
    disposeAuthListener();
    set({ initialized: false });
  },

  startSignIn: async () => {
    const auth = authBridge();
    if (!auth) {
      useToastStore
        .getState()
        .addToast(userMessage('notice.sign-in-is-unavailable-in-this-environment'), {
          definition: 'auth-store-sign-in-is-unavailable-in-this-environment',
        });
      return;
    }
    const startEventVersion = stateEventVersion;
    await auth.startSignIn();
    if (typeof auth.getState === 'function') {
      try {
        const nextState = await auth.getState();
        if (stateEventVersion === startEventVersion) {
          set({ state: nextState });
        }
      } catch {}
    }
  },
  cancelSignIn: async () => {
    await authBridge()?.cancelSignIn();
  },
  reopenSignIn: async () => {
    await authBridge()?.reopenSignIn();
  },
  chooseOAuth: async (provider: string) => {
    await authBridge()?.chooseOAuth(provider);
  },
  chooseSso: async (email: string) => {
    await authBridge()?.chooseSso?.(email);
  },
  startEmailSignIn: async (email: string) => {
    await authBridge()?.startEmailSignIn(email);
  },
  submitEmailCode: async (code: string) => {
    await authBridge()?.submitEmailCode(code);
  },
  signOut: async () => {
    await authBridge()?.signOut();
  },
  updateProfile: async (input) => {
    const auth = authBridge();
    if (!auth?.updateProfile) return { ok: false, message: 'Profile update unavailable.' };
    return auth.updateProfile(input);
  },
}));

function isHydrationTerminalState(state: DesktopAuthState): boolean {
  return (
    state.status === 'signed-out' ||
    state.status === 'signed-in' ||
    state.status === 'error' ||
    state.status === 'unavailable'
  );
}

useAuthStore.subscribe(({ state, hydrated }) => {
  if (!hydrated) return;
  useHostedContributionStore
    .getState()
    .setSession(state.status === 'signed-in' ? state.session : null);
});

publishDesktopAuthSnapshot(useAuthStore.getState());
useAuthStore.subscribe(publishDesktopAuthSnapshot);

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    useAuthStore.getState().dispose();
  });
}
