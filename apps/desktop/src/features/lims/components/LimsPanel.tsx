import { MenuNativeSelect } from '@waypoint/ui-components';
import { useShallow } from 'zustand/react/shallow';
import { RegistryTemporalFilter } from './registry/RegistryTemporalFilter';
import { useEntityViewHistory } from '../../../services/recent-entity-views';
import { usePresentationListener } from '../../../presentation/PresentationSurface';
import {
  userMessage,
  userMessageWithValues,
  userMessageValue,
  toUserMessage,
} from '@waypoint/user-messages';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { ChevronRightIcon } from '../../../components/icons/glyphs';
import { openSettingsEntry } from '../../auth/public/registry-settings';
import { ExplorerAddButton } from '../../../components/ExplorerAddButton';
import {
  ExplorerAddPicker,
  type ExplorerEntityCreateRequest,
  type ExplorerEntityImportRequest,
} from '../../../components/ExplorerAddPicker';
import {
  type LimsIdScheme,
  type LimsRegistrationStatus,
  type LimsRegistryPreview,
  type LimsRegistrySort,
  type LimsRegistrySummary,
  type LimsRegistrySummaryPage,
  type LimsSchemaDefinitionView,
  type LimsRegistryDateFilter,
  type LimsQueryRegistrySummariesInput,
} from '@waypoint/scientific-artifacts/shared/lims';
import { safeFocus, scheduleFocus } from '../../../shared/utils/safeFocus';
import { platform } from '../../../platform';
import { useWorkspaceStore } from '../../../stores/workspaceStore';
import { useProjectEditFolders } from '../../workspace-loader/public/use-project-edit-folders';
import {
  getLimsIdSchemes,
  getLimsRegistryPreview,
  getLimsSchemas,
  queryLimsRegistrySummaries,
  resetLimsRegistry,
  seedLimsDemoDataset,
  seedLimsMockDemo,
  seedLimsPracticeDemo,
  seedLimsStarterRegistry,
} from '../operations';
import { isLimsEntityOpened, openLimsEntity } from '../open-entity';
import {
  emitLimsRegistrationChanged,
  subscribeLimsRegistryChanged,
} from '../register-open-sequence';
import { LimsImportWizard, type WorkbookReviewView } from './LimsImportWizard';
import { useLimsImportLaunchStore } from '../lims-import-launch-store';
import { useLimsImportSessionStore } from '../lims-import-session-store';
import {
  applyActiveLimsImport,
  applyLimsImportColumnMappings,
  cancelLimsWorkbookReview,
  chooseLimsImportDestination,
  chooseLimsImportType,
  closeLimsImportPlan,
  dismissLimsImportPlan,
  finishLimsWorkbookReview,
  gotoLimsWizardStep,
  importAllLimsWorkbookReviewTabs,
  openDroppedFileForLimsImport,
  openLimsScenarioReview,
  prepareLimsFileImport,
  prepareLimsPasteImport,
  registerLimsRegistryReloader,
  selectLimsWorkbookReviewTab,
  setLimsImportRecordsAccepted,
  startLimsImportSession,
  toggleLimsWorkbookReviewTabSelected,
  undoLastLimsImport,
} from '../lims-import-service';
import {
  type WorkbookReviewState,
  workbookAcceptedCount,
} from './workbook-review';
import {
  REGISTRY_GRID_BASE,
  REGISTRY_PAGE_SIZE,
  REGISTRY_SORT_OPTIONS,
  STATUS_FILTER_OPTIONS,
  registryColumnsForSchema,
  registryKindFilterChoices,
  type DevScenario,
  type RegistryColumnDef,
} from './registry/registry-columns';
import {
  observeRegistryPresentation,
  useLimsOverlayStore,
  type RegistryPresentationRequest,
} from '../lims-overlay-store';
import { useRegistryColumnResize } from './registry/useRegistryColumnResize';
import { RegistryFilterPopover } from './registry/RegistryFilterPopover';
import { RegistryFilters, type RegistryFilterFacet } from './registry/RegistryFilters';
import { RegistryCompactDrawer } from './registry/RegistryCompactDrawer';
import { RegistryClaimDialog } from './registry/RegistryClaimDialog';
import { RegistryPreviewPane } from './registry/RegistryPreviewPane';
import { OrganizationRegistryPreviewPane } from './registry/OrganizationRegistryPreviewPane';
import { useOrganizationRegistry } from './registry/useOrganizationRegistry';
import { useActionablePendingRefs } from '../use-actionable-pending-refs';
import { OriginalProviderSourceDialog } from './registry/OriginalProviderSourceDialog';
import { RegistryOverlayTable } from './registry/RegistryOverlayTable';
import {
  OrganizationRegistryTable,
  organizationRegistryRecords,
  RegistryScopeControls,
  type OrganizationRegistryRecord,
} from './registry/RegistryScopeSurface';
import { RegistryCreateDestinationDialog } from './RegistryCreateDestinationDialog';
import { registerWorkspaceDisplayParticipant } from '../../../services/workspace-display-participants';

function reviewToJob(review: WorkbookReviewState | null): WorkbookReviewView | undefined {
  if (!review) return undefined;
  return {
    fileName: review.fileName,
    kind: review.kind,
    phase: review.phase,
    activeSheet: review.activeSheet,
    activeGrid: review.gridPreviews[review.activeSheet],
    tabs: review.tabs.map((tab) => ({
      sheetName: tab.sheetName,
      verdict: tab.verdict,
      rowCount: tab.rowCount,
      selected: tab.selected,
      planError: tab.planError,
      outcome: tab.outcome,
    })),
  };
}

declare const __DEV_WP_ASSETS_PATH__: string;

interface LimsPanelProps {
  onHide?: () => void;
  onCreateEntity?: (request: ExplorerEntityCreateRequest) => void;
  onImportEntity?: (request: ExplorerEntityImportRequest) => void;
  onImportProject?: () => void;
  onImportProjectWithAgent?: () => void;
  onMigrateFromBenchling?: () => void;
}

function searchRegistryClaimRecords(search: string): Promise<LimsRegistrySummaryPage> {
  return queryLimsRegistrySummaries({
    search,
    limit: REGISTRY_PAGE_SIZE,
    offset: 0,
    includeArchived: false,
  });
}

