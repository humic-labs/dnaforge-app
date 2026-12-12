/** @vitest-environment jsdom */
import { language as languageFacet } from '@codemirror/language';
import { editorView, editText } from '../test/fixtures/code-editor';
import { setMockFileContent } from '../test/platform-mocks';
import { documentLifecycle } from '../shared/document-lifecycle';

import { webcrypto } from 'node:crypto';
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, cleanup, act } from '@testing-library/react';
import '@testing-library/jest-dom/vitest';
import { TextViewerTab } from './TextViewerTab';
import * as platformModule from '../platform';
import { isBrowserOnly, isHostedBrowserRuntime } from '../utils/environment';

afterEach(() => {
  cleanup();
});

beforeAll(async () => {
  await platformModule.initPlatform();
});

function openTextFile() {
  render(<TextViewerTab filePath="/path/to/file.ts" />);
  return waitFor(() => expect(screen.queryByText('Loading file...')).not.toBeInTheDocument(), {
    timeout: 1000,
  });
}

function advanceEditorTimer() {
  return act(async () => {
    vi.advanceTimersByTime(400);
  });
}

async function openTextFileWithFakeTimers() {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  render(<TextViewerTab filePath="/path/to/file.ts" />);
  await advanceEditorTimer();
  await waitFor(() => expect(screen.queryByText('Loading file...')).not.toBeInTheDocument());
}

function openEditorAt(filePath: string) {
  render(<TextViewerTab filePath={filePath} />);
  return screen.findByRole('textbox', { name: /^Code editor for / }, { timeout: 1000 });
}

function modifyEditorText() {
  editText(screen.getByRole('textbox'), 'modified content');
}

