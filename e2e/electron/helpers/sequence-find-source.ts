import type { Page } from '@playwright/test';

type NativeProbe = {
  resolveSequenceDocumentIdForSource: (path: string) => Promise<string | null>;
  getLoadedSequences: () => {
    activeDocumentId: string | null;
    sequences: Array<{ documentId: string; length: number; circular: boolean; dirty: boolean }>;
  };
};
export async function sourceIdentity(page: Page, path: string, expected: string) {
  return page.evaluate(
    async ({ path, expected }) => {
      const runtime = window as Window & {
        __test?: NativeProbe;
        __sequenceViewerDiagnostics?: { assemblyDisplay: () => { sequence?: string } };
      };
      if (!runtime.__test || !runtime.__sequenceViewerDiagnostics)
        throw new Error('Actual source authority/readback is absent');
      const documentId = await runtime.__test.resolveSequenceDocumentIdForSource(path);
      const loaded = runtime.__test.getLoadedSequences();
      const source = loaded.sequences.find((sequence) => sequence.documentId === documentId);
      return {
        documentId,
        active: documentId !== null && loaded.activeDocumentId === documentId,
        length: source?.length,
        circular: source?.circular,
        dirty: source?.dirty,
        displayedSourceExact:
          runtime.__sequenceViewerDiagnostics.assemblyDisplay().sequence === expected,
      };
    },
    { path, expected }
  );
}

export async function sourceViewport(page: Page, start: number) {
  return page.evaluate((start) => {
    const diagnostics = (
      window as Window & {
        __sequenceViewerDiagnostics?: {
          viewportAnchor: () => {
            scrollTop: number;
            height: number;
            ackMatchesDisplayedLayout: boolean;
            presentationPending: boolean;
          };
          layoutGeometry: () => {
            rows: Array<{
              startPos: number;
              endPos: number;
              paintedBackground: { y: number; height: number };
            }>;
          };
        };
      }
    ).__sequenceViewerDiagnostics;
    const physical = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="sequence-scroll-container"]')
    ).find((element) => element.getBoundingClientRect().height > 0);
    if (!diagnostics || !physical) throw new Error('Actual current Wrap viewport is absent');
    const visibleRows = diagnostics
      .layoutGeometry()
      .rows.filter(
        (row) =>
          row.paintedBackground.y >= physical.scrollTop &&
          row.paintedBackground.y + row.paintedBackground.height <=
            physical.scrollTop + physical.clientHeight
      );
    const coverage = Array.from({ length: 18 }, (_, index) => ({
      position: start + index,
      visible: visibleRows.some(
        (row) => row.startPos <= start + index && row.endPos > start + index
      ),
    }));
    return {
      ...diagnostics.viewportAnchor(),
      physicalScrollTop: physical.scrollTop,
      physicalHeight: physical.clientHeight,
      visibleRows,
      coverage,
      currentMatchVisible: coverage.every((base) => base.visible),
    };
  }, start);
}
