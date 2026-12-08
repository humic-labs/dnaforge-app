import type {
  AgentCapabilityDiscoveryRequest,
  AgentCapabilityMutationResult,
  AgentCapabilityRecordRemovalRequest,
  AgentCapabilitySelection,
  AgentCapabilitySelectionResult,
  AgentCapabilitySnapshot,
  AgentConversationForkRequest,
  AgentConversationForkResult,
  AgentManagedExtensionsListRequest,
  AgentManagedExtensionsSnapshot,
  AgentManagedSkillEnabledRequest,
  AgentManagedSkillImportRequest,
  AgentManagedSkillSaveRequest,
  AgentProviderSkillEnabledRequest,
  AgentSkillCatalogBrowseRequest,
  AgentSkillCatalogBrowseResult,
  AgentSkillCatalogInstallRequest,
  AgentSkillCatalogInstallResult,
  AgentSkillCatalogReviewRequest,
  AgentSkillCatalogReviewResult,
  AgentSkillInspectionRequest,
  AgentSkillInspectionResult,
  AgentSkillPackSummary,
} from '../agent-capability-controls';
import { defineGroup, invoke } from './contract';

export const agentCapabilitiesContract = defineGroup('agentCapabilities', {
  discover: invoke<[request: AgentCapabilityDiscoveryRequest], AgentCapabilitySnapshot>(),
  resolve: invoke<[selection: AgentCapabilitySelection], AgentCapabilitySelectionResult>(),
  inspectSkill: invoke<[request: AgentSkillInspectionRequest], AgentSkillInspectionResult>(),
  forkConversation: invoke<[request: AgentConversationForkRequest], AgentConversationForkResult>(),
  listManaged: invoke<
    [request: AgentManagedExtensionsListRequest],
    AgentManagedExtensionsSnapshot
  >(),
  saveSkill: invoke<[request: AgentManagedSkillSaveRequest], AgentCapabilityMutationResult>(),
  importSkill: invoke<[request: AgentManagedSkillImportRequest], AgentCapabilityMutationResult>(),
  setSkillEnabled: invoke<
    [request: AgentManagedSkillEnabledRequest],
    AgentCapabilityMutationResult
  >(),
  setProviderSkillEnabled: invoke<
    [request: AgentProviderSkillEnabledRequest],
    AgentCapabilityMutationResult
  >(),
  listSkillPacks: invoke<[], AgentSkillPackSummary[]>(),
  browseSkillPack: invoke<
    [request: AgentSkillCatalogBrowseRequest],
    AgentSkillCatalogBrowseResult
  >(),
  reviewCatalogSkill: invoke<
    [request: AgentSkillCatalogReviewRequest],
    AgentSkillCatalogReviewResult
  >(),
  installCatalogSkill: invoke<
    [request: AgentSkillCatalogInstallRequest],
    AgentSkillCatalogInstallResult
  >(),
  removeSkill: invoke<
    [request: AgentCapabilityRecordRemovalRequest],
    AgentCapabilityMutationResult
  >(),
});
