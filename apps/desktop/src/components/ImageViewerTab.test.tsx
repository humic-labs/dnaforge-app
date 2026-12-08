// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { URL as FileURL } from 'node:url';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { stageLiteralOpenSnapshot } from '../features/document-opening/literal-open-snapshot';
import { ImageViewerTab } from './ImageViewerTab';

afterEach(() => {
  cleanup();
});

const readFileBoundedMock = vi.fn();

vi.mock('../platform', () => ({
  platform: vi.fn(() => ({
    fs: {
      readFileBounded: readFileBoundedMock,
      readTextFile: vi.fn().mockResolvedValue(''),
      writeTextFile: vi.fn().mockResolvedValue(undefined),
      readDir: vi.fn().mockResolvedValue([]),
      mkdir: vi.fn().mockResolvedValue(undefined),
      stat: vi.fn().mockResolvedValue({ size: 0, isFile: true, isDirectory: false, mtime: 0 }),
      exists: vi.fn().mockResolvedValue(false),
      rename: vi.fn().mockResolvedValue(undefined),
    },
  })),
  initPlatform: vi.fn().mockResolvedValue(undefined),
}));

function finishImageLoad(image: HTMLImageElement) {
  Object.defineProperties(image, {
    naturalWidth: { value: 24 },
    naturalHeight: { value: 24 },
  });
  fireEvent.load(image);
}

describe('ImageViewerTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    readFileBoundedMock.mockResolvedValue(new Uint8Array([0x89, 0x50, 0x4e, 0x47]));
    globalThis.URL.createObjectURL = vi.fn(() => 'blob:mock-image');
    globalThis.URL.revokeObjectURL = vi.fn();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('loading path (DNA — Blob URL, not file://)', () => {
    it('reads the file bytes over IPC and renders a same-origin blob URL', async () => {
      render(<ImageViewerTab filePath="/path/to/figure.png" />);

      await waitFor(() => {
        const img = screen.getByRole('img') as HTMLImageElement;
        expect(img.getAttribute('src')).toBe('blob:mock-image');
      });
      expect(readFileBoundedMock).toHaveBeenCalledWith('/path/to/figure.png', 256 * 1024 * 1024);
      expect(URL.createObjectURL).toHaveBeenCalled();
    });

    it('uses the admitted image bytes even if the source vanishes before mounting', async () => {
      const path = '/path/to/admitted.png';
      const bytes = new Uint8Array(
        readFileSync(new FileURL('../../../../test-fixtures/images/sample.png', import.meta.url))
      );
      stageLiteralOpenSnapshot(path, { kind: 'image', bytes });
      readFileBoundedMock.mockRejectedValue(new Error('ENOENT'));

      render(<ImageViewerTab filePath={path} />);

      const image = await screen.findByTestId<HTMLImageElement>('image-viewer-img');
      finishImageLoad(image);
      expect(screen.getByText('24 × 24')).toBeVisible();
      expect(readFileBoundedMock).not.toHaveBeenCalled();
      expect(URL.createObjectURL).toHaveBeenCalledWith(
        expect.objectContaining({ size: bytes.byteLength, type: 'image/png' })
      );
    });

    it('surfaces a read error instead of a broken image', async () => {
      readFileBoundedMock.mockRejectedValueOnce(new Error('EACCES'));
      render(<ImageViewerTab filePath="/path/to/locked.png" />);
      await waitFor(() => {
        expect(screen.getByText('Failed to load image')).toBeInTheDocument();
      });
    });

    it('revokes the blob URL on path change and on unmount (no object-URL leak)', async () => {
      let n = 0;
      (URL.createObjectURL as ReturnType<typeof vi.fn>).mockImplementation(
        () => `blob:mock-${++n}`
      );

      const { rerender, unmount } = render(<ImageViewerTab filePath="/a.png" />);
      await waitFor(() => expect(screen.getByRole('img').getAttribute('src')).toBe('blob:mock-1'));

      rerender(<ImageViewerTab filePath="/b.png" />);
      await waitFor(() => expect(screen.getByRole('img').getAttribute('src')).toBe('blob:mock-2'));
      expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-1');

      unmount();
      expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:mock-2');
    });
  });

  describe('browser mode (mock image)', () => {
    it('shows filename in header', async () => {
      render(<ImageViewerTab filePath="/path/to/photo.jpg" />);

      expect(
        await screen.findByText('photo.jpg', undefined, { timeout: 2000 })
      ).toBeInTheDocument();
    });

    it('renders image element', async () => {
      render(<ImageViewerTab filePath="/path/to/image.png" />);

      await waitFor(
        () => {
          const img = screen.getByRole('img');
          expect(img).toBeInTheDocument();
          expect(img).toHaveAttribute('alt', 'image.png');
        },
        { timeout: 2000 }
      );
    });
  });

  describe('zoom controls', () => {
    const presets = ['Fit', '25%', '50%', '100%', '200%'];

    function expectZoom(active: string) {
      const selected = presets.filter((name) =>
        screen.getByRole('button', { name }).classList.contains('bg-accent/10')
      );
      expect(selected).toEqual([active]);
      expect(
        screen.getByText(active === 'Fit' ? /Double-click for 100%/ : /Drag to pan/)
      ).toBeInTheDocument();
    }

    it('selects each preset and steps between percentage levels with the toolbar', async () => {
      render(<ImageViewerTab filePath="/path/to/image.png" />);
      const image = await screen.findByRole<HTMLImageElement>('img', undefined, { timeout: 2000 });
      expect(screen.getByTitle('Zoom out')).toBeDisabled();
      finishImageLoad(image);
      expectZoom('Fit');
      for (const name of presets) {
        fireEvent.click(screen.getByRole('button', { name }));
        expectZoom(name);
      }
      fireEvent.click(screen.getByTitle('Zoom in'));
      expectZoom('200%');
      for (const name of ['100%', '50%', '25%', '25%']) {
        fireEvent.click(screen.getByTitle('Zoom out'));
        expectZoom(name);
      }
      fireEvent.click(screen.getByTitle('Zoom in'));
      expectZoom('50%');
    });

    it('double-clicks from Fit to 100% and from each percentage level back to Fit', async () => {
      render(<ImageViewerTab filePath="/path/to/image.png" />);
      const image = await screen.findByRole('img', undefined, { timeout: 2000 });
      const container = image.parentElement!;
      expect(container).toBeInTheDocument();
      expectZoom('Fit');
      fireEvent.doubleClick(container);
      expectZoom('100%');
      fireEvent.doubleClick(container);
      expectZoom('Fit');
      for (const name of presets.slice(1)) {
        fireEvent.click(screen.getByRole('button', { name }));
        fireEvent.doubleClick(container);
        expectZoom('Fit');
      }
    });
  });

  describe('copy path functionality', () => {
    it('has copy path button', async () => {
      render(<ImageViewerTab filePath="/path/to/image.png" />);

      expect(
        await screen.findByText('Copy Path', undefined, { timeout: 2000 })
      ).toBeInTheDocument();
    });

    it('copies path to clipboard when clicked', async () => {
      const writeTextMock = vi.fn().mockResolvedValue(undefined);
      Object.assign(navigator, {
        clipboard: { writeText: writeTextMock },
      });

      render(<ImageViewerTab filePath="/path/to/myimage.png" />);

      expect(
        await screen.findByText('Copy Path', undefined, { timeout: 2000 })
      ).toBeInTheDocument();

      fireEvent.click(screen.getByText('Copy Path'));

      await waitFor(() => {
        expect(writeTextMock).toHaveBeenCalledWith('/path/to/myimage.png');
      });
    });
  });
});
