export interface ProductionDomActivationTarget {
  readonly tabType: 'sequence';
  readonly entityId: string;
  readonly visibleTabLabel: string;
  readonly surfaceTestId: 'sequence-loaded';
}

export interface ProductionDomActivationTabObservation {
  readonly tabId: string | null;
  readonly tabType: string | null;
  readonly tabLabel: string | null;
  readonly contentTestId: string | null;
  readonly contentAttached: boolean;
  readonly contentVisible: boolean;
  readonly surfaceReady: boolean;
  readonly visibleDocumentLabel: string | null;
  readonly matched: boolean;
}

export interface ProductionDomActivationObservation {
  readonly matched: boolean;
  readonly activeTabs: readonly ProductionDomActivationTabObservation[];
}

export interface ProductionDomEvaluationPage {
  evaluate(
    pageFunction: (target: ProductionDomActivationTarget) => ProductionDomActivationObservation,
    target: ProductionDomActivationTarget
  ): Promise<ProductionDomActivationObservation>;
}

export async function observeProductionDomActivation(
  page: ProductionDomEvaluationPage,
  target: ProductionDomActivationTarget
): Promise<ProductionDomActivationObservation> {
  return page.evaluate((target) => {
    const expectedContentTestId = `tab-content-container-${target.entityId}`;
    const activeTabs = Array.from(
      document.querySelectorAll<HTMLElement>('[role="tab"][aria-selected="true"]')
    ).map((tab): ProductionDomActivationTabObservation => {
      const tabId = tab.getAttribute('data-tab-id');
      const host = tabId ? document.getElementById(`tab-content-${tabId}`) : null;
      const surface = host?.querySelector(`[data-testid="${target.surfaceTestId}"]`) ?? null;
      const documentLabel = host?.querySelector('[data-testid="sequence-info-path"]') ?? null;
      const documentLabelStyle =
        documentLabel instanceof HTMLElement ? window.getComputedStyle(documentLabel) : null;
      const documentLabelRect =
        documentLabel instanceof HTMLElement ? documentLabel.getBoundingClientRect() : null;
      const documentLabelVisible =
        documentLabelStyle !== null &&
        documentLabelRect !== null &&
        documentLabelStyle.display !== 'none' &&
        documentLabelStyle.visibility !== 'hidden' &&
        Number(documentLabelStyle.opacity || '1') > 0 &&
        documentLabelRect.width > 0 &&
        documentLabelRect.height > 0;
      const visibleDocumentLabel = documentLabelVisible
        ? (documentLabel?.getAttribute('title') ?? null)
        : null;
      const contentAttached =
        host?.closest('[data-testid="tab-portal-target"]') !== null && host?.isConnected === true;
      const contentStyle = host instanceof HTMLElement ? window.getComputedStyle(host) : null;
      const contentRect = host instanceof HTMLElement ? host.getBoundingClientRect() : null;
      const contentVisible =
        contentStyle !== null &&
        contentRect !== null &&
        contentStyle.display !== 'none' &&
        contentStyle.visibility !== 'hidden' &&
        Number(contentStyle.opacity || '1') > 0 &&
        contentRect.width > 0 &&
        contentRect.height > 0;
      const surfaceStyle = surface instanceof HTMLElement ? window.getComputedStyle(surface) : null;
      const surfaceRect = surface instanceof HTMLElement ? surface.getBoundingClientRect() : null;
      const surfaceReady =
        surfaceStyle !== null &&
        surfaceRect !== null &&
        surfaceStyle.display !== 'none' &&
        surfaceStyle.visibility !== 'hidden' &&
        Number(surfaceStyle.opacity || '1') > 0 &&
        surfaceRect.width > 0 &&
        surfaceRect.height > 0;
      const contentTestId = host?.getAttribute('data-testid') ?? null;
      const matched =
        tab.getAttribute('data-tab-type') === target.tabType &&
        tab.getAttribute('data-tab-label') === target.visibleTabLabel &&
        contentTestId === expectedContentTestId &&
        contentAttached &&
        contentVisible &&
        surfaceReady &&
        visibleDocumentLabel !== null;
      return {
        tabId,
        tabType: tab.getAttribute('data-tab-type'),
        tabLabel: tab.getAttribute('data-tab-label'),
        contentTestId,
        contentAttached,
        contentVisible,
        surfaceReady,
        visibleDocumentLabel,
        matched,
      };
    });
    return { matched: activeTabs.some((tab) => tab.matched), activeTabs };
  }, target);
}