describe('TextViewerTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setMockFileContent('/path/to/file.ts', 'const original = true;');
    vi.stubGlobal('crypto', webcrypto);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('loading state', () => {
    it('shows loading spinner initially', () => {
      render(<TextViewerTab filePath="/path/to/file.txt" />);

      expect(screen.getByText('Loading file...')).toBeInTheDocument();
    });
  });

  describe('browser mode (mock content)', () => {
    it('displays mock content in browser mode', async () => {
      render(<TextViewerTab filePath="/path/to/script.js" />);

      expect(
        await screen.findByText(/Mock content for script.js/, undefined, { timeout: 1000 })
      ).toBeInTheDocument();
    });

    it('shows filename in header', async () => {
      render(<TextViewerTab filePath="/path/to/myfile.ts" />);

      expect(
        await screen.findByText('myfile.ts', undefined, { timeout: 1000 })
      ).toBeInTheDocument();
    });

    it('shows language identifier', async () => {
      render(<TextViewerTab filePath="/path/to/script.py" />);

      expect(await screen.findByText('python', undefined, { timeout: 1000 })).toBeInTheDocument();
    });
  });

  it('loads hosted UTF-8 notes without native document subscriptions', async () => {
    const previousRuntime = document.documentElement.getAttribute('data-dnaforge-runtime');
    const hostedPlatform = platformModule.platform();
    const platformSpy = vi.spyOn(platformModule, 'platform');
    const content = '\uFEFFα-factor: preserve these UTF-8 notes.\n';
    const bytes = new TextEncoder().encode(content);
    const subscribeFileDocuments = vi.fn(() => {
      throw new Error('Native document subscriptions are unavailable in the hosted browser');
    });
    platformSpy.mockReturnValue({
      ...hostedPlatform,
      fs: {
        ...hostedPlatform.fs,
        readFile: vi.fn().mockResolvedValue(bytes),
        stat: vi.fn().mockResolvedValue({
          size: bytes.byteLength,
          isFile: true,
          isDirectory: false,
          mtime: 0,
        }),
        subscribeFileDocuments,
      },
    });
    document.documentElement.dataset.dnaforgeRuntime = 'hosted-browser';

    try {
      expect(isHostedBrowserRuntime()).toBe(true);
      expect(isBrowserOnly()).toBe(false);
      render(<TextViewerTab filePath="/project/notes.txt" />);

      expect(editorView(await screen.findByRole('textbox')).state.doc.toString()).toBe(content);
      expect(subscribeFileDocuments).not.toHaveBeenCalled();
    } finally {
      cleanup();
      platformSpy.mockRestore();
      if (previousRuntime === null) {
        document.documentElement.removeAttribute('data-dnaforge-runtime');
      } else {
        document.documentElement.setAttribute('data-dnaforge-runtime', previousRuntime);
      }
    }
  });

  describe('controls', () => {
    it('has copy path button', async () => {
      render(<TextViewerTab filePath="/path/to/file.txt" />);

      expect(
        await screen.findByText('Copy Path', undefined, { timeout: 1000 })
      ).toBeInTheDocument();
    });

    it.each(['file.txt', 'file.js'])(
      'toggles line numbers and wrapping independently in %s',
      async (file) => {
        const editor = await openEditorAt(`/path/to/${file}`);
        const linesButton = screen.getByTitle('Toggle line numbers');
        const wrapButton = screen.getByTitle('Toggle word wrap');
        function expectSettings(lines: boolean, wrap: boolean) {
          expect(linesButton.classList.contains('bg-accent/10')).toBe(lines);
          expect(wrapButton.classList.contains('bg-accent/10')).toBe(wrap);
          expect(Boolean(editorView(editor).dom.querySelector('.cm-lineNumbers'))).toBe(lines);
          expect(editor.classList.contains('cm-lineWrapping')).toBe(wrap);
        }
        expectSettings(true, true);
        fireEvent.click(linesButton);
        expectSettings(false, true);
        fireEvent.click(wrapButton);
        expectSettings(false, false);
        fireEvent.click(linesButton);
        expectSettings(true, false);
        fireEvent.click(wrapButton);
        expectSettings(true, true);
      }
    );
  });

  describe('copy path functionality', () => {
    it('copies path to clipboard when copy button clicked', async () => {
      const writeTextMock = vi.fn().mockResolvedValue(undefined);
      Object.assign(navigator, {
        clipboard: { writeText: writeTextMock },
      });

      render(<TextViewerTab filePath="/path/to/myfile.txt" />);

      expect(
        await screen.findByText('Copy Path', undefined, { timeout: 1000 })
      ).toBeInTheDocument();

      fireEvent.click(screen.getByText('Copy Path'));

      await waitFor(() => {
        expect(writeTextMock).toHaveBeenCalledWith('/path/to/myfile.txt');
      });
    });

    it('shows "Copied!" feedback after copying', async () => {
      const writeTextMock = vi.fn().mockResolvedValue(undefined);
      Object.assign(navigator, {
        clipboard: { writeText: writeTextMock },
      });

      render(<TextViewerTab filePath="/path/to/myfile.txt" />);

      expect(
        await screen.findByText('Copy Path', undefined, { timeout: 1000 })
      ).toBeInTheDocument();

      fireEvent.click(screen.getByText('Copy Path'));

      await waitFor(() => {
        expect(screen.getByText('Copied!')).toBeInTheDocument();
      });
    });
  });

  describe('line numbers', () => {
    it('shows line count in the status bar for loaded content', async () => {
      render(<TextViewerTab filePath="/path/to/file.js" />);

      await waitFor(
        () => {
          expect(screen.getByText('7 lines')).toBeInTheDocument();
          expect(screen.getByText('Ln 1')).toBeInTheDocument();
        },
        { timeout: 1000 }
      );
    });
  });

  describe('language-aware editor surface', () => {
    it.each([
      ['script.py', 'python'],
      ['module.ts', 'typescript'],
      ['notes.txt', 'plaintext'],
    ])('uses %s with the %s editor language', async (file, language) => {
      const editor = await openEditorAt(`/path/to/${file}`);
      expect(screen.getByTestId('text-editor-language')).toHaveTextContent(language);
      expect(Boolean(editorView(editor).state.facet(languageFacet))).toBe(language !== 'plaintext');
    });
  });

  describe('editing functionality', () => {
    it('allows editing text content', async () => {
      await openTextFile();

      const textbox = screen.getByRole('textbox');
      expect(textbox).toBeInTheDocument();

      editText(textbox, 'new content');
      expect(editorView(textbox).state.doc.toString()).toBe('new content');
    });

    it('shows Modified indicator when content changes', async () => {
      await openTextFile();

      modifyEditorText();

      await waitFor(() => {
        expect(screen.getByText('Modified')).toBeInTheDocument();
      });
    });

    it('updates tab dirty state via store', async () => {
      await openTextFile();

      modifyEditorText();

      await waitFor(() => {
        expect(documentLifecycle.dirty({ kind: 'file', filePath: '/path/to/file.ts' })).toBe(true);
      });
    });

    it('shows Save button when content is modified', async () => {
      await openTextFile();

      expect(screen.queryByRole('button', { name: /^save$/i })).not.toBeInTheDocument();

      modifyEditorText();

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /^save$/i })).toBeInTheDocument();
      });
    });

    it('shows Discard button when content is modified', async () => {
      await openTextFile();

      modifyEditorText();

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /discard/i })).toBeInTheDocument();
      });
    });
  });

  describe('save functionality', () => {
    it('saves file when Save button is clicked', async () => {
      await openTextFileWithFakeTimers();

      modifyEditorText();

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /^save$/i })).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

      await advanceEditorTimer();

      await waitFor(() => {
        expect(screen.getByText('Saved!')).toBeInTheDocument();
      });

      vi.useRealTimers();
      expect(await platformModule.platform().fs.readTextFile('/path/to/file.ts')).toBe(
        'modified content'
      );
    });

    it('clears dirty state after save', async () => {
      await openTextFileWithFakeTimers();

      modifyEditorText();

      await waitFor(() => {
        expect(screen.getByText('Modified')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: /^save$/i }));

      await advanceEditorTimer();

      await waitFor(() => {
        expect(screen.queryByText('Modified')).not.toBeInTheDocument();
      });

      vi.useRealTimers();
    });
  });

  describe('discard functionality', () => {
    it('reverts content when Discard is clicked', async () => {
      await openTextFile();

      const textbox = screen.getByRole('textbox');
      const originalValue = editorView(textbox).state.doc.toString();

      editText(textbox, 'modified content');
      expect(editorView(textbox).state.doc.toString()).toBe('modified content');

      await waitFor(() => {
        expect(screen.getByRole('button', { name: /discard/i })).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: /discard/i }));

      expect(editorView(textbox).state.doc.toString()).toBe(originalValue);
    });

    it('clears dirty state after discard', async () => {
      await openTextFile();

      modifyEditorText();

      await waitFor(() => {
        expect(screen.getByText('Modified')).toBeInTheDocument();
      });

      fireEvent.click(screen.getByRole('button', { name: /discard/i }));

      await waitFor(() => {
        expect(screen.queryByText('Modified')).not.toBeInTheDocument();
      });
    });
  });

  describe('registered save command', () => {
    it('saves the current file through its registered owner', async () => {
      await openTextFileWithFakeTimers();

      modifyEditorText();

      await waitFor(() => {
        expect(screen.getByText('Modified')).toBeInTheDocument();
      });

      void documentLifecycle.save({ kind: 'file', filePath: '/path/to/file.ts' });

      await advanceEditorTimer();

      await waitFor(() => {
        expect(screen.getByText('Saved!')).toBeInTheDocument();
      });

      vi.useRealTimers();
    });

    it('uses the same owner for another save caller', async () => {
      await openTextFileWithFakeTimers();

      modifyEditorText();

      await waitFor(() => {
        expect(screen.getByText('Modified')).toBeInTheDocument();
      });

      void documentLifecycle.save({ kind: 'file', filePath: '/path/to/file.ts' });

      await advanceEditorTimer();

      await waitFor(() => {
        expect(screen.getByText('Saved!')).toBeInTheDocument();
      });

      vi.useRealTimers();
    });
  });

  describe('registered save target selection', () => {
    it('responds to a matching file save target', async () => {
      await openTextFileWithFakeTimers();

      modifyEditorText();

      await waitFor(() => {
        expect(screen.getByText('Modified')).toBeInTheDocument();
      });

      const saved = documentLifecycle.save({ kind: 'file', filePath: '/path/to/file.ts' });
      await advanceEditorTimer();
      expect(await saved).toBe(true);
      vi.useRealTimers();
    });

    it('ignores a save target for a different file', async () => {
      await openTextFileWithFakeTimers();

      expect(
        await documentLifecycle.save({ kind: 'file', filePath: '/different/path/other.ts' })
      ).toBe(false);
      vi.useRealTimers();
    });
  });

  describe('status bar', () => {
    it('shows UTF-8 encoding', async () => {
      await openTextFile();

      expect(screen.getByText('UTF-8')).toBeInTheDocument();
    });

    it('shows Unsaved indicator when dirty', async () => {
      await openTextFile();

      expect(screen.queryByText('Unsaved')).not.toBeInTheDocument();

      modifyEditorText();

      await waitFor(() => {
        expect(screen.getByText('Unsaved')).toBeInTheDocument();
      });
    });
  });
});
