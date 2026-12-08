import type { StaticMainSendChannel } from './ipc-channel-catalog.generated';

const genericEventsWithoutArguments = [
  'menu:check-for-updates',
  'menu:close-tab',
  'menu:explorer',
  'menu:open-files',
  'menu:import-files',
  'menu:import-folder',
  'menu:import-registry-records',
  'menu:new-chat',
  'menu:organizations',
  'menu:reopen-closed-tab',
  'menu:redo',
  'menu:search',
  'menu:settings',
  'menu:undo',
  'window:resize',
  'window:move',
] as const;

export type GenericEventWithoutArguments = (typeof genericEventsWithoutArguments)[number];

const genericMainSendChannels = [
  ...genericEventsWithoutArguments,
  'power:lifecycle',
  'sidecar:status',
  'window:frame-tab-navigation',
  'file-changed',
  'workspace:set-path',
  'update:available',
  'update:downloaded',
  'update:progress',
  'update:error',
  'update:no-update',
  'app:saveAll',
  'genome:sessionUpdated',
  'compute:jobTerminal',
] as const satisfies readonly StaticMainSendChannel[];

export type GenericMainSendChannel = (typeof genericMainSendChannels)[number];

const genericSubscriptions = new Set<string>(genericMainSendChannels);
export function isGenericMainSendChannel(channel: string): channel is GenericMainSendChannel {
  return genericSubscriptions.has(channel);
}
