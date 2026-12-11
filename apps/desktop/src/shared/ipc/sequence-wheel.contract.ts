import type { NativeWheelMetadata } from '../sequence-wheel-ownership';
import { defineGroup, event, invoke } from './contract';

export const sequenceWheelContract = defineGroup('sequenceWheel', {
  lookupPrecision: invoke<[wallClock: number], boolean | null>(),
  onWheelMetadata: event<[packet: NativeWheelMetadata]>().channel('sequenceWheel:metadata'),
});
