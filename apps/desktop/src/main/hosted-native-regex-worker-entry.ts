import { serveSingleWorkerRequest, type SingleWorkerReply } from './single-request-worker';
import {
  runHostedNativeRegexWorkerJob,
  type HostedNativeRegexWorkerJob,
} from './hosted-native-regex-worker-job';

function search(job: HostedNativeRegexWorkerJob) {
  return { result: runHostedNativeRegexWorkerJob(job) };
}

export type HostedNativeRegexWorkerResponse = SingleWorkerReply<ReturnType<typeof search>>;

serveSingleWorkerRequest('Hosted native regex', search);
