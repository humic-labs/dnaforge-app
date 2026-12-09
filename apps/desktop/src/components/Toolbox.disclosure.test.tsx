import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { Toolbox } from './Toolbox';
import {
  setupToolboxRenderer,
  toolboxResponse,
  builtinCapability,
} from '../test/fixtures/toolbox-renderer';

const fetchMock = setupToolboxRenderer();

describe('Toolbox — disclosure button', () => {
  it('toggles expanded state and aria-expanded on each click', async () => {
    fetchMock.mockResolvedValue(
      toolboxResponse([
        builtinCapability('annotation', 'Annotation Engine', 'ready', [
          {
            id: 'blastn',
            label: 'BLAST+',
            status: 'ready',
            version: '2.16.0',
            source: 'downloaded',
          },
        ]),
      ])
    );
    render(<Toolbox />);

    const collapsedButton = await screen.findByRole('button', {
      name: /show annotation engine details/i,
    });
    expect(collapsedButton).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('BLAST+')).not.toBeInTheDocument();

    fireEvent.click(collapsedButton);
    const expandedButton = await screen.findByRole('button', {
      name: /hide annotation engine details/i,
    });
    expect(expandedButton).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('BLAST+')).toBeInTheDocument();

    fireEvent.click(expandedButton);
    const recollapsedButton = await screen.findByRole('button', {
      name: /show annotation engine details/i,
    });
    expect(recollapsedButton).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('BLAST+')).not.toBeInTheDocument();
  });

  it('disables the disclosure button for capabilities with no components', async () => {
    fetchMock.mockResolvedValue(
      toolboxResponse([builtinCapability('no-details', 'No Details Capability', 'ready')])
    );
    render(<Toolbox />);

    const row = await screen.findByTestId('capability-row-no-details');
    const button = within(row).getByRole('button', { name: /show no details capability details/i });
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-expanded', 'false');
  });
});

describe('ToolboxSummary — badge aggregation', () => {
  it('aggregates ready / updating / attention / offline counts across mixed states', async () => {
    fetchMock.mockResolvedValue(
      toolboxResponse([
        builtinCapability('ready-1', 'Ready One', 'ready'),
        builtinCapability('ready-2', 'Ready Two', 'ready'),
        builtinCapability('downloading-1', 'Updating One', 'downloading'),
        builtinCapability('error-1', 'Error One', 'error'),
        {
          id: 'unavailable-1',
          label: 'Unavailable One',
          status: 'unavailable',
          tier: 'optional',
          source: 'plugin',
          auto_install: false,
          components: [],
        },
        {
          id: 'unavailable-2',
          label: 'Unavailable Two',
          status: 'unavailable',
          tier: 'optional',
          source: 'plugin',
          auto_install: false,
          components: [],
        },
      ])
    );
    render(<Toolbox />);

    const summary = await screen.findByTestId('toolbox-summary');

    expect(within(summary).getByText('2/6')).toBeInTheDocument();
    expect(within(summary).getByText('ready')).toBeInTheDocument();

    expect(within(summary).getByText('updating')).toBeInTheDocument();
    expect(within(summary).getByText('attention')).toBeInTheDocument();
    expect(within(summary).getByText('offline')).toBeInTheDocument();

    const onesInSummary = within(summary).getAllByText('1');
    expect(onesInSummary.length).toBeGreaterThanOrEqual(2);
    expect(within(summary).getByText('2')).toBeInTheDocument();
  });

  it('omits zero-count badges and shows 0/total when no capabilities are ready', async () => {
    fetchMock.mockResolvedValue(
      toolboxResponse([builtinCapability('downloading-only', 'Downloading Only', 'downloading')])
    );
    render(<Toolbox />);

    const summary = await screen.findByTestId('toolbox-summary');

    expect(within(summary).getByText('0/1')).toBeInTheDocument();
    expect(within(summary).getByText('ready')).toBeInTheDocument();
    expect(within(summary).getByText('updating')).toBeInTheDocument();

    expect(within(summary).queryByText('attention')).not.toBeInTheDocument();
    expect(within(summary).queryByText('offline')).not.toBeInTheDocument();
  });

  it('shows 0/0 ready badge when there are no capabilities at all', async () => {
    fetchMock.mockResolvedValue(toolboxResponse([]));
    render(<Toolbox />);

    const summary = await screen.findByTestId('toolbox-summary');
    expect(within(summary).getByText('0/0')).toBeInTheDocument();
    expect(within(summary).getByText('ready')).toBeInTheDocument();
    expect(within(summary).queryByText('updating')).not.toBeInTheDocument();
    expect(within(summary).queryByText('attention')).not.toBeInTheDocument();
    expect(within(summary).queryByText('offline')).not.toBeInTheDocument();
  });
});

