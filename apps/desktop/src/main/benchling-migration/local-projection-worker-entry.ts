import { serveSingleWorkerRequest, type SingleWorkerReply } from '../single-request-worker';
import {
  runLocalProjectionWorkerJob,
  type LocalProjectionWorkerJob,
} from './local-projection-worker-job';

function project(job: LocalProjectionWorkerJob) {
  return { result: runLocalProjectionWorkerJob(job) };
}

export type LocalProjectionWorkerResponse = SingleWorkerReply<ReturnType<typeof project>>;

serveSingleWorkerRequest('Local projection', project);
