import { webcrypto } from 'node:crypto';
import { afterEach, beforeEach, vi } from 'vitest';
import { usePaperProtocolReviewStore } from '../../paper-protocol-review/store';
import { resetPdfTestControls } from '../pdf-test-controls';

function createState(numPages: number) {
  return {
    getDocumentInputs: [] as unknown[],
    detachedInputs: [] as Uint8Array[],
    sourceBytes: new Uint8Array([0x25, 0x50, 0x44, 0x46]) as Uint8Array | Promise<Uint8Array>,
    transferInput: false,
    pathnameHashReads: [] as string[],
    destroyCount: 0,
    workers: [] as Array<EventTarget & { terminate: ReturnType<typeof vi.fn> }>,
    pageNumbers: [] as number[],
    readPaths: [] as string[],
    numPages,
    renderedPages: [] as number[],
    readFailure: false,
    changed: null as null | ((...args: unknown[]) => void),
    textLayerRenderCount: 0,
    events: [] as Array<{ stage: string; generationId: string; citationId?: string }>,
  };
}

export let state = createState(2);

vi.mock('../telemetry', () => ({
  claimPdfRead: () => ({
    emit: (stage: string, generationId: string, _reason?: string, citationId?: string) => {
      state.events.push({ stage, generationId, citationId });
      return true;
    },
    cancel: () => {},
  }),
  subscribePdfRead: () => () => {},
}));

vi.mock('../../../platform', () => ({
  platform: () => ({
    on: (_channel: string, listener: (...args: unknown[]) => void) => {
      state.changed = listener;
      return () => {
        state.changed = null;
      };
    },
    fs: {
      readFile: async (path: string) => {
        state.readPaths.push(path);
        if (state.readFailure) throw new Error('Controlled source failure');
        return new Uint8Array(await state.sourceBytes);
      },
      sha256File: async (path: string) => {
        state.pathnameHashReads.push(path);
        return `sha256:${'a'.repeat(64)}`;
      },
      watchFile: async () => undefined,
      unwatchFile: async () => undefined,
    },
  }),
}));

vi.mock('pdfjs-dist/legacy/build/pdf.mjs', () => ({
  GlobalWorkerOptions: { workerPort: null },
  PDFWorker: { create: ({ port }: { port: unknown }) => ({ port, destroy: vi.fn() }) },
  TextLayer: class {
    cancel() {}
    async render() {
      state.textLayerRenderCount += 1;
    }
  },
  getDocument: (input: { data: Uint8Array<ArrayBuffer> }) => {
    state.getDocumentInputs.push({ data: new Uint8Array(input.data) });
    if (state.transferInput) {
      state.detachedInputs.push(input.data);
      structuredClone(input.data, { transfer: [input.data.buffer] });
    }
    return {
      destroy: async () => {
        state.destroyCount += 1;
      },
      promise: Promise.resolve({
        numPages: state.numPages,
        getPage: async (pageNumber: number) => {
          state.pageNumbers.push(pageNumber);
          return {
            getTextContent: async () => ({ items: [], styles: {}, lang: null }),
            getViewport: ({ scale }: { scale: number }) => ({
              height: 800 * scale,
              width: 600 * scale,
            }),
            render: () => {
              state.renderedPages.push(pageNumber);
              return { cancel() {}, promise: Promise.resolve() };
            },
          };
        },
      }),
    };
  },
}));

vi.mock('pdfjs-dist/legacy/build/pdf.worker.min.mjs?worker&inline', () => ({
  default: class PdfWorker extends EventTarget {
    terminate = vi.fn();
    constructor() {
      super();
      state.workers.push(this);
    }
  },
}));

export function installPdfTabRenderFixture(numPages: number) {
  beforeEach(() => {
    state = createState(numPages);
    vi.stubGlobal('crypto', webcrypto);
    usePaperProtocolReviewStore.setState({
      protocols: {},
      pdfs: {},
      pdfInstances: {},
      selectedStep: null,
      hoveredStep: null,
    });
    const canvas: { getContext(id: '2d'): CanvasRenderingContext2D | null } =
      HTMLCanvasElement.prototype;
    vi.spyOn(canvas, 'getContext').mockReturnValue({} as CanvasRenderingContext2D);
  });
  afterEach(() => {
    resetPdfTestControls();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
}
