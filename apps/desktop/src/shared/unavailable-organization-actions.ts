import { workspaceSyncNotImplemented } from './workspace-sync-ipc';

function unavailable(action: string) {
  return async () => workspaceSyncNotImplemented(action);
}

export const unavailableOrganizationActions = {
  listOrganizations: unavailable('listOrganizations'),
  createOrganization: unavailable('createOrganization'),
  updateOrganization: unavailable('updateOrganization'),
  deleteOrganization: unavailable('deleteOrganization'),
  listOrganizationDirectory: unavailable('listOrganizationDirectory'),
  getOrganizationProvisioningStatus: unavailable('getOrganizationProvisioningStatus'),
  openOrganizationProvisioningPortal: unavailable('openOrganizationProvisioningPortal'),
  setOrganizationProvisioningGroupRole: unavailable('setOrganizationProvisioningGroupRole'),
  listOrganizationAudit: unavailable('listOrganizationAudit'),
  inviteOrganizationMember: unavailable('inviteOrganizationMember'),
  resendOrganizationInvite: unavailable('resendOrganizationInvite'),
  revokeOrganizationInvite: unavailable('revokeOrganizationInvite'),
  changeOrganizationMemberRole: unavailable('changeOrganizationMemberRole'),
  removeOrganizationMember: unavailable('removeOrganizationMember'),
  transferOrganizationOwnership: unavailable('transferOrganizationOwnership'),
  prepareOrganizationRegistryClaim: unavailable('prepareOrganizationRegistryClaim'),
  claimOrganizationRegistryEntity: unavailable('claimOrganizationRegistryEntity'),
  listCachedOrganizationRegistries: unavailable('listCachedOrganizationRegistries'),
  getOrganizationRegistry: unavailable('getOrganizationRegistry'),
  getOrganizationRegistryRecordSyncStatus: unavailable('getOrganizationRegistryRecordSyncStatus'),
  getOrganizationRegistrySavedRecordReview: unavailable('getOrganizationRegistrySavedRecordReview'),
  resolveOrganizationRegistrySavedRecord: unavailable('resolveOrganizationRegistrySavedRecord'),
  getOrganizationRegistryRecordDetails: unavailable('getOrganizationRegistryRecordDetails'),
  syncOrganizationRegistry: unavailable('syncOrganizationRegistry'),
  mutateOrganizationRegistry: unavailable('mutateOrganizationRegistry'),
  configureOrganizationRegistry: unavailable('configureOrganizationRegistry'),
  getOrganizationRegistrySyncHealth: unavailable('getOrganizationRegistrySyncHealth'),
  getOrganizationDeletionImpact: unavailable('getOrganizationDeletionImpact'),
  resolveOrganizationRegistryConflict: unavailable('resolveOrganizationRegistryConflict'),
};
