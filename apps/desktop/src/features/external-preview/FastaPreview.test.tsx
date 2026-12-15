import { createHash } from 'node:crypto';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FastaPreview } from './FastaPreview';
import { SourceFileViewer } from './SourceFileViewer';

const readFileBounded = vi.hoisted(() => vi.fn());
const importNew = vi.hoisted(() => vi.fn());
vi.mock('../../platform', () => ({
  platform: () => ({
    fileAssociations: {
      readPreviewPresentation: async ({ receipt }: { receipt: { contentHash: string } }) => ({
        familyId: 'fasta',
        sourceSha256: receipt.contentHash,
        records: [
          { name: 'first', sequence: 'ACGT', length: 4 },
          { name: 'second', sequence: 'TTAA', length: 4 },
        ],
      }),
      adoptPreview: async ({ receipt }: { receipt: unknown }) => receipt,
      savePreview: importNew,
      syncPreviewTabs: vi.fn(),
      releasePreview: vi.fn(),
    },
    fs: { readFileBounded },
  }),
}));
vi.mock('../../stores/workspaceStore', () => ({ useWorkspaceStore: () => [] }));
vi.mock('../canvas/store', () => ({ useCanvasStore: { getState: () => ({ panels: {} }) } }));
vi.mock('./StructurePreview', () => ({ StructurePreview: () => null }));
vi.mock('./ChromatogramPreview', () => ({ ChromatogramPreview: () => null }));
afterEach(cleanup);

it('shows import beside the external record selector and removes it in a project', async () => {
  const bytes = new TextEncoder().encode('>first\nACGT\n>second\nTTAA\n');
  readFileBounded.mockResolvedValue(bytes);
  importNew.mockRejectedValueOnce(new Error('Changed source'));
  const view = { format: 'fasta' as const, path: '/input.fa' };
  const receipt = {
    version: 1 as const,
    packageId: 'cached-fasta',
    familyId: 'fasta' as const,
    sourceFileName: 'input.fa',
    sourcePath: view.path,
    contentHash: createHash('sha256').update(bytes).digest('hex'),
  };
  const { rerender } = render(
    <SourceFileViewer tabId="doc" view={{ ...view, location: 'external', receipt }} />
  );
  expect(await screen.findByText('2 records')).toBeVisible();
  const row = within(screen.getByRole('group', { name: 'Read-only preview · Not imported' }));
  expect(row.getByText('Preview')).toBeVisible();
  expect(row.getByRole('combobox', { name: 'FASTA record' })).toBeVisible();
  const importButton = row.getByRole('button', { name: 'Import to Project…' });
  await waitFor(() => expect(importButton).toBeEnabled());
  fireEvent.click(importButton);
  const picker = within(screen.getByRole('region', { name: 'Import destination' }));
  fireEvent.click(picker.getByRole('button', { name: 'Import' }));
  expect(await picker.findByRole('alert')).toBeVisible();
  expect(importNew).toHaveBeenCalledWith({
    receipt,
    destination: { kind: 'new-workspace', name: 'input' },
  });
  fireEvent.click(picker.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('region', { name: 'Import destination' })).toBeNull();

  rerender(<SourceFileViewer tabId="doc" view={{ ...view, location: 'project' }} />);
  expect(await screen.findByText('2 records')).toBeVisible();
  expect(screen.getByRole('combobox', { name: 'FASTA record' })).toBeVisible();
  expect(screen.queryByText('Preview')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Import to Project…' })).toBeNull();
  expect(document.querySelector('.external-preview-toolbar')).toBeNull();
});

it('shows every record in source order with its own case, name, description, alphabet and snapshot', async () => {
  const source =
    '\uFEFF; note\r\n>same first\r\naCgT\r\n>same\tsecond\r\nPEpUO*.\r\n>rna\r\n' +
    'ACGU'.repeat(6);
  const bytes = new TextEncoder().encode(source);
  readFileBounded.mockResolvedValue(bytes);
  const snapshot = vi.fn();
  render(<FastaPreview path="/input.fna" onSnapshot={snapshot} />);
  expect(await screen.findByText('3 records')).toBeVisible();
  expect(screen.getByLabelText('Sequence')).toHaveTextContent('aCgT');
  expect(screen.getByText('Ambiguous alphabet · 4 symbols')).toBeVisible();
  fireEvent.click(screen.getByRole('combobox', { name: 'FASTA record' }));
  fireEvent.click(screen.getByRole('option', { name: '2. same' }));
  expect(screen.getByText('second')).toBeVisible();
  expect(screen.getByLabelText('Sequence')).toHaveTextContent('PEpUO*.');
  expect(screen.getByText('Protein-like · 7 symbols')).toBeVisible();
  fireEvent.click(screen.getByRole('combobox', { name: 'FASTA record' }));
  fireEvent.click(screen.getByRole('option', { name: '3. rna' }));
  expect(screen.getByText('RNA-like · 24 symbols')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Align all' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Align protein and nucleotide records separately'
  );
  expect(screen.getByLabelText('Sequence')).toHaveTextContent('ACGU'.repeat(6));
  await waitFor(() =>
    expect(snapshot).toHaveBeenLastCalledWith(createHash('sha256').update(bytes).digest('hex'))
  );
});

it.each([
  '>one\nAC\n>empty\n>two\nGG\n',
  'ACGT\n>later\nTT\n',
  '>ok\nAC\n>\nGG\n',
  '>ok\nAC\n>last\n',
])('refuses incomplete sources without displaying a partial collection', async (source) => {
  readFileBounded.mockResolvedValue(new TextEncoder().encode(source));
  const snapshot = vi.fn();
  render(<FastaPreview path="/bad.fa" onSnapshot={snapshot} />);
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(screen.queryByLabelText('Sequence')).toBeNull();
  expect(snapshot).toHaveBeenLastCalledWith(null);
});

it('retains every position of a long record through the last page', async () => {
  readFileBounded.mockResolvedValue(
    new TextEncoder().encode('>long\n' + 'ACGT'.repeat(1000) + 'taa\n')
  );
  render(<FastaPreview path="/long.fa" />);
  expect(await screen.findByRole('button', { name: 'Align with files…' })).toBeVisible();
  fireEvent.click(await screen.findByRole('button', { name: 'Next positions' }));
  expect(screen.getByLabelText('Sequence')).toHaveTextContent('taa');
  expect(screen.getByText('4,001–4,003 of 4,003')).toBeVisible();
});
