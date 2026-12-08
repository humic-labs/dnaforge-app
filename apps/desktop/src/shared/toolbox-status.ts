import type {
  CapabilityStatusResponse,
  ComponentStatusResponse,
  ProgressInfo,
} from '@waypoint/api-client/models';

type PresentFields<T> = { [K in keyof T]: NonNullable<T[K]> };

export interface ToolboxComponent<Status extends string = string> extends Omit<
  PresentFields<ComponentStatusResponse>,
  'status' | 'progress'
> {
  status: Status;
  progress?: Required<ProgressInfo>;
}

export interface ToolboxCapability<
  Status extends string = string,
  Tier extends string = string,
> extends Omit<CapabilityStatusResponse, 'status' | 'tier' | 'components'> {
  status: Status;
  tier: Tier;
  components: ToolboxComponent<Status>[];
}
