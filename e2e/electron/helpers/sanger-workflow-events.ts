import { expect, type WorkflowCollector, type WorkflowEvent } from './native-workflow-telemetry';

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

const FIELD_KEYS = [
  'feature_area',
  'operation_id',
  'sanger_read_revision_id',
  'sanger_view_id',
  'viewport_operation_id',
  'sanger_stage',
  'sanger_origin',
  'sanger_classification',
  'sanger_reason',
  'sanger_started_at_ms',
  'sanger_parse_started_at_ms',
  'sanger_view_started_at_ms',
  'viewport_started_at_ms',
  'sanger_viewport_kind',
  'sanger_trace_available',
  'sanger_quality_available',
  'sanger_trace_visible',
  'sanger_quality_visible',
  'sanger_bases_visible',
  'occurred_at_ms',
];

const SDK_KEYS = new Set([
  'token',
  'distinct_id',
  '$device_id',
  '$session_id',
  '$window_id',
  '$lib',
  '$lib_version',
  '$geoip_disable',
  '$process_person_profile',
  '$time',
  '$insert_id',
  '$browser',
  '$browser_version',
  '$os',
  '$os_version',
  '$device_type',
  '$screen_height',
  '$screen_width',
  '$viewport_height',
  '$viewport_width',
  '$host',
  '$event_type',
  '$element_type',
  '$current_url',
  '$pathname',
  '$groups',
  'event_version',
  'screen_category',
  'app_version',
  'platform_family',
  'environment',
  'release_channel',
  'build_tag',
  'artifact_build_tag',
  'telemetry_mode',
  'beta_invite_id',
  'beta_cohort',
  'invite_batch',
  'app_session_id',
  'episode_correlation_id',
  'pseudonymous_install_id',
  'pseudonymous_attempt_id',
  'pseudonymous_download_id',
  'is_synthetic',
  'telemetry_canary_id',
  'telemetry_actor',
  'runtime_origin_class',
  'ci_run_id',
  'internal_operator',
  'identity_kind',
]);

const UUID_KEYS = new Set([
  'operation_id',
  'sanger_read_revision_id',
  'sanger_view_id',
  'viewport_operation_id',
]);

const CLOCK_KEYS = new Set([
  'sanger_started_at_ms',
  'sanger_parse_started_at_ms',
  'sanger_view_started_at_ms',
  'viewport_started_at_ms',
  'occurred_at_ms',
]);

const BOOLEAN_KEYS = new Set([
  'sanger_trace_available',
  'sanger_quality_available',
  'sanger_trace_visible',
  'sanger_quality_visible',
  'sanger_bases_visible',
]);

const ENUM_FIELDS: Record<string, readonly string[]> = {
  feature_area: ['file'],
  sanger_stage: [
    'read_requested',
    'parse_started',
    'parsed',
    'revision_ready',
    'scene_admitted',
    'first_viewport_presented',
    'read_refused',
    'read_failed',
    'read_cancelled',
    'read_superseded',
    'viewport_accepted',
    'viewport_presented',
    'viewport_refused',
    'viewport_failed',
    'viewport_cancelled',
    'viewport_superseded',
  ],
  sanger_origin: ['initial_read', 'local_reload', 'native_reload', 'attached_read', 'reopen'],
  sanger_classification: ['requested_ab1', 'decoded_ab1'],
  sanger_reason: [
    'source_unavailable',
    'decode',
    'scene',
    'renderer',
    'stale_revision',
    'closed',
    'superseded',
  ],
  sanger_viewport_kind: ['pan', 'zoom'],
};

export function properties(event: WorkflowEvent): Record<string, unknown> {
  if (!event.properties) throw new Error('SANGER_WIRE_PROPERTIES_REQUIRED');
  return event.properties;
}

export function sangerRows(collector: WorkflowCollector, after: number) {
  return collector.eventsSince(after).filter((event) => event.event === 'sanger_read_stage');
}

export function oneStage(events: WorkflowEvent[], stage: string) {
  const matches = events.filter((event) => event.properties?.sanger_stage === stage);
  expect(matches, `SANGER_NATIVE_${stage.toUpperCase()}_ONCE_REQUIRED`).toHaveLength(1);
  const row = matches[0];
  if (!row) throw new Error('SANGER_NATIVE_STAGE_REQUIRED');
  return properties(row);
}

export function closedWire(event: WorkflowEvent) {
  const value = properties(event);
  expect(value.event_version).toBe(1);
  for (const [key, item] of Object.entries(value)) {
    expect(FIELD_KEYS.includes(key) || SDK_KEYS.has(key), 'SANGER_WIRE_UNKNOWN_KEY').toBe(true);
    if (key === '$groups') {
      expect(item && typeof item === 'object' && !Array.isArray(item)).toBeTruthy();
      const groups = item as Record<string, unknown>;
      expect(Object.keys(groups)).toEqual(['organization']);
      expect(groups.organization).toMatch(UUID);
    } else {
      expect(
        item === null || ['string', 'number', 'boolean'].includes(typeof item),
        'SANGER_WIRE_NONSCALAR_VALUE'
      ).toBe(true);
    }
    if (UUID_KEYS.has(key)) expect(item).toMatch(UUID);
    if (CLOCK_KEYS.has(key)) {
      expect(typeof item).toBe('number');
      expect(Number.isFinite(item)).toBe(true);
      expect(item).toBeGreaterThanOrEqual(0);
    }
    if (BOOLEAN_KEYS.has(key)) expect(typeof item).toBe('boolean');
    if (ENUM_FIELDS[key]) expect(ENUM_FIELDS[key]).toContain(item);
  }
}