export function LimsPanel({
  onHide,
  onCreateEntity,
  onImportEntity,
  onImportProject,
  onImportProjectWithAgent,
  onMigrateFromBenchling,
}: LimsPanelProps = {}) {
  const presentationEvents = usePresentationListener();

  const registryRequest = useLimsOverlayStore((state) => state.registryRequest);
  const consumeRegistryRequest = useLimsOverlayStore((state) => state.consumeRegistryRequest);
  const [seedingDemo, setSeedingDemo] = useState(false);
  const {
    message,
    messageTone,
    preview,
    workbookReview,
    wizardStep,
    chosenKind,
    destinationRoot,
    lastImportBatch,
    expandRegistrySignal,
    collapseRegistrySignal,
    setMessage,
    setMessageTone,
    setWizardStep,
    setLastImportBatch,
    setPreview,
  } = useLimsImportSessionStore(
    useShallow((state) => ({
      message: state.message,
      messageTone: state.messageTone,
      preview: state.preview,
      workbookReview: state.workbookReview,
      wizardStep: state.wizardStep,
      chosenKind: state.chosenKind,
      destinationRoot: state.destinationRoot,
      lastImportBatch: state.lastImportBatch,
      expandRegistrySignal: state.expandRegistrySignal,
      collapseRegistrySignal: state.collapseRegistrySignal,
      setMessage: state.setMessage,
      setMessageTone: state.setMessageTone,
      setWizardStep: state.setWizardStep,
      setLastImportBatch: state.setLastImportBatch,
      setPreview: state.setPreview,
    }))
  );

  const [idSchemes, setIdSchemes] = useState<LimsIdScheme[]>([]);
  const showDevScenarios = platform().runtime.getProfile().scenarioMutationAllowed;
  const [registrySearch, setRegistrySearch] = useState('');
  const [registryProjectIds, setRegistryProjectIds] = useState<number[]>([]);
  const [registryRemoteFilterProjectIds, setRegistryRemoteFilterProjectIds] = useState<string[]>(
    []
  );
  const [registryFiltersOpen, setRegistryFiltersOpen] = useState(false);

  const [registryTextFilters, setRegistryTextFilters] = useState<Record<string, string>>({});

  const [openFilterKey, setOpenFilterKey] = useState<string | null>(null);
  const [filterAnchor, setFilterAnchor] = useState<{ top: number; left: number } | null>(null);
  const [registryPage, setRegistryPage] = useState<LimsRegistrySummaryPage>({
    summaries: [],
    totalCount: 0,
    limit: 100,
    offset: 0,
  });
  const [registryPreview, setRegistryPreview] = useState<LimsRegistryPreview | null>(null);
  const viewedEntityId = registryPreview?.entity.id;
  const registryPreviewRef = useRef(registryPreview);
  registryPreviewRef.current = registryPreview;
  const [registryLoading, setRegistryLoading] = useState(false);
  const [registryLoadingMore, setRegistryLoadingMore] = useState(false);

  const [registryExpanded, setRegistryExpanded] = useState(false);

  const [sortMenuOpen, setSortMenuOpen] = useState(false);
  const [sortMenuPos, setSortMenuPos] = useState<{ top: number; right: number } | null>(null);
  const sortMenuRef = useRef<HTMLDivElement>(null);
  const sortTriggerRef = useRef<HTMLButtonElement>(null);
  const openSortMenu = useCallback(() => {
    const rect = sortTriggerRef.current?.getBoundingClientRect();
    if (rect) setSortMenuPos({ top: rect.bottom + 4, right: window.innerWidth - rect.right });
    setSortMenuOpen(true);
  }, []);

  const [registryOverlayMounted, setRegistryOverlayMounted] = useState(false);
  const [registryOverlayShown, setRegistryOverlayShown] = useState(false);
  useEffect(() => {
    if (viewedEntityId && registryOverlayShown)
      useEntityViewHistory.getState().recordView(viewedEntityId);
  }, [viewedEntityId, registryOverlayShown]);

  const [registryMorphRect, setRegistryMorphRect] = useState<{
    top: number;
    left: number;
    right: number;
    bottom: number;
  } | null>(null);

  const [registryMorphing, setRegistryMorphing] = useState(false);
  const registryActionTimersRef = useRef<Set<number>>(new Set());

  const [registryCategoricalFilters, setRegistryCategoricalFilters] = useState<
    Record<string, string[]>
  >({});

  const [registryUpdatedFilter, setRegistryUpdatedFilter] = useState<{
    mode: 'before' | 'on' | 'after';
    date: string;
  } | null>(null);
  const [dateFilters, setDateFilters] = useState<LimsRegistryDateFilter[]>([]);
  const [dateSort, setDateSort] = useState<LimsQueryRegistrySummariesInput['dateSort']>();
  const [registrySort, setRegistrySort] = useState<LimsRegistrySort>('updated_desc');
  const [includeArchived, setIncludeArchived] = useState(false);
  const [registryReveal, setRegistryReveal] = useState<{
    entityId: string;
    archived: boolean;
  } | null>(null);
  const registryShowArchived = includeArchived || Boolean(registryReveal?.archived);
  const [limsSchemas, setLimsSchemas] = useState<LimsSchemaDefinitionView[]>([]);
  const [originalSourceDialog, setOriginalSourceDialog] = useState<{
    request: ComponentProps<typeof OriginalProviderSourceDialog>['request'];
    label: string;
  } | null>(null);

  const registryReqRef = useRef(0);

  const registryPreviewReqRef = useRef(0);
  const registryPreviewPublishedReqRef = useRef(0);
  const pendingRegistryPresentationRef = useRef<{
    request: RegistryPresentationRequest;
    ready: boolean;
    previewGeneration: number;
    accountId?: string | null;
  } | null>(null);
  const registryWasExpandedRef = useRef(false);
  const registryPresentationMountRef = useRef(0);
  const cancelRegistryPresentation = useCallback(() => {
    registryPreviewReqRef.current += 1;
    const pending = pendingRegistryPresentationRef.current;
    if (!pending) return;
    pendingRegistryPresentationRef.current = null;
    observeRegistryPresentation(pending.request, { kind: 'cancelled' });
  }, []);
  const dismissRegistryPreview = useCallback(() => {
    cancelRegistryPresentation();
    setRegistryReveal(null);
    setRegistryPreview(null);
  }, [cancelRegistryPresentation]);
  useEffect(() => {
    const mount = ++registryPresentationMountRef.current;
    return () => {
      queueMicrotask(() => {
        if (registryPresentationMountRef.current === mount) cancelRegistryPresentation();
      });
    };
  }, [cancelRegistryPresentation]);
  const { registryColumnWidths, startRegistryColumnResize } = useRegistryColumnResize();
  const selectedSchemaKinds = registryCategoricalFilters.kind ?? [];
  const selectedTableSchema =
    selectedSchemaKinds.length === 1
      ? limsSchemas.find((schema) => schema.entityKind === selectedSchemaKinds[0])
      : undefined;
  const schemaId = selectedTableSchema?.schemaId;
  const activeDateSort = dateSort?.schemaId === schemaId ? dateSort : undefined;
  const activeDateFilters = useMemo(
    () => dateFilters.filter((filter) => filter.schemaId === schemaId),
    [dateFilters, schemaId]
  );
  function changeRegistrySort(sort: LimsRegistrySort) {
    setDateSort(undefined);
    setRegistrySort(sort);
  }
  const registryKindChoices = useMemo(
    () =>
      registryKindFilterChoices(
        registryPage.availableKinds ?? [],
        selectedSchemaKinds,
        limsSchemas
      ),
    [registryPage.availableKinds, selectedSchemaKinds, limsSchemas]
  );
  const registryColumns = useMemo(
    () => registryColumnsForSchema(selectedTableSchema, registryKindChoices),
    [registryKindChoices, selectedTableSchema]
  );

  const registryColTrack = (column: RegistryColumnDef) =>
    column.key === 'name'
      ? registryColumnWidths['name'] != null
        ? `${registryColumnWidths['name']}px`
        : 'minmax(120px, 480px)'
      : `${registryColumnWidths[column.key] ?? column.width}px`;

  const registryGridTemplateFull = registryColumns.map(registryColTrack).join(' ');
  const registryGridTemplateCollapsed = registryColumns
    .map((column) =>
      column.key === 'name' ? 'minmax(120px, 480px)' : column.key === 'registryId' ? '64px' : '0px'
    )
    .join(' ');
  const registryGridTemplate = registryOverlayShown
    ? registryGridTemplateFull
    : registryGridTemplateCollapsed;
  const registryGridColumnGap = registryOverlayShown ? '1rem' : '0px';

  const registryGridRowProps = (extra = ''): { className: string; style: CSSProperties } => ({
    className: `${REGISTRY_GRID_BASE} ${extra} ${
      registryMorphing ? 'transition-[grid-template-columns,column-gap] duration-200 ease-out' : ''
    }`,
    style: { gridTemplateColumns: registryGridTemplate, columnGap: registryGridColumnGap },
  });
  const folders = useWorkspaceStore((state) => state.folders);
  const registryOwningPaths = useMemo(
    () =>
      registryPage.summaries.flatMap((summary) => {
        const target = summary.representation.openTarget;
        return target?.kind === 'managed_sequence' ? [target.document.packageRoot] : [];
      }),
    [registryPage.summaries]
  );
  const projectEditFolders = useProjectEditFolders(registryOwningPaths);
  const {
    registryAccountId,
    registryScope,
    setRegistryScope,
    organizationRegistrySearch,
    setOrganizationRegistrySearch,
    registryOrganizations,
    selectedRegistryOrgId,
    organizationRegistry,
    organizationRegistryLoading,
    organizationRegistryError,
    registryClaimOpen,
    setRegistryClaimOpen,
    registryPlacementBusyId,
    registryProjects,
    registryRemoteProjectId,
    setRegistryRemoteProjectId,
    registryProject,
    selectedOrganizationRecordId,
    setSelectedOrganizationRecordId,
    visibleOrganizationDetails,
    organizationDetailsLoading,
    organizationDetailsError,
    organizationRecordOpening,
    refreshOrganizationRegistry,
    chooseRegistryOrganization,
    claimLocalRecords,
    addRegistryProjectPlacement,
    removeRegistryProjectPlacement,
    prepareRegistryClaim,
    openOrganizationRecord: openOrganizationRegistryRecord,
  } = useOrganizationRegistry({ setMessage, setMessageTone });
  useEffect(() => {
    setRegistryRemoteFilterProjectIds([]);
  }, [selectedRegistryOrgId]);
  const visibleRegistrySearch =
    registryScope === 'local' ? registrySearch : organizationRegistrySearch;
  const setVisibleRegistrySearch =
    registryScope === 'local' ? setRegistrySearch : setOrganizationRegistrySearch;
  const registryAddButtonRef = useRef<HTMLButtonElement>(null);
  const [registryAddPickerOpen, setRegistryAddPickerOpen] = useState(false);
  const [registryCreateRequest, setRegistryCreateRequest] =
    useState<ExplorerEntityCreateRequest | null>(null);

  const sharedImportLaunch = useLimsImportLaunchStore((state) => state.request);
  const consumeSharedImportLaunch = useLimsImportLaunchStore((state) => state.consume);
  const [draggingToImport, setDraggingToImport] = useState(false);
  const registrySearchRef = useRef<HTMLInputElement>(null);
  const registryRowRefs = useRef(new Map<string, HTMLDivElement>());
  const registryScrollRef = useRef<HTMLDivElement>(null);
  const filterPopoverRef = useRef<HTMLDivElement>(null);
  const registrySentinelRef = useRef<HTMLDivElement>(null);
  const registryPanelRef = useRef<HTMLDivElement>(null);
  const registryCompactScrollRef = useRef<HTMLDivElement>(null);
  const registryCompactSentinelRef = useRef<HTMLDivElement>(null);
  const loadMoreRegistryRef = useRef<() => void>(() => {});

  const measurePanelRect = useCallback(() => {
    const el = registryPanelRef.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return null;
    return {
      top: r.top,
      left: r.left,
      right: Math.max(0, window.innerWidth - r.right),
      bottom: Math.max(0, window.innerHeight - r.bottom),
    };
  }, []);

  const unconnected = useActionablePendingRefs();
  const [unconnectedOnly, setUnconnectedOnly] = useState(false);
  const unconnectedEntityIds = useMemo(
    () => new Set(unconnected.entityIds),
    [unconnected.entityIds]
  );

  const registryQueryFilters = useCallback(() => {
    const updatedMs = registryUpdatedFilter?.date
      ? new Date(`${registryUpdatedFilter.date}T00:00:00`).getTime()
      : undefined;
    const kinds = registryCategoricalFilters.kind ?? [];
    const statuses = registryCategoricalFilters.status ?? [];
    const organismTaxids = registryCategoricalFilters.organism ?? [];
    return {
      workspaceIds: registryProjectIds.length > 0 ? registryProjectIds : undefined,
      search: registrySearch.trim() || undefined,
      nameLike: registryTextFilters.name?.trim() || undefined,
      sequenceLike: registryTextFilters.sequence?.trim() || undefined,
      registryIdLike: registryTextFilters.registryId?.trim() || undefined,
      kinds: kinds.length > 0 ? kinds : undefined,
      registrationStatuses:
        statuses.length > 0 ? (statuses as LimsRegistrationStatus[]) : undefined,
      speciesTaxids: organismTaxids.length > 0 ? organismTaxids : undefined,
      updatedOn: registryUpdatedFilter?.mode === 'on' ? updatedMs : undefined,
      updatedAfter: registryUpdatedFilter?.mode === 'after' ? updatedMs : undefined,
      updatedBefore: registryUpdatedFilter?.mode === 'before' ? updatedMs : undefined,
      sort: registrySort,
      ...(activeDateSort ? { dateSort: activeDateSort } : {}),
      ...(activeDateFilters.length ? { dateFilters: activeDateFilters } : {}),
      includeArchived: registryShowArchived || undefined,
      ...(registryReveal
        ? { ids: [registryReveal.entityId] }
        : unconnectedOnly
          ? { ids: unconnected.entityIds }
          : {}),
    };
  }, [
    activeDateSort,
    activeDateFilters,
    registryProjectIds,
    registryTextFilters,
    registryCategoricalFilters,
    registrySearch,
    registryShowArchived,
    registrySort,
    registryUpdatedFilter,
    unconnectedOnly,
    unconnected.entityIds,
    registryReveal,
  ]);
  const currentRegistryQueryFilters = useRef(registryQueryFilters);
  currentRegistryQueryFilters.current = registryQueryFilters;

  const registryQueryKey = JSON.stringify(registryQueryFilters());
  const registryFilterGenerationRef = useRef(0);
  useEffect(() => {
    registryFilterGenerationRef.current += 1;
  }, [registryQueryKey]);
  useEffect(() => {
    if (!registryReveal) return;
    if (
      registrySearch.trim() ||
      Object.values(registryTextFilters).some((value) => value.trim()) ||
      Object.values(registryCategoricalFilters).some((values) => values.length) ||
      registryUpdatedFilter?.date ||
      activeDateFilters.length ||
      unconnectedOnly ||
      registryScope !== 'local'
    )
      setRegistryReveal(null);
  }, [
    registryReveal,
    activeDateFilters,
    registrySearch,
    registryTextFilters,
    registryCategoricalFilters,
    registryUpdatedFilter,
    unconnectedOnly,
    registryScope,
  ]);
  const clearRegistryFilters = useCallback(() => {
    setRegistryProjectIds([]);
    setRegistryReveal(null);
    setRegistrySearch('');
    setRegistryTextFilters({});
    setRegistryCategoricalFilters({});
    setRegistryUpdatedFilter(null);
    setDateFilters([]);
    setIncludeArchived(false);
    setRegistryRemoteFilterProjectIds([]);
    setOrganizationRegistrySearch('');
    setUnconnectedOnly(false);
    setOpenFilterKey(null);
  }, [setOrganizationRegistrySearch]);

  const getColumnTextFilter = (key: string): string => registryTextFilters[key] ?? '';
  const setColumnTextFilter = (key: string, value: string) =>
    setRegistryTextFilters((prev) => ({ ...prev, [key]: value }));
  const getColumnCategoricalFilter = (key: string): string[] =>
    registryCategoricalFilters[key] ?? [];
  const setColumnCategoricalFilter = (key: string, values: string[]) =>
    setRegistryCategoricalFilters((prev) => ({ ...prev, [key]: values }));

  const columnHasFilter = (key: string): boolean => {
    if (key.startsWith('field:')) return activeDateFilters.some((f) => f.fieldKey === key.slice(6));
    if (key === 'updated') return Boolean(registryUpdatedFilter?.date);
    if (key === 'kind' || key === 'status') {
      return getColumnCategoricalFilter(key).length > 0;
    }
    return getColumnTextFilter(key).trim() !== '';
  };

  const describeColumnFilter = (rawColumn: RegistryColumnDef): string => {
    const column = rawColumn;
    if (column.filter === 'schema-date') {
      const filter = activeDateFilters.find((item) => item.fieldKey === column.field?.key);
      return filter
        ? column.label + ' · ' + filter.mode + (filter.value ? ' ' + filter.value : '')
        : '';
    }
    if (column.filter === 'categorical') {
      const selected = getColumnCategoricalFilter(column.key);
      if (selected.length === 0) return '';
      return selected
        .map((value) => (column.options ?? []).find((o) => o.value === value)?.label ?? value)
        .join(', ');
    }
    if (column.filter === 'date' && registryUpdatedFilter?.date) {
      const when = new Date(`${registryUpdatedFilter.date}T00:00:00`);
      const formatted = Number.isNaN(when.getTime())
        ? registryUpdatedFilter.date
        : when.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
      return `${registryUpdatedFilter.mode} ${formatted}`;
    }
    return '';
  };

  const renderColumnFilterControl = (column: RegistryColumnDef) =>
    schemaId &&
    column.field &&
    (column.field.type === 'date' || column.field.type === 'datetime') ? (
      <RegistryTemporalFilter
        key={column.key}
        label={column.label}
        type={column.field.type}
        filter={activeDateFilters.find((filter) => filter.fieldKey === column.field?.key)}
        apply={(mode, value) => {
          const fieldKey = column.field!.key;
          setDateFilters((current) => [
            ...current.filter((f) => f.fieldKey !== fieldKey || f.schemaId !== schemaId),
            ...(mode ? [{ schemaId, fieldKey, mode, ...(value ? { value } : {}) }] : []),
          ]);
          setOpenFilterKey(null);
        }}
      />
    ) : (
      <RegistryFilterPopover
        column={column}
        getColumnCategoricalFilter={getColumnCategoricalFilter}
        setColumnCategoricalFilter={setColumnCategoricalFilter}
        registryUpdatedFilter={registryUpdatedFilter}
        setRegistryUpdatedFilter={setRegistryUpdatedFilter}
      />
    );

  const reloadRegistry = useCallback(
    async (beforePublish?: () => void): Promise<LimsRegistrySummaryPage | null> => {
      beforePublish?.();
      const reqId = ++registryReqRef.current;
      setRegistryLoading(true);
      try {
        const filters = currentRegistryQueryFilters.current();
        const page = await queryLimsRegistrySummaries({
          ...filters,
          limit: REGISTRY_PAGE_SIZE,
          offset: 0,
        });
        if (reqId !== registryReqRef.current) return null;
        const previewId = registryPreviewRef.current?.entity.id;
        let previewMatches = page.summaries.some((summary) => summary.id === previewId);

        if (previewId && !previewMatches && (!filters.ids || filters.ids.includes(previewId))) {
          const selectedPage = await queryLimsRegistrySummaries({
            ...filters,
            ids: [previewId],
            limit: 1,
            offset: 0,
          });
          previewMatches = selectedPage.summaries.some((summary) => summary.id === previewId);
        }
        if (reqId !== registryReqRef.current) return null;
        beforePublish?.();
        setRegistryPage(page);
        if (registryScrollRef.current) registryScrollRef.current.scrollTop = 0;
        setRegistryPreview((current) => {
          if (current?.entity.id !== previewId) return current;
          return previewMatches ? current : null;
        });
        return page;
      } finally {
        if (reqId === registryReqRef.current) setRegistryLoading(false);
      }
    },
    []
  );

  const loadMoreRegistry = useCallback(async () => {
    if (registryLoading || registryLoadingMore) return;
    if (registryPage.summaries.length >= registryPage.totalCount) return;
    const reqId = registryReqRef.current;
    setRegistryLoadingMore(true);
    try {
      const page = await queryLimsRegistrySummaries({
        ...currentRegistryQueryFilters.current(),
        limit: REGISTRY_PAGE_SIZE,
        offset: registryPage.summaries.length,
      });
      setRegistryPage((current) => {
        if (reqId !== registryReqRef.current) return current;
        const seen = new Set(current.summaries.map((summary) => summary.id));
        return {
          ...page,
          summaries: [
            ...current.summaries,
            ...page.summaries.filter((summary) => !seen.has(summary.id)),
          ],
        };
      });
    } finally {
      if (reqId === registryReqRef.current) setRegistryLoadingMore(false);
    }
  }, [
    registryLoading,
    registryLoadingMore,
    registryPage.summaries.length,
    registryPage.totalCount,
  ]);

  useEffect(() => {
    loadMoreRegistryRef.current = () => {
      void loadMoreRegistry();
    };
  }, [loadMoreRegistry]);

  const registryHasMore = registryPage.summaries.length < registryPage.totalCount;

  const multiSheetTotalCount = workbookAcceptedCount({
    workbookReview,
    preview,
    idSchemes,
    limsSchemas,
  });

  useEffect(() => {
    const sentinel = registrySentinelRef.current;

    if (!sentinel || !registryOverlayMounted || !registryHasMore) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMoreRegistryRef.current();
      },
      { root: registryScrollRef.current ?? null, rootMargin: '200px' }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [registryOverlayMounted, registryHasMore]);

  useEffect(() => {
    void reloadRegistry();
  }, [reloadRegistry, registryQueryFilters]);

  useEffect(() => {
    let active = true;
    void getLimsSchemas()
      .then((schemas) => {
        if (active) setLimsSchemas(schemas);
      })
      .catch(() => {
        if (active) setLimsSchemas([]);
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (registryExpanded) {
      setRegistryOverlayMounted(true);
      const raf = requestAnimationFrame(() => setRegistryOverlayShown(true));
      return () => cancelAnimationFrame(raf);
    }
    setRegistryOverlayShown(false);

    const timer = window.setTimeout(() => setRegistryOverlayMounted(false), 260);
    return () => window.clearTimeout(timer);
  }, [registryExpanded]);

  useEffect(() => {
    if (!registryMorphing) return;
    const timer = window.setTimeout(() => setRegistryMorphing(false), 220);
    return () => window.clearTimeout(timer);
  }, [registryExpanded, registryMorphing]);

  useLayoutEffect(() => {
    useLimsOverlayStore.getState().setActive(registryExpanded || registryOverlayMounted);
  }, [registryExpanded, registryOverlayMounted]);
  useEffect(() => () => useLimsOverlayStore.getState().setActive(false), []);

  useEffect(() => {
    const sentinel = registryCompactSentinelRef.current;
    if (!sentinel || registryExpanded || registryOverlayMounted || !registryHasMore) return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMoreRegistryRef.current();
      },
      { root: registryCompactScrollRef.current ?? null, rootMargin: '200px' }
    );
    observer.observe(sentinel);
    return () => observer.disconnect();
  }, [registryExpanded, registryOverlayMounted, registryHasMore]);

  useEffect(() => {
    if (!openFilterKey) return;
    const activeKey = openFilterKey;
    const onDown = (event: MouseEvent) => {
      const target = event.target as Element | null;

      if (target?.closest('[data-testid^="lims-registry-filter-toggle-"]')) return;
      if (filterPopoverRef.current && !filterPopoverRef.current.contains(target as Node)) {
        setOpenFilterKey(null);
      }

      const activeColumn = registryColumns.find((c) => c.key === activeKey);
      if (
        activeColumn?.filter === 'text' &&
        !target?.closest('[data-testid^="lims-registry-filter-input-"]')
      ) {
        setColumnTextFilter(activeKey, '');
        setOpenFilterKey(null);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpenFilterKey(null);
    };
    document.addEventListener('mousedown', onDown);
    presentationEvents.add(document, 'keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      presentationEvents.remove(document, 'keydown', onKey);
    };
  }, [openFilterKey, registryColumns, presentationEvents]);

  useEffect(() => {
    if (!sortMenuOpen) return;
    const onDown = (event: MouseEvent) => {
      if (sortMenuRef.current && !sortMenuRef.current.contains(event.target as Node)) {
        setSortMenuOpen(false);
      }
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSortMenuOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    presentationEvents.add(document, 'keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      presentationEvents.remove(document, 'keydown', onKey);
    };
  }, [sortMenuOpen, presentationEvents]);

  useEffect(() => {
    if (!registryExpanded || preview) return;
    return scheduleFocus(registrySearchRef.current);
  }, [preview, registryExpanded]);

  useEffect(() => registerLimsRegistryReloader(reloadRegistry), [reloadRegistry]);

  const handledExpandSignalRef = useRef(expandRegistrySignal);
  useEffect(() => {
    if (expandRegistrySignal === handledExpandSignalRef.current) return;
    handledExpandSignalRef.current = expandRegistrySignal;
    setRegistryMorphRect(measurePanelRect());
    setRegistryExpanded(true);
  }, [expandRegistrySignal, measurePanelRect]);

  const handledCollapseSignalRef = useRef(collapseRegistrySignal);
  useEffect(() => {
    if (collapseRegistrySignal === handledCollapseSignalRef.current) return;
    handledCollapseSignalRef.current = collapseRegistrySignal;
    setRegistryExpanded(false);
  }, [collapseRegistrySignal]);

  const handleImportFile = useCallback(
    (file: File) => prepareLimsFileImport(file, limsSchemas),
    [limsSchemas]
  );

  const openPrimerCsvScenario = useCallback(async () => {
    const scenarios = await import('./lims-dev-scenarios');
    await openLimsScenarioReview(
      scenarios.PRIMER_CSV_SCENARIO_SOURCE_NAME,
      scenarios.PRIMER_CSV_SCENARIO_TEXT
    );
  }, []);

  const openMessyPrimerCsvScenario = useCallback(async () => {
    const scenarios = await import('./lims-dev-scenarios');
    await openLimsScenarioReview(
      scenarios.MESSY_PRIMER_CSV_SCENARIO_SOURCE_NAME,
      scenarios.MESSY_PRIMER_CSV_SCENARIO_TEXT
    );
  }, []);

  const startImport = useCallback((initialDestinationPath: string | null = null) => {
    startLimsImportSession(initialDestinationPath);
    void getLimsSchemas()
      .then(setLimsSchemas)
      .catch(() => {});
  }, []);

  const handleDroppedFileToOpen = useCallback((file: File) => {
    openDroppedFileForLimsImport(file);
    void getLimsSchemas()
      .then(setLimsSchemas)
      .catch(() => {});
  }, []);

  const chooseType = useCallback(
    (kind: Parameters<typeof chooseLimsImportType>[0]) => {
      chooseLimsImportType(kind, limsSchemas);
    },
    [limsSchemas]
  );

  useEffect(() => {
    if (!sharedImportLaunch) return;
    startImport(sharedImportLaunch.destinationPath);
    if (sharedImportLaunch.kind) chooseType(sharedImportLaunch.kind);
    consumeSharedImportLaunch(sharedImportLaunch.requestId);
  }, [chooseType, consumeSharedImportLaunch, sharedImportLaunch, startImport]);

  const reloadIdSchemes = useCallback(async () => {
    try {
      setIdSchemes(await getLimsIdSchemes());
    } catch {}
  }, []);

  useEffect(() => {
    if (preview) void reloadIdSchemes();
  }, [preview?.sourceName, reloadIdSchemes]);

  const scheduleRegistryAction = useCallback((callback: () => void, delayMs: number) => {
    let timer = 0;
    timer = window.setTimeout(() => {
      registryActionTimersRef.current.delete(timer);
      callback();
    }, delayMs);
    registryActionTimersRef.current.add(timer);
  }, []);

  useEffect(
    () => () => {
      for (const timer of registryActionTimersRef.current) window.clearTimeout(timer);
      registryActionTimersRef.current.clear();
    },
    []
  );

  const beginExpandMorph = useCallback(() => {
    setRegistryMorphRect(measurePanelRect());
    setRegistryMorphing(true);
  }, [measurePanelRect]);
  const expandRegistry = useCallback(() => {
    beginExpandMorph();
    setRegistryExpanded(true);
  }, [beginExpandMorph]);

  const selectOrganizationRecord = useCallback(
    (record: OrganizationRegistryRecord) => {
      setSelectedOrganizationRecordId(record.id);
      expandRegistry();
    },
    [expandRegistry]
  );

  const openOrganizationRecord = useCallback(
    (record?: OrganizationRegistryRecord) =>
      openOrganizationRegistryRecord(record, selectOrganizationRecord, () =>
        setRegistryExpanded(false)
      ),
    [openOrganizationRegistryRecord, selectOrganizationRecord]
  );

  const closeRegistryOverlay = useCallback(() => {
    setRegistryMorphing(true);
    setRegistryExpanded(false);
    scheduleRegistryAction(() => {
      safeFocus(document.querySelector<HTMLElement>('[data-testid="lims-registry-expand"]'));
    }, 0);
  }, [scheduleRegistryAction]);

  const focusRegistryRowAt = useCallback(
    (index: number) => {
      const row = registryPage.summaries[index];
      if (!row) return;
      safeFocus(registryRowRefs.current.get(row.id));
    },
    [registryPage.summaries]
  );

  const handleRegistrySearchKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLInputElement>) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        focusRegistryRowAt(0);
      }
    },
    [focusRegistryRowAt]
  );

  const loadDemoDataset = useCallback(async () => {
    setMessage(null);
    setLastImportBatch(null);
    setSeedingDemo(true);
    try {
      const result = await seedLimsDemoDataset({ actor: 'local-user', reset: true });
      setMessage(
        userMessageWithValues(
          'registry.notice.replaced-the-registry-with-the-demo-dataset-entities-links',
          {
            value0: userMessageValue(result.insertedEntities),
            value1: userMessageValue(result.insertedLinks),
          }
        )
      );
      emitLimsRegistrationChanged({ entityId: result.strainSummary.strain.id });
      await reloadRegistry();
    } catch (error) {
      setMessage(toUserMessage(error, 'registry.importFailed'));
    } finally {
      setSeedingDemo(false);
    }
  }, [reloadRegistry]);

  const loadMockPrimerDemo = useCallback(async () => {
    setMessage(null);
    setLastImportBatch(null);
    setSeedingDemo(true);
    try {
      const result = await seedLimsMockDemo({ actor: 'local-user', reset: true });
      setMessage(
        userMessageWithValues(
          'registry.notice.replaced-the-registry-with-the-mock-primer-demo-oligos-hero-links-to-puc19-and-s',
          { value0: userMessageValue(result.insertedOligos) }
        )
      );
      emitLimsRegistrationChanged({ entityId: result.plasmidId });
      await reloadRegistry();
    } catch (error) {
      setMessage(toUserMessage(error, 'registry.importFailed'));
    } finally {
      setSeedingDemo(false);
    }
  }, [reloadRegistry]);

  const loadPracticeDemo = useCallback(async () => {
    setMessage(null);
    setLastImportBatch(null);
    setSeedingDemo(true);
    try {
      const result = await seedLimsPracticeDemo({ actor: 'local-user', reset: true });
      setMessage(
        userMessageWithValues(
          'registry.notice.replaced-the-registry-with-the-practice-dataset-file-backed-synthetic-plasmids-p',
          {
            value0: userMessageValue(result.insertedPlasmids),
            value1: userMessageValue(result.insertedOligos),
            value2: userMessageValue(result.insertedGenomeEntities),
          }
        )
      );
      if (result.sampleEntityId) emitLimsRegistrationChanged({ entityId: result.sampleEntityId });
      await reloadRegistry();
    } catch (error) {
      setMessage(toUserMessage(error, 'registry.importFailed'));
    } finally {
      setSeedingDemo(false);
    }
  }, [reloadRegistry]);

  const loadStarterRegistry = useCallback(async () => {
    setMessage(null);
    setLastImportBatch(null);
    setSeedingDemo(true);
    try {
      const result = await seedLimsStarterRegistry({ actor: 'local-user', reset: true });
      setMessage(
        userMessageWithValues(
          'registry.notice.replaced-the-registry-with-the-starter-test-dataset-strains-genome-assemblies-16',
          {
            value0: userMessageValue(result.strainIds.length),
            value1: userMessageValue(result.genomeIds.length),
            value2: userMessageValue(result.oligoIds.length),
          }
        )
      );
      if (result.strainIds[0]) emitLimsRegistrationChanged({ entityId: result.strainIds[0] });
      await reloadRegistry();
    } catch (error) {
      setMessage(toUserMessage(error, 'registry.importFailed'));
    } finally {
      setSeedingDemo(false);
    }
  }, [reloadRegistry]);

  const clearRegistry = useCallback(async () => {
    setMessage(null);
    setLastImportBatch(null);
    setPreview(null);
    setSeedingDemo(true);
    try {
      await resetLimsRegistry();
      setMessage(userMessage('registry.notice.cleared-the-registry-default-schemas-were-kept'));

      emitLimsRegistrationChanged();
      await reloadRegistry();
    } catch (error) {
      setMessage(toUserMessage(error, 'registry.importFailed'));
    } finally {
      setSeedingDemo(false);
    }
  }, [reloadRegistry]);

  const DEV_SCENARIOS: DevScenario[] = [
    {
      id: 'demo',
      group: 'Load test database (replaces registry)',
      label: 'Demo demo dataset',
      run: loadDemoDataset,
    },
    {
      id: 'mock-primer-demo',
      group: 'Load test database (replaces registry)',
      label: 'Mock primer demo (~1,090 designed primers + pUC19/chrIV links)',
      run: loadMockPrimerDemo,
    },
    {
      id: 'practice-demo',
      group: 'Load test database (replaces registry)',
      label: 'Practice registry (~500 synthetic plasmids + primers, interleaved)',
      run: loadPracticeDemo,
    },
    {
      id: 'starter-registry',
      group: 'Load test database (replaces registry)',
      label: 'Starter strains & genomes (E. coli, S. cerevisiae + lineage)',
      run: loadStarterRegistry,
    },
    { id: 'clear-registry', group: 'Registry', label: 'Clear registry', run: clearRegistry },
    {
      id: 'primer-csv',
      group: 'Import scenarios (append)',
      label: 'Primer CSV',
      run: openPrimerCsvScenario,
    },
    {
      id: 'messy-primer-csv',
      group: 'Import scenarios (append)',
      label: 'Messy primer CSV',
      run: openMessyPrimerCsvScenario,
    },
  ];

  const selectRegistrySummary = useCallback(
    async (summary: LimsRegistrySummary) => {
      useLimsOverlayStore.getState().supersedeRegistryRequest();
      if (!registryExpanded) {
        beginExpandMorph();
        setRegistryExpanded(true);
      }
      const reqId = ++registryPreviewReqRef.current;
      const queryGeneration = registryFilterGenerationRef.current;
      const nextPreview = await getLimsRegistryPreview({ entityId: summary.id });
      if (
        reqId !== registryPreviewReqRef.current ||
        queryGeneration !== registryFilterGenerationRef.current
      ) {
        return;
      }
      registryPreviewPublishedReqRef.current = reqId;
      setRegistryPreview(nextPreview);
    },
    [beginExpandMorph, registryExpanded]
  );

  const organizationNavigationRef = useRef<{ id: number; accountId: string | null } | null>(null);
  useEffect(() => {
    if (!registryRequest?.organizationId) return;
    const navigation = organizationNavigationRef.current;
    if (
      navigation?.id === registryRequest.requestId &&
      navigation.accountId !== registryAccountId
    ) {
      consumeRegistryRequest(registryRequest.requestId);
      observeRegistryPresentation(registryRequest, { kind: 'cancelled' });
      setMessageTone('error');
      setMessage(
        userMessage(
          'registry.notice.the-account-changed-while-opening-this-registry-open-it-again-from-the-current-a'
        )
      );
      return;
    }
    if (navigation?.id !== registryRequest.requestId || registryScope === 'local') {
      organizationNavigationRef.current = {
        id: registryRequest.requestId,
        accountId: registryAccountId,
      };
      setRegistryScope('organization');
      chooseRegistryOrganization(registryRequest.organizationId);
      return;
    }
    if (organizationRegistryLoading) return;
    if (organizationRegistry?.orgId !== registryRequest.organizationId) {
      if (!organizationRegistryError) return;
      consumeRegistryRequest(registryRequest.requestId);
      observeRegistryPresentation(registryRequest, { kind: 'missing' });
      setMessageTone('error');
      setMessage(toUserMessage(organizationRegistryError, 'account.failed'));
      return;
    }
    const previous = pendingRegistryPresentationRef.current;
    if (previous) observeRegistryPresentation(previous.request, { kind: 'superseded' });
    pendingRegistryPresentationRef.current = {
      request: registryRequest,
      ready: true,
      previewGeneration: ++registryPreviewReqRef.current,
      accountId: registryAccountId,
    };
    consumeRegistryRequest(registryRequest.requestId);
    beginExpandMorph();
    setRegistryExpanded(true);
    setOrganizationRegistrySearch('');
    setRegistryRemoteFilterProjectIds([]);
    if (registryRequest.entityId) {
      const record = organizationRegistry.entities.find(
        (entity) => entity.id === registryRequest.entityId
      );
      setIncludeArchived(record?.archivedAt != null);
      setSelectedOrganizationRecordId(registryRequest.entityId);
    }
    if (registryRequest.action === 'claim') setRegistryClaimOpen(true);
  }, [
    registryRequest,
    registryAccountId,
    registryScope,
    organizationRegistry,
    organizationRegistryLoading,
    organizationRegistryError,
    selectedRegistryOrgId,
    chooseRegistryOrganization,
    setRegistryScope,
    consumeRegistryRequest,
    beginExpandMorph,
    setOrganizationRegistrySearch,
    setSelectedOrganizationRecordId,
  ]);

  useEffect(() => {
    if (!registryRequest || registryRequest.organizationId) return;
    if (pendingRegistryPresentationRef.current?.request === registryRequest) return;
    const previous = pendingRegistryPresentationRef.current;
    if (previous) observeRegistryPresentation(previous.request, { kind: 'superseded' });
    const reqId = ++registryPreviewReqRef.current;
    const pending = { request: registryRequest, ready: false, previewGeneration: reqId };
    pendingRegistryPresentationRef.current = pending;
    consumeRegistryRequest(registryRequest.requestId);
    beginExpandMorph();
    setRegistryExpanded(true);
    setRegistryScope('local');
    setMessage(null);
    clearRegistryFilters();
    if (!registryRequest.entityId) {
      setRegistrySearch(registryRequest.fallbackSearch);
      pending.ready = true;
      setRegistryPreview(null);
      return;
    }
    void getLimsRegistryPreview({ entityId: registryRequest.entityId })
      .then((nextPreview) => {
        if (reqId !== registryPreviewReqRef.current) {
          observeRegistryPresentation(registryRequest, { kind: 'superseded' });
          return;
        }
        const current = useLimsOverlayStore.getState().registryRequestResult;
        if (current?.requestId !== registryRequest.requestId || current.status !== 'pending')
          return;
        if (
          !nextPreview ||
          nextPreview.entity.id !== registryRequest.entityId ||
          nextPreview.summary.id !== registryRequest.entityId
        ) {
          pendingRegistryPresentationRef.current = null;
          setRegistryPreview(null);
          setRegistrySearch(registryRequest.fallbackSearch);
          setMessage(
            userMessageWithValues('registry.notice.couldn-t-find-in-the-registry', {
              value0: userMessageValue(registryRequest.fallbackSearch),
            })
          );
          setMessageTone('error');
          observeRegistryPresentation(registryRequest, { kind: 'mismatch' });
          return;
        }
        setRegistryReveal({
          entityId: nextPreview.entity.id,
          archived: nextPreview.summary.archived,
        });
        pending.ready = true;
        registryPreviewPublishedReqRef.current = reqId;
        setRegistryPreview(nextPreview);
      })
      .catch(() => {
        if (reqId !== registryPreviewReqRef.current) {
          observeRegistryPresentation(registryRequest, { kind: 'superseded' });
          return;
        }
        const current = useLimsOverlayStore.getState().registryRequestResult;
        if (current?.requestId !== registryRequest.requestId || current.status !== 'pending')
          return;
        pendingRegistryPresentationRef.current = null;
        setRegistryPreview(null);
        setRegistrySearch(registryRequest.fallbackSearch);
        setMessage(
          userMessageWithValues('registry.notice.couldn-t-find-in-the-registry', {
            value0: userMessageValue(registryRequest.fallbackSearch),
          })
        );
        setMessageTone('error');
        observeRegistryPresentation(registryRequest, { kind: 'missing' });
      });
  }, [beginExpandMorph, consumeRegistryRequest, registryRequest, clearRegistryFilters]);

  useLayoutEffect(() => {
    const wasExpanded = registryWasExpandedRef.current;
    registryWasExpandedRef.current = registryExpanded;
    if (wasExpanded && !registryExpanded) {
      if (registryReveal || pendingRegistryPresentationRef.current) dismissRegistryPreview();
      return;
    }
    const pending = pendingRegistryPresentationRef.current;
    if (
      !pending?.ready ||
      !registryExpanded ||
      !registryOverlayMounted ||
      !registryOverlayShown ||
      registryMorphing
    )
      return;
    const request = pending.request;
    const current = useLimsOverlayStore.getState().registryRequestResult;
    if (current?.requestId !== request.requestId || current.status !== 'pending') return;
    if (request.organizationId) {
      if (pending.accountId !== registryAccountId) {
        pendingRegistryPresentationRef.current = null;
        observeRegistryPresentation(request, { kind: 'cancelled' });
      } else if (
        registryScope !== 'local' &&
        organizationRegistry?.orgId === request.organizationId &&
        !organizationRegistryLoading
      ) {
        if (!request.entityId) {
          pendingRegistryPresentationRef.current = null;
          observeRegistryPresentation(request, { kind: 'search' });
        } else if (
          selectedOrganizationRecordId === request.entityId &&
          visibleOrganizationDetails?.entity.id === request.entityId
        ) {
          pendingRegistryPresentationRef.current = null;
          observeRegistryPresentation(request, { kind: 'record', entityId: request.entityId });
        } else if (!organizationDetailsLoading && organizationDetailsError) {
          pendingRegistryPresentationRef.current = null;
          observeRegistryPresentation(request, { kind: 'missing' });
        }
      }
      return;
    }
    if (registryScope !== 'local') return;
    if (
      request.entityId &&
      registryPreview?.entity.id === request.entityId &&
      registryPreviewReqRef.current === pending.previewGeneration &&
      registryPreviewPublishedReqRef.current === pending.previewGeneration
    ) {
      pendingRegistryPresentationRef.current = null;
      observeRegistryPresentation(request, { kind: 'record', entityId: request.entityId });
    } else if (
      !request.entityId &&
      registryPreview === null &&
      registrySearch === request.fallbackSearch
    ) {
      pendingRegistryPresentationRef.current = null;
      observeRegistryPresentation(request, { kind: 'search' });
    }
  }, [
    dismissRegistryPreview,
    registryReveal,
    registryExpanded,
    registryOverlayMounted,
    registryOverlayShown,
    registryMorphing,
    registryPreview,
    registryRequest,
    registryScope,
    registrySearch,
    registryAccountId,
    organizationRegistry,
    organizationRegistryLoading,
    organizationDetailsLoading,
    organizationDetailsError,
    selectedOrganizationRecordId,
    visibleOrganizationDetails,
  ]);

  const openRegistrySummary = useCallback(
    async (summary: LimsRegistrySummary, focus?: Parameters<typeof openLimsEntity>[0]['focus']) => {
      setMessage(null);
      const result = await openLimsEntity({
        entityId: summary.id,
        strategy: { kind: 'focused' },
        focus,
      });
      if (isLimsEntityOpened(result)) {
        setRegistryExpanded(false);
      } else if (result.status === 'not_found') {
        setRegistryPreview(null);
        await reloadRegistry();
      } else {
        setMessage(toUserMessage(result.message, 'registry.importFailed'));
      }
    },
    [reloadRegistry]
  );

  const refreshPreviewFor = useCallback(async (entityId: string, beforePublish?: () => void) => {
    const reqId = ++registryPreviewReqRef.current;
    const next = await getLimsRegistryPreview({ entityId });
    if (reqId !== registryPreviewReqRef.current) return;
    beforePublish?.();
    registryPreviewPublishedReqRef.current = reqId;
    setRegistryPreview(next);
  }, []);

  useEffect(
    () =>
      subscribeLimsRegistryChanged(() => {
        void reloadRegistry();
        const selectedId = registryPreviewRef.current?.entity.id;

        if (!selectedId || registryPreviewPublishedReqRef.current !== registryPreviewReqRef.current)
          return;
        void refreshPreviewFor(selectedId).catch((error: unknown) => {
          console.warn('[LIMS] Could not refresh the edited record preview:', error);
        });
      }),
    [reloadRegistry, refreshPreviewFor]
  );

  useEffect(
    () =>
      registerWorkspaceDisplayParticipant(async ({ assertCurrent }) => {
        const selectedEntityId = registryPreviewRef.current?.entity.id;

        let page: LimsRegistrySummaryPage | null = null;
        for (let attempt = 0; attempt < 3 && page === null; attempt += 1) {
          page = await reloadRegistry(assertCurrent);
        }
        if (!page) {
          throw new Error(
            'Registry reload was superseded before it could publish rebuilt records.'
          );
        }
        if (selectedEntityId && page.summaries.some((summary) => summary.id === selectedEntityId)) {
          await refreshPreviewFor(selectedEntityId, assertCurrent);
        }
      }),
    [refreshPreviewFor, reloadRegistry]
  );

  const handleRegistryRowKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>, summary: LimsRegistrySummary, index: number) => {
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        focusRegistryRowAt(Math.min(index + 1, registryPage.summaries.length - 1));
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        if (index <= 0) safeFocus(registrySearchRef.current);
        else focusRegistryRowAt(index - 1);
      } else if (event.key === 'Enter' || event.key === ' ') {
        event.preventDefault();
        void selectRegistrySummary(summary);
      }
    },
    [focusRegistryRowAt, registryPage.summaries.length, selectRegistrySummary]
  );

  const registryAddButton = (
    <ExplorerAddButton
      ref={registryAddButtonRef}
      data-testid="lims-registry-add-button"
      aria-haspopup="menu"
      aria-expanded={registryAddPickerOpen}
      onClick={() => setRegistryAddPickerOpen((open) => !open)}
    />
  );

  const beginRegistryCreate = (request: ExplorerEntityCreateRequest) => {
    setRegistryCreateRequest(request);
  };

  const scenarioFloat = showDevScenarios ? (
    <div
      data-testid="lims-dev-scenario-float"
      className="pointer-events-auto fixed bottom-4 left-14 z-[60] max-w-[220px]"
    >
      <MenuNativeSelect
        density="form"
        data-testid="lims-dev-scenario-picker"
        value=""
        disabled={seedingDemo}
        title="Load a development scenario into the registry (dev only)"
        onChange={(event) => {
          const scenario = DEV_SCENARIOS.find((s) => s.id === event.target.value);
          if (scenario) void scenario.run();
        }}
      >
        <option value="" disabled>
          {seedingDemo ? 'Loading…' : 'Load scenario…'}
        </option>
        {[...new Set(DEV_SCENARIOS.map((s) => s.group))].map((group) => (
          <optgroup key={group} label={group}>
            {DEV_SCENARIOS.filter((s) => s.group === group).map((s) => (
              <option key={s.id} value={s.id} data-testid={`lims-dev-scenario-${s.id}`}>
                {s.label}
              </option>
            ))}
          </optgroup>
        ))}
      </MenuNativeSelect>
    </div>
  ) : null;

  const messageBar = message ? (
    <div
      className={`flex items-center justify-between gap-3 border-b border-border bg-bg-muted px-4 py-2 text-xs ${
        messageTone === 'error' ? 'text-error' : 'text-success'
      }`}
    >
      <span data-testid="lims-message" className="min-w-0 truncate">
        {message}
      </span>
      {lastImportBatch && (
        <button
          type="button"
          data-testid="lims-undo-last-import"
          className="inline-flex h-7 flex-shrink-0 items-center rounded border border-border bg-bg px-2 text-[11px] font-medium text-fg-muted wp-interactive "
          onClick={() => void undoLastLimsImport()}
          title="Reverses the registry registration. A managed project copy of an imported sequence file intentionally stays on disk."
        >
          Undo registry registration
        </button>
      )}
    </div>
  ) : null;

  const selectedRegistryOrganization =
    registryOrganizations.find((organization) => organization.orgId === selectedRegistryOrgId) ??
    null;
  const organizationRecordFilters = {
    projectIds: registryRemoteFilterProjectIds,
    kinds: registryCategoricalFilters.kind,
    nameLike: registryTextFilters.name,
    registryIdLike: registryTextFilters.registryId,
    includeArchived: registryShowArchived,
  };
  const organizationKindCounts = new Map<string, number>();
  if (registryScope !== 'local' && organizationRegistry) {
    for (const record of organizationRegistryRecords(
      organizationRegistry,
      registryScope,
      registryProject,
      organizationRegistrySearch,
      { ...organizationRecordFilters, kinds: undefined }
    )) {
      organizationKindCounts.set(record.kind, (organizationKindCounts.get(record.kind) ?? 0) + 1);
    }
  }
  const registryFilterFacets: RegistryFilterFacet[] = [
    ...(registryOrganizations.length > 0 || registryScope !== 'local'
      ? [
          {
            key: 'registry',
            label: 'Registry',
            searchLabel: 'Search registries',
            single: true,
            context: true,
            defaultValue: 'local',
            options: [
              { value: 'local', label: 'On this computer' },
              ...registryOrganizations.map((organization) => ({
                value: organization.orgId,
                label: organization.displayName,
              })),
            ],
            selected: [registryScope === 'local' ? 'local' : (selectedRegistryOrgId ?? '')],
            onChange: (values: string[]) => {
              const value = values[0];
              setRegistryRemoteFilterProjectIds([]);
              if (value === 'local') setRegistryScope('local');
              else if (value) {
                chooseRegistryOrganization(value);
                setRegistryScope('organization');
              }
            },
          },
        ]
      : []),
    {
      key: 'project',
      label: 'Project',
      searchLabel: 'Search projects',
      options:
        registryScope === 'local'
          ? (registryPage.availableProjects ?? []).map((project) => ({
              value: String(project.workspaceId),
              label: project.name,
              count: project.count,
            }))
          : registryProjects.map((project) => ({
              value: project.remoteWorkspaceId,
              label: project.displayName,
            })),
      selected:
        registryScope === 'local' ? registryProjectIds.map(String) : registryRemoteFilterProjectIds,
      onChange: (values) =>
        registryScope === 'local'
          ? setRegistryProjectIds(values.map(Number))
          : setRegistryRemoteFilterProjectIds(values),
      description:
        registryScope === 'local'
          ? 'Records saved in any selected project.'
          : 'Records with a home or reference in any selected project.',
    },
    {
      key: 'kind',
      label: 'Entity type',
      searchLabel: 'Search entity types',
      options:
        registryScope === 'local'
          ? registryKindChoices
          : registryKindFilterChoices(
              [...organizationKindCounts].map(([kind, count]) => ({ kind, count })),
              selectedSchemaKinds,
              limsSchemas
            ),
      selected: getColumnCategoricalFilter('kind'),
      onChange: (values) => setColumnCategoricalFilter('kind', values),
    },
    ...(registryScope === 'local'
      ? [
          {
            key: 'status',
            label: 'Status',
            searchLabel: 'Search statuses',
            options: [...STATUS_FILTER_OPTIONS],
            selected: getColumnCategoricalFilter('status'),
            onChange: (values: string[]) => setColumnCategoricalFilter('status', values),
          },
        ]
      : []),
  ];
  const visibleOrganizationSelection =
    selectedOrganizationRecordId &&
    organizationRegistry &&
    organizationRegistryRecords(
      organizationRegistry,
      registryScope === 'local' ? 'organization' : registryScope,
      registryProject,
      organizationRegistrySearch,
      organizationRecordFilters
    ).some((record) => record.id === selectedOrganizationRecordId)
      ? selectedOrganizationRecordId
      : null;
  useEffect(() => {
    if (registryScope !== 'local' && selectedOrganizationRecordId && !visibleOrganizationSelection)
      setSelectedOrganizationRecordId(null);
  }, [
    registryScope,
    selectedOrganizationRecordId,
    visibleOrganizationSelection,
    setSelectedOrganizationRecordId,
  ]);
  const registryHasFilters =
    registryProjectIds.length > 0 ||
    registrySearch.trim() !== '' ||
    Object.values(registryTextFilters).some((value) => value.trim() !== '') ||
    Object.values(registryCategoricalFilters).some((values) => values.length > 0) ||
    Boolean(registryUpdatedFilter?.date) ||
    activeDateFilters.length > 0 ||
    unconnectedOnly;
  const registryScopeControls = (
    <RegistryFilters
      facets={registryFilterFacets}
      textFilters={registryTextFilters}
      onTextFilterChange={setColumnTextFilter}
      updatedFilter={registryScope === 'local' ? registryUpdatedFilter : undefined}
      onUpdatedFilterChange={registryScope === 'local' ? setRegistryUpdatedFilter : undefined}
      showArchived={registryShowArchived}
      onShowArchivedChange={(checked) => {
        setRegistryReveal(null);
        setIncludeArchived(checked);
      }}
      unresolvedOnly={registryScope === 'local' ? unconnectedOnly : undefined}
      unresolvedCount={unconnectedEntityIds.size}
      onUnresolvedChange={registryScope === 'local' ? setUnconnectedOnly : undefined}
      search={visibleRegistrySearch}
      onSearchChange={setVisibleRegistrySearch}
      onClearSearch={() => setVisibleRegistrySearch('')}
      onClearAll={clearRegistryFilters}
      open={registryFiltersOpen}
      onOpenChange={setRegistryFiltersOpen}
      actions={
        <RegistryScopeControls
          scope={registryScope}
          setScope={setRegistryScope}
          organizations={registryOrganizations}
          selectedOrgId={selectedRegistryOrgId}
          setSelectedOrgId={chooseRegistryOrganization}
          loading={organizationRegistryLoading}
          registry={organizationRegistry}
          projects={registryProjects}
          selectedProjectId={registryRemoteProjectId}
          setSelectedProjectId={setRegistryRemoteProjectId}
          onSync={() => {
            if (registryScope !== 'local') void refreshOrganizationRegistry(registryScope);
          }}
          onClaimLocal={
            selectedRegistryOrgId && organizationRegistry
              ? () => setRegistryClaimOpen(true)
              : undefined
          }
        />
      }
    />
  );

  return (
    <div
      ref={registryPanelRef}
      data-testid="lims-panel"
      tabIndex={-1}
      className="relative flex h-full min-h-0 flex-col bg-bg outline-none"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;

        if (sortMenuOpen || openFilterKey || registryFiltersOpen) return;
        if (registryExpanded || registryOverlayMounted) return;
        if (wizardStep !== null) return;
        event.preventDefault();
        onHide?.();
      }}
      onDragOver={(event) => {
        if (wizardStep !== null) return;
        if (!Array.from(event.dataTransfer.types).includes('Files')) return;
        event.preventDefault();
        setDraggingToImport(true);
      }}
      onDragLeave={(event) => {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setDraggingToImport(false);
      }}
      onDrop={(event) => {
        if (wizardStep !== null) return;
        event.preventDefault();
        setDraggingToImport(false);
        const file = event.dataTransfer.files?.[0];
        if (file) handleDroppedFileToOpen(file);
      }}
    >
      <ExplorerAddPicker
        open={registryAddPickerOpen}
        anchorRef={registryAddButtonRef}
        launchSource="registry"
        destinationLabel="project or folder"
        destinationPath={null}
        hasWorkspace={folders.some((folder) => !folder.pinned)}
        onRequestClose={() => setRegistryAddPickerOpen(false)}
        onCreateEntity={onCreateEntity ? beginRegistryCreate : undefined}
        onImportEntity={onImportEntity}
        onImportProject={onImportProject}
        onImportProjectWithAgent={onImportProjectWithAgent}
        onMigrateFromBenchling={onMigrateFromBenchling}
      />
      {registryCreateRequest ? (
        <RegistryCreateDestinationDialog
          request={registryCreateRequest}
          folders={folders}
          onCancel={() => setRegistryCreateRequest(null)}
          onConfirm={(request) => {
            setRegistryCreateRequest(null);
            onCreateEntity?.(request);
          }}
        />
      ) : null}
      {draggingToImport && (
        <div
          data-testid="lims-registry-drop-overlay"
          className="pointer-events-none absolute inset-0 z-[60] m-2 flex items-center justify-center rounded-lg border-4 border-dashed border-accent bg-accent/10 text-center text-sm font-semibold text-accent"
        >
          Drop a file to import into the registry
        </div>
      )}
      {!registryExpanded && !registryOverlayMounted && (
        <RegistryCompactDrawer
          registrySearch={visibleRegistrySearch}
          setRegistrySearch={setVisibleRegistrySearch}
          expandRegistry={expandRegistry}
          actionsMenu={registryScope === 'local' ? registryAddButton : null}
          scopeControls={registryScopeControls}
          alternateBody={
            registryScope === 'local' ? null : (
              <OrganizationRegistryTable
                scope={registryScope}
                organization={selectedRegistryOrganization}
                registry={organizationRegistry}
                search={organizationRegistrySearch}
                loading={organizationRegistryLoading}
                error={organizationRegistryError}
                project={registryProject}
                filters={organizationRecordFilters}
                compact
                placementBusyId={registryPlacementBusyId}
                onAddProjectPlacement={addRegistryProjectPlacement}
                onRemoveProjectPlacement={removeRegistryProjectPlacement}
                selectedEntityId={visibleOrganizationSelection}
                onSelectRecord={selectOrganizationRecord}
                onOpenRecord={(record) => void openOrganizationRecord(record)}
              />
            )
          }
          bottomInset={showDevScenarios}
          messageBar={messageBar}
          registryCompactScrollRef={registryCompactScrollRef}
          registryCompactSentinelRef={registryCompactSentinelRef}
          summaries={registryPage.summaries}
          filtered={registryHasFilters}
          selectRegistrySummary={selectRegistrySummary}
          openRegistrySummary={openRegistrySummary}
          registryLoading={registryLoading}
          registryHasMore={registryHasMore}
          registryLoadingMore={registryLoadingMore}
          unconnectedEntityIds={unconnectedEntityIds}
        />
      )}

      {(registryExpanded || registryOverlayMounted) && (
        <div
          data-testid="lims-registry-overlay"
          tabIndex={-1}
          onKeyDown={(event) => {
            if (event.key === 'Escape') {
              if (sortMenuOpen || registryFiltersOpen) return;
              event.preventDefault();

              if (openFilterKey) {
                setOpenFilterKey(null);
                return;
              }
              if (registryScope !== 'local' && selectedOrganizationRecordId) {
                setSelectedOrganizationRecordId(null);
                return;
              }
              if (registryPreview) {
                dismissRegistryPreview();
                return;
              }
              setRegistryExpanded(false);

              safeFocus(registryPanelRef.current);
            }
          }}
          className={`fixed z-30 flex min-h-0 flex-col overflow-hidden border-y border-border bg-bg shadow-xl transition-[top,left,right,bottom] duration-200 ease-out ${
            registryOverlayShown ? '' : 'pointer-events-none'
          }`}
          style={
            registryMorphRect
              ? {
                  top: registryMorphRect.top,
                  left: registryMorphRect.left,
                  bottom: registryMorphRect.bottom,
                  right: registryOverlayShown ? 0 : registryMorphRect.right,
                }
              : { top: 58, left: 48, right: 0, bottom: 0 }
          }
        >
          <div className="flex flex-nowrap items-center gap-2 overflow-hidden border-b border-border px-4 py-3">
            <button
              type="button"
              data-testid="lims-registry-collapse"
              title="Collapse to the compact registry"
              aria-label="Collapse registry"
              onClick={closeRegistryOverlay}
              className="inline-flex h-9 w-9 flex-shrink-0 items-center justify-center rounded border border-border text-fg-muted wp-interactive "
            >
              <ChevronRightIcon className="h-4 w-4 rotate-180" />
            </button>
            <input
              ref={registrySearchRef}
              value={visibleRegistrySearch}
              onChange={(event) => setVisibleRegistrySearch(event.target.value)}
              onKeyDown={registryScope === 'local' ? handleRegistrySearchKeyDown : undefined}
              data-testid="lims-registry-search"
              placeholder="Search registry"
              className="h-9 min-w-52 flex-1 rounded border border-border bg-bg px-3 text-sm text-fg outline-none focus:border-accent"
            />
            {registryScope === 'local' ? (
              <div ref={sortMenuRef} className="relative flex-shrink-0">
                <button
                  ref={sortTriggerRef}
                  type="button"
                  data-testid="lims-registry-sort"
                  aria-haspopup="listbox"
                  aria-expanded={sortMenuOpen}
                  aria-label="Sort registry"
                  onClick={() => (sortMenuOpen ? setSortMenuOpen(false) : openSortMenu())}
                  className="inline-flex h-9 items-center gap-1.5 rounded border border-border bg-bg px-2.5 text-xs font-medium text-fg outline-none wp-interactive focus:border-accent"
                >
                  <span>
                    {(activeDateSort
                      ? (registryColumns.find(
                          (column) => column.field?.key === activeDateSort.fieldKey
                        )?.label ?? activeDateSort.fieldKey) +
                        ' ' +
                        (activeDateSort.direction === 'asc' ? '↑' : '↓')
                      : REGISTRY_SORT_OPTIONS.find((option) => option.value === registrySort)
                          ?.label) ?? 'Sort'}
                  </span>
                  <svg
                    viewBox="0 0 10 6"
                    width="9"
                    height="6"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    aria-hidden
                    className={`flex-shrink-0 text-fg-subtle transition-transform ${
                      sortMenuOpen ? 'rotate-180' : ''
                    }`}
                  >
                    <path d="M1 1l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                </button>
                {sortMenuOpen && sortMenuPos && (
                  <div
                    role="listbox"
                    data-testid="lims-registry-sort-menu"
                    style={{ top: sortMenuPos.top, right: sortMenuPos.right }}
                    className="fixed z-[70] w-44 overflow-hidden rounded-md border border-border bg-bg py-1 shadow-lg"
                  >
                    {REGISTRY_SORT_OPTIONS.map((option) => (
                      <button
                        key={option.value}
                        type="button"
                        role="option"
                        aria-selected={option.value === registrySort}
                        data-testid={`lims-registry-sort-option-${option.value}`}
                        onClick={() => {
                          changeRegistrySort(option.value);
                          setSortMenuOpen(false);
                        }}
                        className={`flex w-full items-center px-3 py-1.5 text-left text-xs wp-interactive ${
                          option.value === registrySort ? 'font-medium text-accent' : 'text-fg'
                        }`}
                      >
                        {option.label}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            ) : null}
            {registryScope === 'local' ? registryAddButton : null}
            {registryScope === 'local' ? (
              <button
                type="button"
                onClick={() => {
                  closeRegistryOverlay();
                  onHide?.();
                  openSettingsEntry('registry');
                }}
                className="h-9 shrink-0 rounded border border-border px-3 text-xs font-medium text-fg wp-interactive"
              >
                Schemas
              </button>
            ) : null}
          </div>
          {registryScopeControls}
          {messageBar}
          {registryScope === 'local' ? (
            <div
              className={`grid min-h-0 flex-1 ${
                registryPreview ? 'grid-cols-[minmax(420px,1fr)_minmax(320px,38%)]' : 'grid-cols-1'
              }`}
            >
              <RegistryOverlayTable
                columns={registryColumns}
                filtered={registryHasFilters}
                hasPreview={Boolean(registryPreview)}
                selectedEntityId={registryPreview?.entity.id ?? null}
                registryGridRowProps={registryGridRowProps}
                registrySort={registrySort}
                setRegistrySort={changeRegistrySort}
                dateSort={activeDateSort}
                sortDateField={(fieldKey) => {
                  if (schemaId)
                    setDateSort({
                      schemaId,
                      fieldKey,
                      direction:
                        activeDateSort?.fieldKey === fieldKey && activeDateSort.direction === 'asc'
                          ? 'desc'
                          : 'asc',
                    });
                }}
                openFilterKey={openFilterKey}
                setOpenFilterKey={setOpenFilterKey}
                filterAnchor={filterAnchor}
                setFilterAnchor={setFilterAnchor}
                filterPopoverRef={filterPopoverRef}
                columnHasFilter={columnHasFilter}
                getColumnTextFilter={getColumnTextFilter}
                setColumnTextFilter={setColumnTextFilter}
                describeColumnFilter={describeColumnFilter}
                renderColumnFilterControl={renderColumnFilterControl}
                registryColumnWidths={registryColumnWidths}
                startRegistryColumnResize={startRegistryColumnResize}
                registryOverlayShown={registryOverlayShown}
                registryMorphing={registryMorphing}
                registryScrollRef={registryScrollRef}
                registryRowRefs={registryRowRefs}
                registrySentinelRef={registrySentinelRef}
                summaries={registryPage.summaries}
                selectRegistrySummary={selectRegistrySummary}
                openRegistrySummary={openRegistrySummary}
                handleRegistryRowKeyDown={handleRegistryRowKeyDown}
                registryLoading={registryLoading}
                registryHasMore={registryHasMore}
                registryLoadingMore={registryLoadingMore}
                totalCount={registryPage.totalCount}
                unconnectedEntityIds={unconnectedEntityIds}
                workspaceFolders={projectEditFolders}
              />
              {registryPreview && (
                <RegistryPreviewPane
                  onClose={dismissRegistryPreview}
                  registryPreview={registryPreview}
                  openRegistrySummary={openRegistrySummary}
                  onViewOriginalSource={setOriginalSourceDialog}
                  onMetadataSaved={async () => {
                    await refreshPreviewFor(registryPreview.entity.id);
                    await reloadRegistry();
                  }}
                  onClassificationApplied={async () => {
                    await refreshPreviewFor(registryPreview.entity.id);
                    await reloadRegistry();
                    emitLimsRegistrationChanged({ entityId: registryPreview.entity.id });
                  }}
                />
              )}
            </div>
          ) : (
            <div
              className={`grid min-h-0 flex-1 ${visibleOrganizationSelection ? 'grid-cols-[minmax(420px,1fr)_minmax(320px,38%)]' : 'grid-cols-1'}`}
            >
              <OrganizationRegistryTable
                scope={registryScope}
                organization={selectedRegistryOrganization}
                registry={organizationRegistry}
                search={organizationRegistrySearch}
                loading={organizationRegistryLoading}
                error={organizationRegistryError}
                project={registryProject}
                filters={organizationRecordFilters}
                placementBusyId={registryPlacementBusyId}
                onAddProjectPlacement={addRegistryProjectPlacement}
                onRemoveProjectPlacement={removeRegistryProjectPlacement}
                selectedEntityId={visibleOrganizationSelection}
                onSelectRecord={selectOrganizationRecord}
                onOpenRecord={(record) => void openOrganizationRecord(record)}
              />
              {visibleOrganizationSelection ? (
                <OrganizationRegistryPreviewPane
                  details={visibleOrganizationDetails}
                  loading={organizationDetailsLoading}
                  error={organizationDetailsError}
                  opening={organizationRecordOpening}
                  projects={registryProjects}
                  entities={organizationRegistry?.entities ?? []}
                  onOpen={() => void openOrganizationRecord()}
                />
              ) : null}
            </div>
          )}
        </div>
      )}

      {wizardStep && (
        <LimsImportWizard
          step={wizardStep}
          onGotoStep={(step) => void gotoLimsWizardStep(step)}
          schemas={limsSchemas}
          chosenKind={chosenKind}
          onChooseKind={chooseType}
          onFile={(file) => void handleImportFile(file)}
          onPasteImport={(text, hasHeader) => void prepareLimsPasteImport(text, hasHeader)}
          plan={preview}
          idSchemes={idSchemes}
          folders={folders}
          destinationRoot={destinationRoot}
          onChooseDestination={chooseLimsImportDestination}
          onColumnMappingsChange={applyLimsImportColumnMappings}
          onRecordAcceptedChange={(recordId, accepted) =>
            setLimsImportRecordsAccepted([recordId], accepted)
          }
          onRecordsAcceptedChange={setLimsImportRecordsAccepted}
          onApply={() => void applyActiveLimsImport()}
          onCancel={() => {
            if (useLimsImportSessionStore.getState().workbookReview) cancelLimsWorkbookReview();
            else void closeLimsImportPlan();
          }}
          onDone={() => {
            const review = useLimsImportSessionStore.getState().workbookReview;
            if (review?.phase === 'done') finishLimsWorkbookReview();
            else if (review) cancelLimsWorkbookReview();
            else dismissLimsImportPlan();
          }}
          job={reviewToJob(workbookReview)}
          onSelectTab={selectLimsWorkbookReviewTab}
          onToggleTabSelected={toggleLimsWorkbookReviewTabSelected}
          onImportAll={() => void importAllLimsWorkbookReviewTabs()}
          onNext={() => setWizardStep('review')}
          totalCount={multiSheetTotalCount}
        />
      )}
      {originalSourceDialog ? (
        <OriginalProviderSourceDialog
          request={originalSourceDialog.request}
          label={originalSourceDialog.label}
          onClose={() => setOriginalSourceDialog(null)}
        />
      ) : null}
      {registryClaimOpen && selectedRegistryOrganization && organizationRegistry ? (
        <RegistryClaimDialog
          key={`${registryAccountId}:${selectedRegistryOrganization.orgId}`}
          organizationName={selectedRegistryOrganization.displayName}
          localRecords={registryPage.summaries}
          searchRecords={searchRegistryClaimRecords}
          schemas={organizationRegistry.schemas}
          prepareClaim={prepareRegistryClaim}
          onConfirm={claimLocalRecords}
          onCancel={() => setRegistryClaimOpen(false)}
        />
      ) : null}
      {scenarioFloat}
    </div>
  );
}
