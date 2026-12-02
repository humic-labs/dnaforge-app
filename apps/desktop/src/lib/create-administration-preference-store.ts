import type {
  AdministrationSettings,
  AdministrationSettingsSnapshot,
} from '../shared/administration';
import { isDesktopRuntime } from '../utils/environment';
import {
  adoptAdministrationSettings,
  changeAdministrationSettings,
  subscribeAdministrationSettings,
} from './administration-client';
import {
  beginAppearanceObservation,
  observeAppearanceDecision,
  type AppearanceCategory,
  type AppearanceOrigin,
} from './appearance-observation';
import type { AppearanceResult } from './appearance-result';

type AppearanceObservation = ReturnType<typeof beginAppearanceObservation>;

export type AdministrationSettingKey = keyof AdministrationSettings;

export interface NativeAdministrationSubscription {
  ensureSubscribed(): void;
  dispose(): void;
}

export function createNativeAdministrationSubscription(
  onSnapshot: (snapshot: AdministrationSettingsSnapshot) => void
): NativeAdministrationSubscription {
  let unsubscribe: (() => void) | null = null;
  return {
    ensureSubscribed() {
      if (unsubscribe) return;
      unsubscribe = subscribeAdministrationSettings(onSnapshot);
    },
    dispose() {
      if (!unsubscribe) return;
      const detach = unsubscribe;
      unsubscribe = null;
      detach();
    },
  };
}

export interface SyncPreferenceSnapshot<TValue> extends AppearanceResult {
  value: TValue;
  hydrated: boolean;
}

export interface SyncPreferencePatch<TValue, TDerived> {
  value?: TValue;
  derived?: TDerived;
  phase?: AppearanceResult['phase'];
  revision?: number;
  hydrated?: boolean;
}

export interface SyncAdministrationPreferenceConfig<
  TKey extends AdministrationSettingKey,
  TDerived = undefined,
> {
  settingKey: TKey;
  action: AppearanceCategory;
  initialApplyPhase: 'applying' | 'saving';
  retryablePhases: readonly AppearanceResult['phase'][];
  getState: () => SyncPreferenceSnapshot<AdministrationSettings[TKey]>;
  setState: (patch: SyncPreferencePatch<AdministrationSettings[TKey], TDerived>) => void;
  isValid: (value: unknown) => value is AdministrationSettings[TKey];
  normalize?: (value: AdministrationSettings[TKey]) => AdministrationSettings[TKey];
  readLocal: () => { value: AdministrationSettings[TKey]; restored: boolean };
  writeLocal: (value: AdministrationSettings[TKey]) => void;
  applyValue?: (value: AdministrationSettings[TKey]) => TDerived;
  inspectAppliedOnError?: (
    value: AdministrationSettings[TKey]
  ) => { derived: TDerived; applied: boolean };
}

export interface SyncAdministrationPreferenceActions<TValue> {
  setValue(value: TValue): void;
  retry(): void;
  hydrate(refresh?: boolean): void;
  dispose(): void;
}

export function createSyncAdministrationPreference<
  TKey extends AdministrationSettingKey,
  TDerived = undefined,
