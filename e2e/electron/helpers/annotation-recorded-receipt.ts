import { randomUUID } from 'node:crypto';
import type { AnnotationFeature } from '@waypoint/api-client';
import { annotationInputRevision } from '../../../apps/desktop/src/features/sequence/annotation-input-revision';

export async function recordedAnnotationReceipt(
  options: {
    request?: { sequence: string; linear: boolean };
    features?: AnnotationFeature[];
  } = {}
) {
  const request = options.request ?? { sequence: 'ACGT', linear: true };
  return {
    schema_version: 1,
    run_id: randomUUID(),
    tool: { name: 'dnaforge-annotation', version: '0.1.0' },
    outcome: 'succeeded',
    started_at: '2026-09-09T12:00:00+00:00',
    finished_at: '2026-09-09T12:01:00+00:00',
    input: {
      path: '/reported/input.fasta',
      sequence_id: 'outside-pipeline-sample',
      sequence_length: request.sequence.length,
      revision: await annotationInputRevision(request),
    },
    output: { format: 'json', path: '/reported/output.json' },
    request,
    runtime: {
      data_dir: '/reported/references',
      executables: {
        blastn: '/reported/blastn',
        diamond: '/reported/diamond',
        cmscan: '/reported/cmscan',
      },
      temp_dir: null,
      threads: 1,
      database_config: null,
    },
    reference_data: { manifest: '/reported/databases.yml', versions: { custom: null } },
    result: {
      features: options.features ?? [],
      sequence_length: request.sequence.length,
      error: null,
    },
  };
}