describe('CapabilityProgress — render states', () => {
  it('renders nothing for a capability with no components carrying progress (idle)', async () => {
    fetchMock.mockResolvedValue(
      toolboxResponse([
        builtinCapability('idle', 'Idle Capability', 'ready', [
          {
            id: 'idle-comp',
            label: 'Idle Component',
            status: 'ready',
            source: 'downloaded',
          },
        ]),
      ])
    );
    render(<Toolbox />);

    const row = await screen.findByTestId('capability-row-idle');
    expect(within(row).queryByText(/%$/)).not.toBeInTheDocument();
  });

  it('renders a progress bar with percent + detail for a partially-downloading component', async () => {
    fetchMock.mockResolvedValue(
      toolboxResponse([
        builtinCapability('partial', 'Partial Capability', 'downloading', [
          {
            id: 'partial-comp',
            label: 'Partial Component',
            status: 'downloading',
            source: 'downloaded',
            progress: { phase: 'downloading', percent: 42, detail: 'Downloading NT database' },
          },
        ]),
      ])
    );
    render(<Toolbox />);

    const row = await screen.findByTestId('capability-row-partial');
    expect(within(row).getByText('42%')).toBeInTheDocument();
    expect(within(row).getByText('Partial Component: Downloading')).toBeInTheDocument();
  });

  it('clamps out-of-range percent values into 0-100 for the progress display', async () => {
    fetchMock.mockResolvedValue(
      toolboxResponse([
        builtinCapability('overflow', 'Overflow Capability', 'downloading', [
          {
            id: 'too-high',
            label: 'Too High',
            status: 'downloading',
            source: 'downloaded',
            progress: { phase: 'downloading', percent: 175, detail: 'Way too high' },
          },
          {
            id: 'too-low',
            label: 'Too Low',
            status: 'downloading',
            source: 'downloaded',
            progress: { phase: 'downloading', percent: -10, detail: 'Way too low' },
          },
        ]),
      ])
    );
    render(<Toolbox />);

    const row = await screen.findByTestId('capability-row-overflow');
    expect(within(row).getByText('100%')).toBeInTheDocument();
    expect(within(row).getByText('0%')).toBeInTheDocument();
  });

  it('falls back to "<label> <phase>" when progress.detail is empty', async () => {
    fetchMock.mockResolvedValue(
      toolboxResponse([
        builtinCapability('no-detail', 'No Detail Capability', 'downloading', [
          {
            id: 'no-detail-comp',
            label: 'Database Bundle',
            status: 'downloading',
            source: 'downloaded',
            progress: { phase: 'extracting_archive', percent: 65, detail: '' },
          },
        ]),
      ])
    );
    render(<Toolbox />);

    const row = await screen.findByTestId('capability-row-no-detail');
    expect(within(row).getByText('Database Bundle: Extracting archive')).toBeInTheDocument();
    expect(within(row).getByText('65%')).toBeInTheDocument();
  });

  it('renders nothing for a fully-complete capability (all components ready, no progress payloads)', async () => {
    fetchMock.mockResolvedValue(
      toolboxResponse([
        builtinCapability('complete', 'Complete Capability', 'ready', [
          {
            id: 'comp-a',
            label: 'Comp A',
            status: 'ready',
            source: 'downloaded',
            version: '1.0.0',
          },
          {
            id: 'comp-b',
            label: 'Comp B',
            status: 'ready',
            source: 'downloaded',
            version: '2.0.0',
          },
        ]),
      ])
    );
    render(<Toolbox />);

    const row = await screen.findByTestId('capability-row-complete');
    expect(within(row).queryByText(/^\d+%$/)).not.toBeInTheDocument();
    expect(within(row).getByText('2/2 tools ready')).toBeInTheDocument();
  });
});
