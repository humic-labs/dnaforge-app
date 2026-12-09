import {
  createObservationId,
  isObservationContextCurrent,
  type ObservationContext,
} from './analytics-observation-context';
import { getTelemetryCorrelationContext } from './telemetry-correlation';
import {
  trackRendererEvent,
  getAnalyticsIdentifiedAccountId,
  isAnalyticsCaptureReady,
} from './analytics';
import {
  SKILL_OPERATION_OBSERVED,
  skillOperationProperties,
  type SkillAction,
  type SkillObservationContext,
  type SkillOperationProperties,
} from '../shared/skill-operation-telemetry';
export function beginSkillObservation(action: SkillAction, context: SkillObservationContext = {}) {
  let id: string | null = null;
  let originalContext: ObservationContext | null = null;
  try {
    if (isAnalyticsCaptureReady()) {
      const account = getAnalyticsIdentifiedAccountId();
      const origin = getTelemetryCorrelationContext();
      originalContext = {
        account,
        episode: origin.episodeCorrelationId,
        session: origin.appSessionId,
      };
      id = createObservationId();
    }
  } catch (ignoredError) {
    void ignoredError;
  }
  let settled = false;
  let readback = false;
  const emit = (
    stage: SkillOperationProperties['skills_stage'],
    result: SkillOperationProperties['skills_result'],
    details: SkillObservationContext
  ) => {
    if (!id || !originalContext) return;
    try {
      if (!isObservationContextCurrent(originalContext)) return;
      trackRendererEvent(SKILL_OPERATION_OBSERVED, {
        ...skillOperationProperties(id, action, stage, result, details),
      });
    } catch (ignoredError) {
      void ignoredError;
    }
  };
  emit('intent', 'requested', { ...context, authority: 'surface', freshness: 'intent' });
  return {
    id,
    settle(
      stage: SkillOperationProperties['skills_stage'],
      result: SkillOperationProperties['skills_result'],
      details: SkillObservationContext = {}
    ) {
      if (settled) return;
      settled = true;
      emit(stage, result, { ...context, ...details });
    },
    readback(
      result: SkillOperationProperties['skills_result'],
      details: SkillObservationContext = {}
    ) {
      if (readback) return;
      readback = true;
      emit('readback', result, { ...context, ...details });
    },
  };
}
