import type { RuntimeProvenance } from '../runtime-profile';
import { defineGroup, invoke } from './contract';

export const runtimeProvenanceContract = defineGroup('runtime', {
  getProvenance: invoke<[], RuntimeProvenance>(),
});