>(
  config: SyncAdministrationPreferenceConfig<TKey, TDerived>
): SyncAdministrationPreferenceActions<AdministrationSettings[TKey]> {
  type TValue = AdministrationSettings[TKey];

  const applyValue = (value: TValue): TDerived | undefined =>
    config.applyValue ? config.applyValue(value) : undefined;

  const nativeSubscription = createNativeAdministrationSubscription((snapshot) => {
    if (!snapshot.adopted.includes(config.settingKey)) return;
    const incoming = snapshot.values[config.settingKey];
    const current = config.getState();
    try {
      const derived = applyValue(incoming);
      if (
        (current.phase === 'applying' || current.phase === 'saving') &&
        current.value !== incoming
      ) {
        if (config.applyValue) config.setState({ derived });
        return;
      }
      try {
        if (!snapshot.unsavedKeys.includes(config.settingKey)) config.writeLocal(incoming);
      } catch {}
      config.setState({
        value: incoming,
        ...(config.applyValue ? { derived } : {}),
        hydrated: true,
        revision: current.revision,
        phase: !snapshot.unsavedKeys.includes(config.settingKey) ? 'saved' : 'unsaved',
      });
    } catch {
      config.setState({ phase: 'apply_failed' });
    }
  });

  const save = (retry: boolean, revision: number): void => {
    const state = config.getState();
    if (state.revision !== revision) return;
    const observation = beginAppearanceObservation(config.action, retry ? 'retry' : 'user');
    observation.stage('preference_accepted');
    if (isDesktopRuntime()) {
      nativeSubscription.ensureSubscribed();
      const patch = { [config.settingKey]: state.value } as Partial<AdministrationSettings>;
      void changeAdministrationSettings(patch, retry)
        .then((snapshot) => {
          if (config.getState().revision !== revision) {
            observation.end('preference_superseded');
            return;
          }
          observation.stage('preference_applied');
          const unsaved = snapshot.unsavedKeys.includes(config.settingKey);
          if (retry && !unsaved) observation.stage('preference_persisted');
          observation.end(
            !unsaved
              ? retry
                ? 'preference_recovered'
                : 'preference_persisted'
              : 'preference_unsaved',
            unsaved
          );
        })
        .catch(() => {
          if (config.getState().revision !== revision) {
            observation.end('preference_superseded');
            return;
          }
          config.setState({ phase: 'unsaved' });
          observation.end('preference_unsaved', true);
        });
      return;
    }
    if (config.getState().revision !== revision) {
      observation.end('preference_superseded');
      return;
    }
    try {
      const derived = applyValue(state.value);
      if (config.getState().revision !== revision) {
        observation.end('preference_superseded');
        return;
      }
      if (config.applyValue) {
        config.setState({ derived, phase: 'saving' });
      }
      observation.stage('preference_applied');
      if (config.getState().revision !== revision) {
        observation.end('preference_superseded');
        return;
      }
      if (typeof localStorage === 'undefined') {
        config.setState({ phase: 'temporary' });
        observation.end('preference_temporary');
        return;
      }
      config.writeLocal(state.value);
      if (config.getState().revision !== revision) {
        observation.end('preference_superseded');
        return;
      }
      config.setState({ phase: 'saved' });
      if (retry) observation.stage('preference_persisted');
      observation.end(retry ? 'preference_recovered' : 'preference_persisted');
    } catch {
      if (config.getState().revision !== revision) {
        observation.end('preference_superseded');
        return;
      }
      if (config.inspectAppliedOnError) {
        const inspected = config.inspectAppliedOnError(state.value);
        config.setState({
          derived: inspected.derived,
          phase: inspected.applied ? 'unsaved' : 'apply_failed',
        });
        observation.end(inspected.applied ? 'preference_unsaved' : 'preference_apply_failed', true);
      } else {
        config.setState({ phase: 'unsaved' });
        observation.end('preference_unsaved', true);
      }
    }
  };

  const hydrate = (refresh = false): void => {
    const state = config.getState();
    if (
      state.phase === 'unsaved' ||
      state.phase === 'temporary' ||
      state.phase === 'apply_failed' ||
      state.phase === 'saving'
    ) {
      if (config.applyValue) applyValue(state.value);
      return;
    }
    if (state.hydrated && !refresh) {
      if (config.applyValue) applyValue(state.value);
      return;
    }
    const observation = beginAppearanceObservation(config.action, 'restore');
    try {
      const { value, restored } = config.readLocal();
      const derived = applyValue(value);
      if (config.getState().revision !== state.revision) {
        observation.end('preference_superseded');
        return;
      }
      const temporary = typeof localStorage === 'undefined';
      config.setState({
        value,
        ...(config.applyValue ? { derived } : {}),
        hydrated: true,
        phase: temporary ? 'temporary' : restored ? 'saved' : 'idle',
      });
      if (isDesktopRuntime()) {
        nativeSubscription.ensureSubscribed();
        const patch = { [config.settingKey]: value } as Partial<AdministrationSettings>;
        void adoptAdministrationSettings(patch).catch(() =>
          config.setState({ phase: 'read_failed' })
        );
      }
      observation.end(
        temporary
          ? 'preference_temporary'
          : restored
            ? 'preference_restored'
            : 'preference_system_applied'
      );
    } catch {
      if (config.getState().revision !== state.revision) {
        observation.end('preference_superseded');
        return;
      }
      if (config.applyValue) {
        try {
          const derived = applyValue(state.value);
          config.setState({ derived, phase: 'read_failed' });
          observation.end('preference_read_failed', true);
        } catch {
          config.setState({ phase: 'apply_failed' });
          observation.end('preference_apply_failed', true);
        }
      } else {
        config.setState({ phase: 'read_failed' });
        observation.end('preference_read_failed', true);
      }
    }
  };

  const setValue = (rawValue: TValue): void => {
    if (!config.isValid(rawValue)) {
      observeAppearanceDecision(config.action, 'preference_refused');
      return;
    }
    const next = config.normalize ? config.normalize(rawValue) : rawValue;
    const state = config.getState();
    if (state.value === next) {
      observeAppearanceDecision(config.action, 'preference_noop');
      return;
    }
    const revision = state.revision + 1;
    config.setState({
      value: next,
      revision,
      hydrated: true,
      phase: config.initialApplyPhase,
    });
    save(false, revision);
  };

  const retry = (): void => {
    const state = config.getState();
    if (state.phase === 'read_failed') {
      hydrate(true);
      return;
    }
    if (!config.retryablePhases.includes(state.phase)) return;
    const revision = state.revision + 1;
    config.setState({ revision });
    save(true, revision);
  };

  return {
    setValue,
    retry,
    hydrate,
    dispose: () => nativeSubscription.dispose(),
  };
}

export interface AsyncPreferenceQueueRunner {
  enqueue(task: () => Promise<void>): Promise<void>;
  getWrites(): Promise<void>;
  runHydration(
    work: (observation: AppearanceObservation) => Promise<void>,
    action: AppearanceCategory,
    canStart: () => boolean,
    onLoading: () => void,
    isRevisionCurrent: () => boolean
  ): Promise<void>;
  reset(): void;
}

export function createAsyncPreferenceQueueRunner(): AsyncPreferenceQueueRunner {
  let writes: Promise<void> = Promise.resolve();
  let hydration: Promise<void> | null = null;

  return {
    enqueue(task) {
      writes = writes.then(task, task);
      return writes;
    },
    getWrites() {
      return writes;
    },
    runHydration(work, action, canStart, onLoading, isRevisionCurrent) {
      if (hydration) return hydration;
      if (!canStart()) return Promise.resolve();
      const observation = beginAppearanceObservation(action, 'restore');
      if (!isRevisionCurrent()) {
        observation.end('preference_superseded');
        return Promise.resolve();
      }
      onLoading();
      const pending = work(observation);
      hydration = pending;
      void pending.finally(() => {
        if (hydration === pending) hydration = null;
      });
      return pending;
    },
    reset() {
      writes = Promise.resolve();
      hydration = null;
    },
  };
}

export type { AppearanceOrigin };
