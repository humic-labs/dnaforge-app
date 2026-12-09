import type {
  DirectApiTurnEvent,
  DirectApiTurnResult,
  DirectApiTurnStartRequest,
  DirectApiTurnStopRequest,
  DirectApiTurnStopResult,
} from '../direct-api-turn-ipc';
import { defineGroup, event, invoke } from './contract';

export const directApiTurnContract = defineGroup('directApiTurn', {
  startTurn: invoke<[request: DirectApiTurnStartRequest], DirectApiTurnResult>(),
  stopTurn: invoke<[request: DirectApiTurnStopRequest], DirectApiTurnStopResult>(),
  onTurnEvent: event<[event: DirectApiTurnEvent]>().channel('directApiTurn:turnEvent'),
});
